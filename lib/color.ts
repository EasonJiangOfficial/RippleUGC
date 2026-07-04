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
