/**
 * Semantic-colour contrast guard (AA pass, 2026-08-13).
 *
 * Production's --color-warning/--color-success/--color-danger and the new
 * --link token failed WCAG AA (4.5:1) for normal-size text: warning 2.75:1,
 * success 3.18:1, danger 3.89:1, link 4.24:1 (against a plain page/card
 * background — worse still against the tinted "badge" backgrounds several
 * real components render them on, e.g.
 * `bg-[var(--color-danger)]/15 text-[var(--color-danger)]` in
 * app/admin/escrow/**, components/va/**). All four were darkened (light
 * theme) or lightened (dark theme) — same hue, only the lightness moved —
 * to clear 4.5:1 against the WORST case actually found in the codebase: the
 * token composited as its own 15%-opacity self-tint over --background or
 * --surface, which is strictly harder to clear than plain text on either.
 *
 * This is a FLOOR test, not a snapshot: it re-derives the ratio from
 * app/globals.css at run time and asserts >= 4.5, so darkening a token
 * further later stays legal and this test stays silent; regressing it back
 * toward the old, failing values is what turns this red. It intentionally
 * does not assert exact hex values.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CSS = readFileSync(join(__dirname, "..", "..", "app", "globals.css"), "utf8");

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

type RGB = readonly [number, number, number];

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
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

/** Alpha-blend `fg` at `alpha` over opaque `bg` (plain CSS rgba compositing). */
function blend(fg: RGB, bg: RGB, alpha: number): RGB {
  return [0, 1, 2].map((i) => fg[i] * alpha + bg[i] * (1 - alpha)) as unknown as RGB;
}

function hex(theme: Record<string, string>, token: string, label: string): RGB {
  const raw = theme[token];
  if (raw === undefined) throw new Error(`${label}: token ${token} missing from globals.css`);
  const rgb = parseHex(raw);
  if (!rgb) throw new Error(`${label}: token ${token} is not a hex value (${raw})`);
  return rgb;
}

const AA_TEXT_FLOOR = 4.5;
/** The worst real self-tint opacity found on these tokens in the codebase
 *  (app/admin/escrow/components/format.tsx, ProposalQueue.tsx,
 *  components/va/VaRunsheetList.tsx, VaShiftCard.tsx all use /15). */
const WORST_SELF_TINT = 0.15;

const TOKENS = ["--color-warning", "--color-success", "--color-danger", "--link"] as const;
const BASES = ["--background", "--surface"] as const;

