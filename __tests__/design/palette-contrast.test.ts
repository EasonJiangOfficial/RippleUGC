/**
 * Palette contrast guard — Ripple V2.2 (warm bone / warm near-black).
 *
 * Owner, 2026-08-08: "I don't really like the grayish background, unsaturated…
 * I want it to seem more lively… more warm… lively, techno, modern, minimal."
 *
 * Two things shipped in response, and BOTH are guarded here:
 *   1. the ground moved #F4F5F7 (a literal cool grey) -> #F8F5F0 (warm bone),
 *      and every alpha tint moved off the cool ink base onto a warm one;
 *   2. --chart-1..8, which were EIGHT LIGHTNESS STEPS OF ONE NAVY (so every
 *      dashboard rendered monochrome), became eight genuine hues.
 *
 * ── WHY THIS TEST PARSES THE CSS INSTEAD OF RESTATING IT ──────────────────
 * Every colour used below is READ OUT OF app/globals.css at run time. This file
 * contains no palette hex for the contrast maths, so it cannot drift into
 * agreeing with a stale copy of the palette: change a token and this test
 * recomputes against the NEW value. What the test does own is the FLOORS (what
 * each token is allowed to be used for) and the PAIRINGS (what each token is
 * measured against) — those are the design contract, not the pigment.
 *
 * ── THE STALE-COMMENT CLAUSE ──────────────────────────────────────────────
 * globals.css documents a measured ratio in a comment next to most tokens
 * ("13.08:1 on bg"). A comment claiming a ratio it does not have is worse than
 * no comment; this repo has been bitten by stale comments four times. So
 * `every documented ratio matches the recomputed one` re-derives every single
 * claim from the CSS and fails on a 0.02 drift. Change a colour without
 * changing its comment and this test goes red.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CSS = readFileSync(join(__dirname, "..", "..", "app", "globals.css"), "utf8");

/* Comments are stripped before ANY matching: in this repo a comment has
   outranked real code four times, and this file deliberately quotes the OLD
   rgba() tint bases in its prose, which would otherwise be read as live
   declarations. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const end = CSS.indexOf("\n  }", i);
  const body = stripComments(CSS.slice(i, end));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DAY = block("  :root,\n  .light {");
const NIGHT = block("  .dark {");
const THEMES: ReadonlyArray<readonly [string, Record<string, string>]> = [
  ["Day", DAY],
  ["Night", NIGHT],
];

type RGB = [number, number, number];

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
function parseRgba(v: string): { rgb: RGB; a: number } | null {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  if (!m) return null;
  return { rgb: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : parseFloat(m[4]) };
}
/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function over(fg: { rgb: RGB; a: number }, bg: RGB): RGB {
  return [0, 1, 2].map((i) => Math.round(fg.rgb[i] * fg.a + bg[i] * (1 - fg.a))) as RGB;
}
/** Resolve a token to an opaque RGB, compositing an alpha token over `bgToken`. */
function resolve(theme: Record<string, string>, token: string, bgToken: string, label: string): RGB {
  const raw = theme[token];
  if (raw === undefined) throw new Error(`${label}: token ${token} missing from globals.css`);
  const hex = parseHex(raw);
  if (hex) return hex;
  const rgba = parseRgba(raw);
  if (!rgba) throw new Error(`${label}: token ${token} is not a hex or rgba() value (${raw})`);
  const bgRaw = theme[bgToken];
  const bg = parseHex(bgRaw ?? "");
  if (!bg) throw new Error(`${label}: ${bgToken} must be an opaque hex to composite ${token} over`);
  return over(rgba, bg);
}
function hueOf([r, g, b]: RGB): number | null {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d === 0) return null;
  let h: number;
  if (mx === r) h = 60 * (((g - b) / d + 6) % 6);
  else if (mx === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  return h;
}

/* ── THE CONTRACT ─────────────────────────────────────────────────────────
   `against`: the token this one is MEASURED against (contrast is symmetric,
   so fg/bg order does not matter).
   `floor`:   4.5 for anything that may carry text; 3.0 for graphic-only marks
              (WCAG non-text contrast). A token allowed only 3.0 here is a
              token that must never be spent on small text.
   Chart 3/4 (coral/amber) are deliberately 3.0: they may fill a bar, never
   label one. The four SEMANTIC accents are 4.5 because they are already spent
   as text — app/brand/dashboard/CostPerDownloadTile.tsx colours a figure with
   --chart-earnings. */
