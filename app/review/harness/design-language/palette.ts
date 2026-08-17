/**
 * The living design-language page's palette — READ OUT OF app/globals.css.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────
 * The page at /review/harness/design-language is the surface a human opens to
 * REVIEW the design language. It used to hold its own copy of the palette: a
 * scoped `--dl-*` block that restated every token, plus two swatch tables with
 * BAKED HEXES AND BAKED CONTRAST RATIOS. When the V2.2 warming pass moved the
 * ground (#F4F5F7 -> #F8F5F0), the night ground (#07090F -> #0B0905) and the
 * whole --chart-1..8 ramp, that copy did not move — so the one page a reviewer
 * opens to check the change was rendering the palette the change replaced, and
 * printing ratios that were measured against a ground that no longer exists.
 *
 * A review surface that can disagree with the thing it reviews is worse than no
 * review surface. So: nothing here is authored except NAMES, ROLES and the
 * PAIRINGS (which token is measured against which). Every colour and every
 * ratio is parsed and recomputed from app/globals.css at render time, exactly
 * the way __tests__/design/palette-contrast.test.ts does it, so the page cannot
 * drift from the tokens again.
 *
 * Server-only: this reads the CSS off disk. The client component imports the
 * TYPES only (`import type`), which erase at build.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export type Swatch = {
  /** The value the token holds right now, straight out of globals.css. */
  hex: string;
  name: string;
  role: string;
  /** Chip label colour — DERIVED (whichever extreme reads better), never authored. */
  fg: string;
  /** Measured, never hand-written. Absent when the swatch has no meaningful pairing. */
  ratio?: string;
};

export type HarnessPalette = {
  light: Swatch[];
  dark: Swatch[];
  /** The data-viz ramp, both themes — the other half of what V2.2 changed. */
  chartsLight: Swatch[];
  chartsDark: Swatch[];
  /** The pigment itself, for the prose that names it. */
  accent: string;
  /** The lifted Klein Night reads with, for the same prose. */
  accentLifted: string;
};

type RGB = [number, number, number];