describe("semantic colour tokens clear WCAG AA (4.5:1) for text", () => {
  for (const [themeName, theme] of THEMES) {
    for (const token of TOKENS) {
      const fg = hex(theme, token, `${themeName} ${token}`);

      for (const baseToken of BASES) {
        const bg = hex(theme, baseToken, `${themeName} ${baseToken}`);

        it(`${themeName} ${token} on plain ${baseToken} clears ${AA_TEXT_FLOOR}:1`, () => {
          expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
        });

        it(`${themeName} ${token} as a ${WORST_SELF_TINT * 100}% self-tint plate over ${baseToken} clears ${AA_TEXT_FLOOR}:1`, () => {
          const plate = blend(fg, bg, WORST_SELF_TINT);
          expect(contrast(fg, plate)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
        });
      }
    }
  }
});

/**
 * The accent (--color-primary) and its label.
 *
 * The block above was green for the whole time dark mode shipped
 * --color-primary: #3b82f6 with a #ffffff label at 3.68:1, because it only
 * ever tested the semantic trio and --link. Every filled button in dark mode
 * failed AA and nothing said so. These cases cover that pair.
 *
 * The accent is now ONE value used in both themes. The old 600/500 swap was
 * the mechanism of the failure: stepping up the scale to stay visible on the
 * dark canvas is exactly what dropped the label under 4.5:1.
 */
describe("the accent", () => {
  const TAILWIND_BLUE = [
    "#eff6ff", "#dbeafe", "#bfdbfe", "#93c5fd", "#60a5fa",
    "#3b82f6", "#2563eb", "#1d4ed8", "#1e40af", "#1e3a8a", "#172554",
  ];

  it("is the same value in both themes", () => {
    expect(DAY["--color-primary"]).toBe(NIGHT["--color-primary"]);
  });

  it("is a chosen value, not a framework default", () => {
    expect(TAILWIND_BLUE).not.toContain(DAY["--color-primary"].toLowerCase());
  });

  for (const [themeName, theme] of THEMES) {
    it(`${themeName} --color-primary-foreground on --color-primary clears ${AA_TEXT_FLOOR}:1`, () => {
      const fg = hex(theme, "--color-primary-foreground", `${themeName} fg`);
      const bg = hex(theme, "--color-primary", `${themeName} bg`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
    });

    it(`${themeName} --color-primary-hover keeps its label at ${AA_TEXT_FLOOR}:1`, () => {
      const fg = hex(theme, "--color-primary-foreground", `${themeName} fg`);
      const bg = hex(theme, "--color-primary-hover", `${themeName} hover`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
    });

    /* A filled accent is non-text UI, so its floor against the page is 3:1
       (WCAG 1.4.11), not 4.5. One value has to clear it on BOTH canvases. */
    it(`${themeName} --color-primary reads against --background at 3:1`, () => {
      const fg = hex(theme, "--color-primary", `${themeName} primary`);
      const bg = hex(theme, "--background", `${themeName} background`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(3);
    });
  }

  /* The chart set is the one place the spec allows a hue other than the
     accent (RIPPLE-LINEAR-SPEC.md, "Charts are the one exception"), because
     eight tints of one blue cannot be built: the old --chart-8 sat at
     1.75:1 against white and four pairs were under 1.35:1 from each other.

     The old guard here asserted >= 1.4:1 against WHITE for BOTH themes,
     which is the wrong measurement twice over: a dark-theme series is never
     shown on white, and 1.4:1 is far below the 3:1 non-text floor that made
     --chart-8 invisible in the first place. It is replaced by the two things
     the ruling actually requires:
       1. every series clears 3:1 against EVERY ground in its OWN theme, and
       2. every pair in the set is perceptually distinct (CIE76 dE >= 25),
          which is the check a pure luminance ratio cannot make — two hues
          can be 1.05:1 apart in luminance and still obviously different.
     Both are FLOORS, so moving a series further from the ground or further
     from its neighbours stays legal. */
  const CANVASES = ["--background", "--surface", "--surface-secondary"] as const;

  for (const [themeName, theme] of THEMES) {
    for (let n = 1; n <= 8; n++) {
      it(`${themeName} --chart-${n} clears 3:1 on every ground in its own theme`, () => {
        const c = hex(theme, `--chart-${n}`, `${themeName} --chart-${n}`);
        for (const canvas of CANVASES) {
          const bg = hex(theme, canvas, `${themeName} ${canvas}`);
          expect(
            contrast(c, bg),
            `${themeName} --chart-${n} on ${canvas}`
          ).toBeGreaterThanOrEqual(3);
        }
      });
    }

    it(`${themeName} chart series are all distinguishable from each other`, () => {
      const series = Array.from({ length: 8 }, (_, i) =>
        hex(theme, `--chart-${i + 1}`, `${themeName} --chart-${i + 1}`)
      );
      for (let i = 0; i < series.length; i++) {
        for (let j = i + 1; j < series.length; j++) {
          expect(
            deltaE(series[i], series[j]),
            `${themeName} --chart-${i + 1} vs --chart-${j + 1}`
          ).toBeGreaterThanOrEqual(25);
        }
      }
    });
  }

  /* A disabled field must RECEDE in BOTH themes. It used to reuse
     --surface-3 (the interaction tint), which darkens in light and lightens
     in dark: in dark that made the disabled plate ~3.8x brighter than the
     enabled one, so the dead field was the loudest in the row. */
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} a disabled field is darker than an enabled one`, () => {
      const enabled = hex(theme, "--input-bg", `${themeName} --input-bg`);
      const disabled = hex(
        theme,
        "--field-disabled-bg",
        `${themeName} --field-disabled-bg`
      );
      expect(luminance(disabled)).toBeLessThan(luminance(enabled));
    });
  }
});

/** CIE76 dE*ab. Crude next to CIEDE2000, but monotonic enough for a floor. */
function deltaE(a: RGB, b: RGB): number {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

function lab([r, g, b]: RGB): [number, number, number] {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const [R, G, B] = [f(r), f(g), f(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  return [116 * t(Y) - 16, 500 * (t(X) - t(Y)), 200 * (t(Y) - t(Z))];
}

/**
 * The categorical series read as DIFFERENT COLOURS, not different darknesses.
 *
 * This is the check that was missing while the light theme shipped
 * --chart-2 #03343c (L* 19.2), --chart-4 #5a3400 (L* 25.7) and --chart-5
 * #002357 (L* 14.9): three series that rendered as the same near-black
 * line in a 2px stroke. Everything above stayed green, because:
 *
 *   - the 3:1 rule measures a series against the BACKGROUND, and those three
 *     scored 12.02, 9.73 and 13.60 precisely BECAUSE they were nearly black.
 *     Background contrast says a line is visible; it says nothing at all
 *     about whether two lines are telling apart.
 *   - CIE76 dE counts lightness, so three colours parked at L* 15-26 can be
 *     26+ dE from each other and still all read as black.
 *
 * A categorical palette is separated by HUE at a shared lightness. These
 * three floors say that, on the axis it actually happens on, and they are
 * the ones that turn red on the shipped-and-broken values:
 *
 *   chroma floor   old light min C* 15.3  -> FAILS 25
 *   lightness band old light spread 31.7  -> FAILS 20
 *   chromatic dE   old light min 26.9     -> passed; kept anyway, it is the
 *                                            right axis and it is a floor.
 *
 * Scope is series 1-5, the set a real multi-series chart consumes
 * (/campaigns/[id] "Engagement over time" draws Views, Likes, Comments,
 * Shares and Saved). Both themes are held to it: the dark theme already
 * satisfies all three (C* 30.7, spread 18.1, chromatic dE 31.6) and is the
 * reference the light theme was rebuilt against.
 */
describe("the categorical series are separated by hue, not by darkness", () => {
  const SERIES = [1, 2, 3, 4, 5] as const;
  /** A series must be a COLOUR. Below this it is a grey with a tint. */
  const CHROMA_FLOOR = 25;
  /** Widest L* spread allowed across the set, in L* units. */
  const LIGHTNESS_BAND = 20;
  /** Pairwise distance in the a*b* plane ONLY, with lightness removed. */
  const CHROMATIC_DE_FLOOR = 25;

  const chroma = (c: RGB) => {
    const [, a, b] = lab(c);
    return Math.hypot(a, b);
  };
  /** CIE76 dE with the L* term dropped: what is left when a 2px stroke is
   *  too thin for a lightness difference to register as anything but "dark". */
  const chromaticDeltaE = (x: RGB, y: RGB) => {
    const [, a1, b1] = lab(x);
    const [, a2, b2] = lab(y);
    return Math.hypot(a1 - a2, b1 - b2);
  };

  for (const [themeName, theme] of THEMES) {
    const series = SERIES.map((n) =>
      hex(theme, `--chart-${n}`, `${themeName} --chart-${n}`)
    );

    for (const [i, n] of SERIES.entries()) {
      it(`${themeName} --chart-${n} carries real chroma (C* >= ${CHROMA_FLOOR})`, () => {
        expect(chroma(series[i])).toBeGreaterThanOrEqual(CHROMA_FLOOR);
      });
    }

    it(`${themeName} the series sit in one lightness band (L* spread <= ${LIGHTNESS_BAND})`, () => {
      const ls = series.map((c) => lab(c)[0]);
      expect(Math.max(...ls) - Math.min(...ls)).toBeLessThanOrEqual(LIGHTNESS_BAND);
    });

    it(`${themeName} every pair differs in HUE/CHROMA alone (>= ${CHROMATIC_DE_FLOOR})`, () => {
      for (let i = 0; i < series.length; i++) {
        for (let j = i + 1; j < series.length; j++) {
          expect(
            chromaticDeltaE(series[i], series[j]),
            `${themeName} --chart-${SERIES[i]} vs --chart-${SERIES[j]}`
          ).toBeGreaterThanOrEqual(CHROMATIC_DE_FLOOR);
        }
      }
    });
  }
});
