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

  /* The old dark --chart-8 was blue-50 #eff6ff: 1.06:1 against white, so the
     lightest data series read as a text highlight. Cap the light end. */
  for (const [themeName, theme] of THEMES) {
    for (let n = 1; n <= 8; n++) {
      it(`${themeName} --chart-${n} is data, not white`, () => {
        const c = hex(theme, `--chart-${n}`, `${themeName} --chart-${n}`);
        expect(contrast(c, [255, 255, 255])).toBeGreaterThanOrEqual(1.4);
      });
    }
  }
});
