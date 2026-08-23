/**
 * An org's brand colour, when it paints SMALL TEXT.
 *
 * Owner, 2026-08-20, on a count badge: "the badge is barely visible". The
 * badge itself turned out to be a fixed-token bug (see
 * review-badge-contrast.test.ts), but the survey it prompted found the real
 * org-colour version of the same defect, and it is worse:
 *
 *   stored #FDF0D5 (a real org's brand colour), light theme
 *     --color-primary       -> #c08409   3.05:1 as text, 2.71:1 on its own tint
 *
 * #c08409 is a dark ochre. It reads as brown, and at 2.71:1 under 10-13px
 * text it is not legible. The cause is that `ACTION_CONTRAST_FLOOR` is 3:1 —
 * correct for a button FILL (WCAG 1.4.11 non-text), far under the 4.5:1 AA
 * floor for text — and 257 `text-[var(--color-primary)]` call sites plus 121
 * `text-blue-*` call sites paint text with it.
 *
 * lib/brand-theme.ts now renders the SAME stored colour twice: `--color-primary`
 * at the 3:1 fill floor (unchanged, so no org's buttons move) and
 * `--color-primary-text` at 4.5:1 for ink. This pins that, for both themes,
 * across brand colours that fail in opposite directions — a near-white cream
 * that vanishes on the light card, and a mid purple that vanishes on the dark
 * one.
 */
import { describe, it, expect } from "vitest";
import { brandThemeRungs, buildBrandThemeCss } from "@/lib/brand-theme";

type RGB = [number, number, number];

const parseHex = (h: string): RGB => {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h.trim());
  if (!m) throw new Error(`not a hex colour: ${h}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
};

const luminance = ([r, g, b]: RGB): number => {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

const contrast = (a: RGB, b: RGB): number => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/** The token composited as its own 12% tint plate — the worst real ground,
 *  used by the 106 `color-mix(... --color-primary 12% ...)` pill call sites. */
const plate = (fg: RGB, bg: RGB): RGB =>
  [0, 1, 2].map((i) => fg[i] * 0.12 + bg[i] * 0.88) as RGB;

const AA_TEXT = 4.5;

/** Two orgs whose stored colours fail in OPPOSITE directions. */
const BRANDS = [
  ["#784cca", "the owner's community purple"],
  ["#FDF0D5", "a real org's cream"],
] as const;

const MODES = ["light", "dark"] as const;

describe("brand primary as small text", () => {
  for (const [primary, why] of BRANDS) {
    for (const mode of MODES) {
      it(`${primary} (${why}) clears AA as ink in ${mode}`, () => {
        const { rung1, primaryText } = brandThemeRungs({ primary }, mode);
        const surface = parseHex(rung1);
        const ink = parseHex(primaryText);

        expect(
          Number(contrast(ink, surface).toFixed(2)),
          `${primary}/${mode}: ink ${primaryText} on card ${rung1}`,
        ).toBeGreaterThanOrEqual(AA_TEXT);

        expect(
          Number(contrast(ink, plate(ink, surface)).toFixed(2)),
          `${primary}/${mode}: ink ${primaryText} on its own 12% plate`,
        ).toBeGreaterThanOrEqual(AA_TEXT);
      });

      it(`${primary} keeps its hue in ${mode} — the clamp moves lightness only`, () => {
        // A clamp that collapsed every failing colour onto one safe value
        // would trade an invisible mark for a lying one. Same rule as
        // lib/campaign-edge-color.ts.
        const { primaryText } = brandThemeRungs({ primary }, mode);
        const [sr, sg, sb] = parseHex(primary);
        const [tr, tg, tb] = parseHex(primaryText);
        const order = (r: number, g: number, b: number) =>
          [r >= g, g >= b, r >= b].join(",");
        expect(order(tr, tg, tb)).toBe(order(sr, sg, sb));
      });
    }
  }

  it("keeps the FILL value separate, so no org's buttons move", () => {
    // --color-primary must still be the 3:1 fill rendering. #784cca already
    // clears 3:1 on the light card, so it must survive byte-identical.
    const { primary } = brandThemeRungs({ primary: "#784cca" }, "light");
    expect(primary.toLowerCase()).toBe("#784cca");
  });

  it("routes every ink call site at the text token, fills at the fill token", () => {
    const css = buildBrandThemeCss({ primary: "#FDF0D5" })!;
    expect(css).toContain("--color-primary-text:");
    // The escaped arbitrary-value selector is what covers the 257
    // `text-[var(--color-primary)]` sites without touching 125 files.
    expect(css).toContain(".text-\\[var\\(--color-primary\\)\\]");
    // Fills keep reading the fill token.
    expect(css).toMatch(
      /\.bg-blue-500[^{]*\{\s*background-color: var\(--color-primary\) !important;/,
    );
    // No ink rule may point back at the fill token.
    expect(css).not.toMatch(/\n\s*color: var\(--color-primary\) !important/);
  });
});