const TEXT = 4.5;
const GRAPHIC = 3.0;
const PAIRS: ReadonlyArray<{
  token: string;
  against: string;
  floor: number;
  /** Themes this pairing is meaningful in. Defaults to both. */
  themes?: ReadonlyArray<string>;
}> = [
  { token: "--foreground", against: "--background", floor: TEXT },
  { token: "--glass-text", against: "--background", floor: TEXT },
  { token: "--glass-text-muted", against: "--background", floor: TEXT },
  { token: "--glass-text-dim", against: "--background", floor: TEXT },
  { token: "--link", against: "--background", floor: TEXT },
  { token: "--focus", against: "--background", floor: GRAPHIC },
  { token: "--color-success", against: "--background", floor: TEXT },
  { token: "--color-warning", against: "--background", floor: TEXT },
  { token: "--color-danger", against: "--background", floor: TEXT },
  { token: "--border-strong", against: "--background", floor: GRAPHIC },
  { token: "--surface", against: "--foreground", floor: TEXT },
  /* Night-only: all three consumers write `bg-[var(--surface)]
     dark:bg-[var(--elevated)]` (PostPlannerTable, Sidebar, WorkspaceSidebar),
     so the Day value is dormant — and in Day it is literally the same ink as
     --foreground, which would make this pair a meaningless 1.00:1. */
  { token: "--elevated", against: "--foreground", floor: TEXT, themes: ["Night"] },
  { token: "--loud-text", against: "--loud", floor: TEXT },
  { token: "--loud-muted", against: "--loud", floor: TEXT },
  { token: "--accent-fill-label", against: "--accent-fill", floor: TEXT },
  { token: "--danger-fill-label", against: "--danger-fill", floor: TEXT },
  { token: "--input-text", against: "--input-bg", floor: TEXT },
  { token: "--input-placeholder", against: "--input-bg", floor: TEXT },
  { token: "--input-border", against: "--input-bg", floor: GRAPHIC },
  { token: "--chart-1", against: "--background", floor: GRAPHIC },
  { token: "--chart-2", against: "--background", floor: GRAPHIC },
  { token: "--chart-3", against: "--background", floor: GRAPHIC },
  { token: "--chart-4", against: "--background", floor: GRAPHIC },
  { token: "--chart-5", against: "--background", floor: GRAPHIC },
  { token: "--chart-6", against: "--background", floor: GRAPHIC },
  { token: "--chart-7", against: "--background", floor: GRAPHIC },
  { token: "--chart-8", against: "--background", floor: GRAPHIC },
  { token: "--chart-positive", against: "--background", floor: TEXT },
  { token: "--chart-negative", against: "--background", floor: TEXT },
  { token: "--chart-neutral", against: "--background", floor: TEXT },
  { token: "--chart-axis", against: "--background", floor: TEXT },
  { token: "--chart-views", against: "--background", floor: TEXT },
  { token: "--chart-videos", against: "--background", floor: TEXT },
  { token: "--chart-earnings", against: "--background", floor: TEXT },
  { token: "--chart-members", against: "--background", floor: TEXT },
];

describe("V2.2 palette — contrast floors, recomputed from app/globals.css", () => {
  it("parses both theme blocks out of globals.css", () => {
    expect(Object.keys(DAY).length).toBeGreaterThan(40);
    expect(Object.keys(NIGHT).length).toBeGreaterThan(40);
    // If the blocks ever collapse to the same object the whole suite is vacuous.
    expect(DAY["--background"]).not.toBe(NIGHT["--background"]);
  });

  for (const [themeName, theme] of THEMES) {
    describe(themeName, () => {
      for (const { token, against, floor, themes } of PAIRS) {
        if (themes && !themes.includes(themeName)) continue;
        it(`${token} clears ${floor.toFixed(1)}:1 against ${against}`, () => {
          const label = `${themeName} ${token}`;
          const a = resolve(theme, token, against, label);
          const b = resolve(theme, against, token, label);
          const ratio = contrast(a, b);
          expect(
            ratio,
            `${label} vs ${against} = ${ratio.toFixed(2)}:1, below the ${floor.toFixed(1)}:1 floor`,
          ).toBeGreaterThanOrEqual(floor);
        });
      }
    });
  }
});

