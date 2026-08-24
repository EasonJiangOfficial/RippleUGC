/**
 * Campaign top-edge contrast floor (2026-08-23).
 *
 * The campaign card draws the campaign's stored colour as a 3px rule across
 * the card's top edge. Stored colours are real customer data, and production
 * holds both near-white ones (invisible on the light card) and near-black ones
 * (invisible on the dark card). A mark that is present, passes a naive check,
 * and communicates nothing is exactly the defect that shipped three chart
 * series as one near-black line.
 *
 * Two assertions, and the second is the one that matters:
 *
 *  1. FLOOR — every clamped edge clears WCAG 3:1 non-text contrast against the
 *     card surface, per theme.
 *  2. SEPARATION — pale colours that all get clamped must not land on the same
 *     rendered value. Measured with the LIGHTNESS TERM REMOVED, because plain
 *     deltaE counts lightness and so a set of colours that collapsed to one
 *     hue at different darknesses would pass it. Same technique as the
 *     --chart-N block in palette-contrast.test.ts.
 *
 * It also pins the no-op case: a colour that already clears the floor is
 * returned byte-identical, so the owner's palette renders as chosen.
 */
import { describe, it, expect } from "vitest";
import {
  campaignEdgeColors,
  EDGE_CONTRAST_FLOOR,
} from "@/lib/campaign-edge-color";

type RGB = readonly [number, number, number];

const SURFACES = {
  light: [0xf8, 0xf9, 0xfa] as RGB,
  dark: [0x0f, 0x10, 0x11] as RGB,
} as const;

function parseHex(hex: string): RGB {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a hex colour: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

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

/** CIE76 dE*ab with the lightness term dropped — hue/chroma separation only. */
function chromaticDeltaE(x: RGB, y: RGB): number {
  const [, a1, b1] = lab(x);
  const [, a2, b2] = lab(y);
  return Math.hypot(a1 - a2, b1 - b2);
}

/** Colours a campaign can actually hold, including the two worst real cases. */
const STORED = [
  "#e11d48", // rose, already legible in both themes
  "#16a34a", // green
  "#f59e0b", // amber — passes dark, fails light
  "#2563eb", // the historical default
  "#f5f5f4", // near-white: invisible on the light card unclamped
  "#ffffff", // pure white: the worst light-theme case
  "#0f172a", // near-black: invisible on the dark card unclamped
  "#000000", // pure black: the worst dark-theme case
] as const;

describe("campaign edge colour clears the 3:1 non-text floor in both themes", () => {
  for (const stored of STORED) {
    const edge = campaignEdgeColors(stored);
    for (const theme of ["light", "dark"] as const) {
      it(`${stored} on the ${theme} card clears ${EDGE_CONTRAST_FLOOR}:1`, () => {
        expect(contrast(parseHex(edge[theme]), SURFACES[theme])).toBeGreaterThanOrEqual(
          EDGE_CONTRAST_FLOOR,
        );
      });
    }
  }

  it("a missing colour falls back to the accent token, not a blank bar", () => {
    for (const empty of [null, undefined, "", "not-a-colour"]) {
      expect(campaignEdgeColors(empty)).toEqual({
        light: "var(--color-primary)",
        dark: "var(--color-primary)",
      });
    }
  });

  it("leaves a colour that already clears the floor byte-identical", () => {
    // #e11d48 clears 3:1 on both surfaces, so neither theme may touch it.
    const edge = campaignEdgeColors("#e11d48");
    expect(edge.light).toBe("#e11d48");
    expect(edge.dark).toBe("#e11d48");
  });
});

/**
 * The clamp must not buy visibility with identity. These six are all pale
 * enough that the light theme clamps every one of them; if the clamp were
 * written as "drive it toward a readable grey" they would render as one bar
 * and the card would be lying about which campaign it is.
 */
describe("clamped pale colours stay different colours, not one colour", () => {
  const PALE = [
    "#fde2e4", // pink
    "#e2f0cb", // green
    "#dbeafe", // blue
    "#fef3c7", // amber
    "#ede9fe", // violet
    "#ccfbf1", // teal
  ] as const;

  // Measured RELATIVE to the separation the stored colours already have, not
  // as an absolute number: an absolute floor would encode how far apart these
  // six swatches happen to be. What must hold is that clamping does not EAT
  // that separation. A clamp that drove everything toward one readable grey
  // scores ~0 here and fails on every pair.
  const KEEP = 0.6;

  for (const theme of ["light", "dark"] as const) {
    const source = PALE.map((c) => parseHex(c));
    const clamped = PALE.map((c) => parseHex(campaignEdgeColors(c)[theme]));
    for (let i = 0; i < PALE.length; i++) {
      for (let j = i + 1; j < PALE.length; j++) {
        it(`${theme}: ${PALE[i]} and ${PALE[j]} keep >= ${KEEP * 100}% of their chromatic separation`, () => {
          expect(chromaticDeltaE(clamped[i], clamped[j])).toBeGreaterThanOrEqual(
            KEEP * chromaticDeltaE(source[i], source[j]),
          );
        });
      }
    }
  }
});
