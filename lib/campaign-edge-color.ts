/**
 * Campaign colour → the two values the card's top edge renders with.
 *
 * The stored colour is DATA (which campaign this is), so it is exempt from the
 * blue-only accent rule. But data that cannot be seen communicates nothing: a
 * near-white campaign colour vanishes into the light card, a near-black one
 * vanishes into the dark card. Both are "present, passes a naive check, says
 * nothing" — the same defect class as the three chart series that shipped as
 * identical near-black lines.
 *
 * So the colour is CLAMPED AT RENDER TIME to a contrast floor against the card
 * surface it sits on, per theme. The stored value never changes: the owner's
 * palette is exactly what they chose, and a colour that already clears the
 * floor is returned byte-identical.
 *
 * The clamp moves LIGHTNESS ONLY, in HSL, in the direction away from the
 * surface, and stops at the first step that clears the floor. Hue and
 * saturation are untouched, which is what keeps two different pale campaign
 * colours from collapsing onto one rendered value — the thing that would trade
 * an invisible mark for a lying one. Guarded by
 * __tests__/design/campaign-edge-contrast.test.ts, which asserts the floor AND
 * pairwise separation with the lightness term removed (plain deltaE does not
 * catch this: it counts lightness and lets a near-black pass).
 *
 * Floor is WCAG 2.1 non-text contrast, 3:1 — the bar is a 3px graphical
 * object, not text.
 */

import {
  parseHex,
  isValidHex,
  clampContrast,
  toHex,
  type RGB,
} from "@/lib/color";

/** --surface (== --card) in app/globals.css, light theme then dark theme. */
const LIGHT_SURFACE: RGB = [0xf8, 0xf9, 0xfa];
const DARK_SURFACE: RGB = [0x0f, 0x10, 0x11];

/** WCAG 2.1 1.4.11 non-text contrast. */
export const EDGE_CONTRAST_FLOOR = 3;

/**
 * Nudge a campaign colour away from the card surface until it clears the
 * floor. Delegates to the shared clamp in lib/color.ts — the SAME routine
 * lib/brand-theme.ts uses for brand action colours, so both surfaces obey
 * one rule.
 */
function clampToSurface(rgb: RGB, surface: RGB): RGB {
  return clampContrast(rgb, surface, EDGE_CONTRAST_FLOOR);
}

/**
 * The pair of CSS colour values for one campaign's top edge: `light` for the
 * light card, `dark` for the dark one. The card sets both as custom properties
 * and lets `dark:` pick, so no theme has to be read in JS.
 *
 * No stored colour (or an unparseable one) → the primary accent token, which
 * already clears the floor in both themes by construction.
 */
export function campaignEdgeColors(color: string | null | undefined): {
  light: string;
  dark: string;
} {
  if (!isValidHex(color)) {
    return { light: "var(--color-primary)", dark: "var(--color-primary)" };
  }
  const rgb = parseHex(color) as RGB;
  return {
    light: toHex(clampToSurface(rgb, LIGHT_SURFACE)),
    dark: toHex(clampToSurface(rgb, DARK_SURFACE)),
  };
}