/* ── WCAG 2.x maths. Same implementation as the palette-contrast guard. ── */

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function parseHex(v: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(v.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function parseRgba(v: string): { rgb: RGB; a: number } | null {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  if (!m) return null;
  return { rgb: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : parseFloat(m[4]) };
}

function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function over(fg: { rgb: RGB; a: number }, bg: RGB): RGB {
  return [0, 1, 2].map((i) => Math.round(fg.rgb[i] * fg.a + bg[i] * (1 - fg.a))) as RGB;
}

/** Hue name from the angle — derived, so renaming a chart slot cannot go stale. */
function hueName([r, g, b]: RGB): string {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d === 0) return "neutral";
  let h: number;
  if (mx === r) h = 60 * (((g - b) / d + 6) % 6);
  else if (mx === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  const NAMES: ReadonlyArray<readonly [number, string]> = [
    [15, "red"], [40, "amber"], [65, "yellow"], [100, "lime"], [150, "green"],
    [175, "teal"], [195, "cyan"], [215, "sky"], [240, "blue"], [260, "indigo"],
    [285, "violet"], [320, "magenta"], [345, "pink"], [360, "red"],
  ];
  for (const [ceil, name] of NAMES) if (h < ceil) return name;
  return "red";
}

/* ── Parsing ─────────────────────────────────────────────────────────── */

export type TokenBlock = Record<string, string>;

/**
 * Pull one `{ … }` custom-property block out of globals.css.
 * Comments are stripped BEFORE matching: this repo has been bitten four times
 * by a comment outranking real code, and globals.css quotes retired rgba()
 * tint bases in its prose.
 */
export function parseBlock(css: string, startMarker: string): TokenBlock {
  const i = css.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const end = css.indexOf("\n  }", i);
  const body = stripComments(css.slice(i, end));
  const out: TokenBlock = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

export const DAY_MARKER = "  :root,\n  .light {";
export const NIGHT_MARKER = "  .dark {";

/** Resolve a token to an opaque RGB, compositing an alpha token over `bgToken`. */
function resolve(theme: TokenBlock, token: string, bgToken: string): RGB {
  const raw = theme[token];
  if (raw === undefined) throw new Error(`globals.css: token ${token} is missing`);
  const hex = parseHex(raw);
  if (hex) return hex;
  const rgba = parseRgba(raw);
  if (!rgba) throw new Error(`globals.css: ${token} is neither a hex nor an rgba() (${raw})`);
  const bg = parseHex(theme[bgToken] ?? "");
  if (!bg) throw new Error(`globals.css: ${bgToken} must be an opaque hex to composite ${token}`);
  return over(rgba, bg);
}

/* ── The contract: names, roles and PAIRINGS are authored; nothing else ── */

type SwatchSpec = {
  name: string;
  role: string;
  /** Token whose value fills the chip. */
  token: string;
  /** Token this swatch's headline ratio is measured against. */
  against?: string;
  /** A second claim: a label token measured on a fill token (e.g. white on Klein). */
  label?: { fg: string; bg: string };
};

const DAY_SPEC: readonly SwatchSpec[] = [
  { name: "ground", role: "page ground (warm bone)", token: "--background" },
  { name: "surface", role: "cards · tables", token: "--surface", against: "--foreground" },
  { name: "ink", role: "text — the secondary voice", token: "--foreground", against: "--background" },
  { name: "ink-muted", role: "secondary text", token: "--glass-text-muted", against: "--background" },
  { name: "ink-faint", role: "captions", token: "--glass-text-dim", against: "--background" },
  {
    name: "klein",
    role: "the one accent",
    token: "--accent-fill",
    against: "--background",
    label: { fg: "--accent-fill-label", bg: "--accent-fill" },
  },
  { name: "display", role: "scope panels · empty states", token: "--loud", against: "--loud-text" },
  { name: "ok", role: "posted · paid", token: "--color-success", against: "--background" },
  { name: "warn", role: "review · expiring", token: "--color-warning", against: "--background" },
  {
    name: "danger",
    role: "failed · destructive",
    token: "--color-danger",
    against: "--background",
    label: { fg: "--danger-fill-label", bg: "--danger-fill" },
  },
];

const NIGHT_SPEC: readonly SwatchSpec[] = [
  { name: "night", role: "ground (cool near-black)", token: "--background" },
  { name: "night-raised", role: "cards · tables", token: "--surface", against: "--foreground" },
  { name: "elevated", role: "modals · popovers", token: "--elevated", against: "--foreground" },
  { name: "chalk", role: "text", token: "--foreground", against: "--background" },
  { name: "chalk-muted", role: "secondary text", token: "--glass-text-muted", against: "--background" },
  { name: "chalk-faint", role: "captions", token: "--glass-text-dim", against: "--background" },
  { name: "klein-lift", role: "links · focus · active", token: "--link", against: "--background" },
  {
    /* No headline ratio on purpose: the fill is 1.86:1 against the night
       ground, which is WHY it must carry --accent-fill-border. What is
       measurable, and what matters, is the label on it. */
    name: "klein",
    role: "button fill (bordered)",
    token: "--accent-fill",
    label: { fg: "--accent-fill-label", bg: "--accent-fill" },
  },
  { name: "ok", role: "posted · paid", token: "--color-success", against: "--background" },
  { name: "warn", role: "review · expiring", token: "--color-warning", against: "--background" },
  { name: "danger", role: "failed", token: "--color-danger", against: "--background" },
];

/**
 * The two label extremes, both theme-stable tokens; the chip picks whichever
 * reads better on it. Deriving this is the point: an authored `fg` is one more
 * value that can go stale when the token it sits on moves.
 */
const FG_CANDIDATES = ["--danger-fill-label", "--loud"] as const;

function chipForeground(theme: TokenBlock, chip: RGB): string {
  let best = theme[FG_CANDIDATES[0]];
  let bestRatio = -1;
  for (const token of FG_CANDIDATES) {
    const r = contrast(chip, resolve(theme, token, token));
    if (r > bestRatio) {
      bestRatio = r;
      best = theme[token];
    }
  }
  return best;
}

const fmt = (n: number) => `${n.toFixed(2)}:1`;

function buildSwatch(theme: TokenBlock, spec: SwatchSpec): Swatch {
  const chip = resolve(theme, spec.token, spec.against ?? "--background");
  const claims: string[] = [];
  if (spec.against) {
    claims.push(fmt(contrast(chip, resolve(theme, spec.against, spec.token))));
  }
  if (spec.label) {
    claims.push(
      `lbl ${fmt(
        contrast(
          resolve(theme, spec.label.fg, spec.label.bg),
          resolve(theme, spec.label.bg, spec.label.fg),
        ),
      )}`,
    );
  }
  return {
    hex: theme[spec.token],
    name: spec.name,
    role: spec.role,
    fg: chipForeground(theme, chip),
    ratio: claims.length ? claims.join(" · ") : undefined,
  };
}

/**
 * The data-viz ramp. Slot names, hue names and the "graphic only" note are all
 * DERIVED — V2.1 shipped eight lightness steps of one navy here, and the whole
 * point of printing this row is that a reviewer can see at a glance whether the
 * ramp is polychrome. A hand-typed hue name would have survived that regression.
 */
function buildChartRamp(theme: TokenBlock): Swatch[] {
  const out: Swatch[] = [];
  for (let i = 1; i <= 8; i++) {
    const token = `--chart-${i}`;
    const chip = resolve(theme, token, "--background");
    const ratio = contrast(chip, resolve(theme, "--background", token));
    const note = ratio < 4.5 ? " · graphic only" : "";
    out.push({
      hex: theme[token],
      name: `chart-${i}`,
      role: `${hueName(chip)}${note}`,
      fg: chipForeground(theme, chip),
      ratio: fmt(ratio),
    });
  }
  return out;
}

export function buildHarnessPalette(css: string): HarnessPalette {
  const day = parseBlock(css, DAY_MARKER);
  const night = parseBlock(css, NIGHT_MARKER);
  return {
    light: DAY_SPEC.map((s) => buildSwatch(day, s)),
    dark: NIGHT_SPEC.map((s) => buildSwatch(night, s)),
    chartsLight: buildChartRamp(day),
    chartsDark: buildChartRamp(night),
    accent: day["--accent-fill"],
    accentLifted: night["--link"],
  };
}

export function globalsCssPath(): string {
  return path.join(process.cwd(), "app", "globals.css");
}

/** Read + parse. Called from the (dev-only) server component. */
export function readHarnessPalette(): HarnessPalette {
  return buildHarnessPalette(readFileSync(globalsCssPath(), "utf8"));
}
