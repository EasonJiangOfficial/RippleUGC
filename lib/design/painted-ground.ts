/**
 * Is the captured page ACTUALLY painting the theme it claims to?
 *
 * Extracted from `e2e/visual/capture.ts` because the check lives there but
 * could never be tested there: `e2e/**` is excluded from the vitest config, so
 * every version of this predicate shipped unproven. Three separate defects came
 * out of that in one sitting:
 *
 *   1. It compared the body background to a PINNED literal (`rgb(11, 9, 5)`),
 *      so every palette retune silently broke every dark capture — twice.
 *   2. Rewritten as a luminance band, the helper was declared inside
 *      `page.evaluate()`, where esbuild's `__name` wrapper does not exist, and
 *      it threw on every surface.
 *   3. The luminance band then ACCEPTED a fully transparent body:
 *      `getComputedStyle` reports an unpainted body as `rgba(0, 0, 0, 0)`,
 *      which parses to three zero channels, measures luminance 0, and passes
 *      the "is it dark?" test — while the page paints no ground at all and the
 *      screenshot shows whatever is behind it.
 *
 * (3) is the reason opacity is checked FIRST and separately. "Black" and
 * "nothing" are the same three numbers; only the alpha tells them apart, and a
 * capture of an unpainted ground is not evidence of a dark theme.
 *
 * The band itself is deliberately loose because it must survive hue and shade
 * retunes — pinning exact colours is defect (1). It is not lenient about the
 * failure it exists for: theming here is CLASS-based (`.dark` on <html>), so
 * Playwright's `colorScheme` is a no-op and a "dark" capture can render light
 * with the filename still saying `--dark`. The two real grounds measure 0.0028
 * and 0.9560, which sit either side of the bound with enormous margin.
 */

/** Below this WCAG relative luminance a ground counts as dark. */
export const DARK_GROUND_MAX_LUMINANCE = 0.2;

export type PaintedGround =
  | { ok: true; luminance: number; isDark: boolean }
  | { ok: false; reason: string };

function channelLuminance(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * @param backgroundColor a computed `background-color`, e.g. "rgb(7, 9, 16)".
 *   Anything not a fully opaque rgb()/rgba() is REFUSED rather than guessed at
 *   — including `transparent`, which is how an unpainted body reports.
 */
export function readPaintedGround(backgroundColor: string): PaintedGround {
  const raw = backgroundColor.trim();

  if (raw === "" || raw.toLowerCase() === "transparent") {
    return { ok: false, reason: `"${raw || "(empty)"}" paints no ground` };
  }

  const parts = raw.match(/-?\d+(?:\.\d+)?/g) ?? [];
  if (parts.length < 3) {
    return { ok: false, reason: `"${raw}" is not an rgb()/rgba() colour` };
  }

  const [r, g, b] = parts.slice(0, 3).map(Number);
  // A 4th component is alpha. Absent means opaque; present must be exactly 1.
  // Anything partly transparent lets the surface behind it through, so the
  // pixel in the screenshot is not the token's colour.
  const alpha = parts.length >= 4 ? Number(parts[3]) : 1;

  if (!Number.isFinite(alpha) || alpha !== 1) {
    return {
      ok: false,
      reason: `"${raw}" is not fully opaque (alpha ${alpha}) — the ground is see-through, so the captured pixels are not this colour`,
    };
  }
  if (![r, g, b].every((c) => Number.isFinite(c) && c >= 0 && c <= 255)) {
    return { ok: false, reason: `"${raw}" has out-of-range channels` };
  }

  const luminance =
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b);

  return { ok: true, luminance, isDark: luminance < DARK_GROUND_MAX_LUMINANCE };
}
