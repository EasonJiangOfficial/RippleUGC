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

import { parseHex, isValidHex } from "@/lib/color";

type RGB = readonly [number, number, number];

/** --surface (== --card) in app/globals.css, light theme then dark theme. */
const LIGHT_SURFACE: RGB = [0xf8, 0xf9, 0xfa];
const DARK_SURFACE: RGB = [0x0f, 0x10, 0x11];

/** WCAG 2.1 1.4.11 non-text contrast. */
export const EDGE_CONTRAST_FLOOR = 3;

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

function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === R) h = ((G - B) / d + (G < B ? 6 : 0)) / 6;
  else if (max === G) h = ((B - R) / d + 2) / 6;
  else h = ((R - G) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [
    Math.round(channel(h + 1 / 3) * 255),
    Math.round(channel(h) * 255),
    Math.round(channel(h - 1 / 3) * 255),
  ];
}

const toHex = ([r, g, b]: RGB) =>
  `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

/**
 * Nudge `rgb`'s lightness away from `surface` until it clears the floor.
 * Already clears it → returned unchanged. Cannot clear it even at pure
 * black/white (only possible for a mid-grey surface, which neither of ours
 * is) → returns the most separated value it reached, never a throw.
 */
function clampToSurface(rgb: RGB, surface: RGB): RGB {
  if (contrast(rgb, surface) >= EDGE_CONTRAST_FLOOR) return rgb;
  const [h, s, l0] = rgbToHsl(rgb);
  // Surface is light → darken. Surface is dark → lighten.
  const direction = luminance(surface) > 0.18 ? -1 : 1;
  let best = rgb;
  for (let step = 1; step <= 100; step++) {
    const l = Math.min(1, Math.max(0, l0 + direction * step * 0.01));
    const candidate = hslToRgb(h, s, l);
    best = candidate;
    if (contrast(candidate, surface) >= EDGE_CONTRAST_FLOOR) return candidate;
    if (l === 0 || l === 1) break;
  }
  return best;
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