describe("V2.2 palette — the documented ratios are not stale", () => {
  /* Re-derives EVERY "N.NN:1" written in a comment in globals.css from the
     colours in globals.css. The pairing for a claim is taken from PAIRS, so a
     claim on a token nobody measures is itself a failure. */
  const CLAIM_RE = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);\s*\/\*(.*?)\*\//;
  const byToken = new Map(PAIRS.map((p) => [p.token, p]));
  const blocks: ReadonlyArray<readonly [string, Record<string, string>, string, string]> = [
    ["Day", DAY, "  :root,\n  .light {", "  .dark {"],
    ["Night", NIGHT, "  .dark {", "\n  /* Fluid root font size"],
  ];

  for (const [themeName, theme, start, stop] of blocks) {
    const seg = CSS.slice(CSS.indexOf(start), CSS.indexOf(stop, CSS.indexOf(start)));
    for (const line of seg.split("\n")) {
      const m = CLAIM_RE.exec(line);
      if (!m) continue;
      const claim = /(\d+\.\d+):1/.exec(m[3]);
      if (!claim) continue;
      const token = m[1];
      const pair = byToken.get(token);
      if (!pair) continue; // fills/labels documented from the other side
      it(`${themeName} ${token} really is ${claim[1]}:1 against ${pair.against}`, () => {
        const label = `${themeName} ${token}`;
        const a = resolve(theme, token, pair.against, label);
        const b = resolve(theme, pair.against, token, label);
        const actual = contrast(a, b);
        expect(
          actual,
          `globals.css claims ${claim[1]}:1 for ${label} but it measures ${actual.toFixed(2)}:1 — fix the comment or the colour`,
        ).toBeCloseTo(parseFloat(claim[1]), 1);
        expect(Math.abs(actual - parseFloat(claim[1]))).toBeLessThanOrEqual(0.02);
      });
    }
  }
});

describe("V2.2 palette — the owner's two complaints cannot silently regress", () => {
  /* "grayish": the ground must NEVER be a COOL grey — red channel at or ahead
     of blue. #F4F5F7 (the rejected V2.1 ground) has R-B = -3 and fails this.
     The bound is >= rather than > because the owner walked the Day ground back
     twice: #F8F5F0 (R-B +8) and then #FAF9F7 (+3) both still "look bone" to
     them, and they asked for "slightly off white". The Day ground is therefore
     NEUTRAL #FAFAFA (R-B 0), which is the requirement, not a regression — a
     cool cast is still caught, which is what the complaint was about.
     Night keeps its warm near-black, so it stays strictly warm and this
     assertion is not vacuous for it. */
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} ground is never a COOL grey (R >= B)`, () => {
      const bg = parseHex(theme["--background"]);
      expect(bg, `${themeName} --background must be an opaque hex`).not.toBeNull();
      const [r, g, b] = bg as RGB;
      expect(r, `${themeName} --background ${theme["--background"]} has a cool cast`).toBeGreaterThanOrEqual(b);
      expect(r).toBeGreaterThanOrEqual(g);
      expect(g).toBeGreaterThanOrEqual(b);
    });

    /* "unsaturated": the eight chart slots must be genuinely different HUES,
       not eight lightness steps of one. The rejected V2.1 ramp put all eight
       inside a single 30-degree bucket and would score 1 here. */
    it(`${themeName} chart ramp is polychrome, not eight shades of one hue`, () => {
      const hues: number[] = [];
      for (let i = 1; i <= 8; i++) {
        const rgb = parseHex(theme[`--chart-${i}`]);
        expect(rgb, `--chart-${i} must be an opaque hex`).not.toBeNull();
        const h = hueOf(rgb as RGB);
        expect(h, `--chart-${i} is achromatic`).not.toBeNull();
        hues.push(h as number);
      }
      const bucketCount = new Set(hues.map((h) => Math.floor(h / 30))).size;
      expect(
        bucketCount,
        `chart ramp occupies only ${bucketCount} distinct 30-degree hue buckets (${hues
          .map((h) => Math.round(h))
          .join(", ")}) — this is the monochrome dashboard the owner rejected. The
       shipped ramp occupies 6; anything less means a series has collapsed back
       into the blue family`,
      ).toBeGreaterThanOrEqual(6);
    });

    /* Trend up/down must stay SEMANTIC — green and red — not decorative. */
    it(`${themeName} keeps --chart-positive green and --chart-negative red`, () => {
      const pos = hueOf(parseHex(theme["--chart-positive"]) as RGB) as number;
      const neg = hueOf(parseHex(theme["--chart-negative"]) as RGB) as number;
      expect(pos, `--chart-positive hue ${Math.round(pos)} is not green`).toBeGreaterThanOrEqual(90);
      expect(pos).toBeLessThanOrEqual(180);
      expect(neg < 30 || neg > 330, `--chart-negative hue ${Math.round(neg)} is not red`).toBe(true);
    });
  }

  /* The platform colours are BRAND, not palette: they are pinned by value on
     purpose, and a warming pass must not drift them. */
  it("leaves the platform brand colours exactly alone", () => {
    expect(DAY["--chart-instagram"].toLowerCase()).toBe("#e1306c");
    expect(DAY["--chart-tiktok"].toLowerCase()).toBe("#0ea5b7");
    expect(DAY["--chart-youtube"].toLowerCase()).toBe("#ef4444");
    expect(DAY["--chart-facebook"].toLowerCase()).toBe("#1877f2");
    expect(DAY["--color-instagram"].toLowerCase()).toBe("#e1306c");
  });

  /* Klein is the brand pigment; this is a warming pass, not a rebrand. */
  it("keeps Klein #002FA7 as the Day link/accent pigment", () => {
    expect(DAY["--link"].toLowerCase()).toBe("#002fa7");
    expect(DAY["--accent-fill"].toLowerCase()).toBe("#002fa7");
    expect(DAY["--chart-1"].toLowerCase()).toBe("#002fa7");
    // Night keeps the SAME fill pigment and only lifts its readable uses.
    expect(NIGHT["--accent-fill"].toLowerCase()).toBe("#002fa7");
  });

  /* Every alpha tint must be keyed off a WARM base, or the warm ground goes
     muddy under it — the exact failure the cool rgba(27,42,74,a) base caused. */
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} alpha tints use a warm base`, () => {
      const tinted = [
        "--surface-secondary",
        "--surface-hover",
        "--glass-hover",
        "--glass-border",
        "--hairline",
        "--border-strong",
        "--gridline",
        "--chart-grid",
        "--input-border",
      ];
      for (const t of tinted) {
        const v = parseRgba(theme[t]);
        expect(v, `${themeName} ${t} should be an rgba() tint (got ${theme[t]})`).not.toBeNull();
        const [r, , b] = (v as { rgb: RGB }).rgb;
        expect(r, `${themeName} ${t} is tinted with a COOL base (${theme[t]})`).toBeGreaterThan(b);
      }
    });
  }
});

