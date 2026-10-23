/**
 * THE RIBBON'S DESCENT, AS A COLOUR — how far under the surface the water is
 * at one scroll position.
 *
 * Owner, 2026-09-04: *"for the ribon section as you scroll down it gets darker
 * as if you're going deeper and deeper into the sea"*.
 *
 * The ribbon's frame is the water behind the band and the phone (both canvases
 * clear transparent), so darkening the frame IS darkening the sea. The mix runs
 * from `--landing-blue` at the top of the track to `--landing-deep` at the
 * bottom, and the two ends are EXACT, not approached: the word stack above
 * floods the viewport with Klein at the seam, and `CheckerFlip` opens on
 * `--landing-deep` at its first pinned frame. Either endpoint drifting is a
 * full-width step at a hand-off.
 *
 * ⚠️ THE CURVE IS ONLY HALF EASED ON PURPOSE. A plain `smoothstep` holds the
 * first tenth of the track at 3% of the mix, so the whole descent lands in the
 * last third and reads as a light that someone switched off. Averaging it with
 * the straight line keeps the ends soft and the early travel visible.
 */

/** Klein (0) to `--landing-deep` (1). Monotonic, exact at both ends. */
export function ribbonDepthMix(progress: number): number {
  const p = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  const smooth = p * p * (3 - 2 * p);
  return (p + smooth) / 2;
}

/**
 * The frame's background, read by `color-mix` from `--ribbon-depth`, which the
 * scroll handler writes. No layout, no stacking context, no filter — the pin
 * chain forbids all three (see `BrandRibbon.tsx`).
 */
export const RIBBON_WATER =
  "color-mix(in srgb, var(--landing-deep, #00216F) calc(var(--ribbon-depth, 0) * 100%), var(--landing-blue, #002FA7))";

/** Reduced motion gets the whole descent at once, standing still. */
export const RIBBON_WATER_REDUCED =
  "linear-gradient(var(--landing-blue, #002FA7), var(--landing-deep, #00216F))";

/** The custom property `RIBBON_WATER` consumes. */
export const RIBBON_DEPTH_PROP = "--ribbon-depth";
