/** Parse a 6-digit hex color into RGB channels, or null if invalid. */
export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) return null;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function isValidHex(hex: string | null | undefined): hex is string {
  return typeof hex === "string" && parseHex(hex) !== null;
}

/** WCAG relative luminance (0 = black … 1 = white). */
export function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 1;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** True when a hex background reads as dark (needs light foreground). */
export function isDarkBackground(hex: string, threshold = 0.45): boolean {
  return luminance(hex) < threshold;
}

/** Pick a readable foreground hex for text on a given hex background. */
export function readableTextColor(hex: string): string {
  if (!isValidHex(hex)) return "var(--foreground)";
  return isDarkBackground(hex) ? "#f4f4f5" : "#111111";
}

/* ────────────────────────────────────────────────────────────────────────
   Shared colour maths for RENDER-TIME contrast clamping.

   Extracted from lib/campaign-edge-color.ts so the brand-theme layer
   (lib/brand-theme.ts) clamps a stored brand colour by the SAME rule the
   campaign card edge already used. The stored value is never rewritten in
   either case — a colour that already clears its floor comes back
   byte-identical.
   ──────────────────────────────────────────────────────────────────────── */

export type RGB = readonly [number, number, number];

/** WCAG relative luminance for already-parsed channels. */
export function rgbLuminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG contrast ratio between two colours (1 … 21). */
export function contrastRatio(a: RGB, b: RGB): number {
  const la = rgbLuminance(a);
  const lb = rgbLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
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

export function hslToRgb(h: number, s: number, l: number): RGB {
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

export function toHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Nudge `rgb`'s LIGHTNESS ONLY, away from `surface`, until it clears `floor`.
 * Already clears it → returned unchanged. Hue and saturation are untouched,
 * which is what keeps two different pale brand colours from collapsing onto
 * one rendered value. Cannot clear the floor even at pure black/white (only
 * possible against a mid-grey surface) → returns the most separated value it
 * reached, never a throw.
 */
export function clampContrast(rgb: RGB, surface: RGB, floor: number): RGB {
  if (contrastRatio(rgb, surface) >= floor) return rgb;
  const [h, s, l0] = rgbToHsl(rgb);
  // Surface is light → darken. Surface is dark → lighten.
  const direction = rgbLuminance(surface) > 0.18 ? -1 : 1;
  let best = rgb;
  for (let step = 1; step <= 100; step++) {
    const l = Math.min(1, Math.max(0, l0 + direction * step * 0.01));
    const candidate = hslToRgb(h, s, l);
    best = candidate;
    if (contrastRatio(candidate, surface) >= floor) return candidate;
    if (l === 0 || l === 1) break;
  }
  return best;
}