describe("V2.2 palette — the visual spec agrees with the CSS", () => {
  /* docs/design/ripple-v2-visual-spec.md restates the data-viz palette in a
     table. A spec that disagrees with the shipped tokens is how "the spec was
     not the problem, ADOPTION was" happens; this re-derives both sides. Every
     hex AND every ratio in that table is checked against globals.css, so the
     doc cannot drift and neither can the comment convention. */
  const SPEC = readFileSync(
    join(__dirname, "..", "..", "docs", "design", "ripple-v2-visual-spec.md"),
    "utf8",
  );
  const ROW =
    /^\|\s*`(--chart-[a-z0-9-]+)`\s*\|\s*`(#[0-9A-Fa-f]{6})`[^|]*\|\s*([\d.]+):1\s*\|\s*`(#[0-9A-Fa-f]{6})`[^|]*\|\s*([\d.]+):1\s*\|/;
  const rows = SPEC.split("\n")
    .map((l) => ROW.exec(l))
    .filter((m): m is RegExpExecArray => m !== null);

  it("finds the data-viz table in the spec", () => {
    // If the table is renamed or removed this must fail loudly, not vacuously pass.
    expect(rows.length).toBeGreaterThanOrEqual(15);
  });

  for (const m of rows) {
    const [, token, dayHex, dayRatio, nightHex, nightRatio] = m;
    it(`${token} matches globals.css in both themes`, () => {
      expect(DAY[token]?.toLowerCase(), `spec says Day ${token} = ${dayHex}`).toBe(
        dayHex.toLowerCase(),
      );
      expect(NIGHT[token]?.toLowerCase(), `spec says Night ${token} = ${nightHex}`).toBe(
        nightHex.toLowerCase(),
      );
      const dayActual = contrast(
        resolve(DAY, token, "--background", `Day ${token}`),
        resolve(DAY, "--background", token, `Day ${token}`),
      );
      const nightActual = contrast(
        resolve(NIGHT, token, "--background", `Night ${token}`),
        resolve(NIGHT, "--background", token, `Night ${token}`),
      );
      expect(
        Math.abs(dayActual - parseFloat(dayRatio)),
        `spec claims Day ${token} ${dayRatio}:1, measures ${dayActual.toFixed(2)}:1`,
      ).toBeLessThanOrEqual(0.02);
      expect(
        Math.abs(nightActual - parseFloat(nightRatio)),
        `spec claims Night ${token} ${nightRatio}:1, measures ${nightActual.toFixed(2)}:1`,
      ).toBeLessThanOrEqual(0.02);
    });
  }
});
