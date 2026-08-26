/**
 * The deep-ocean palette for landing v3's conversion half (shots 31–34).
 *
 * This section renders BELOW the cinematic, on flat DOM, and must not inherit
 * the app's themed CSS variables — it is always dark, matching the hero water.
 * Kept as literals (not a Tailwind theme extension) so nothing outside
 * components/landing/v3 is affected.
 */
export const OCEAN = {
  /** Page ground — same as HeroWater's clear colour. */
  bg: "#04141f",
  /** Card ground, one step up from the page. */
  surface: "#082333",
  /** The single accent: pale surface-light blue. */
  accent: "#7ec8e8",
} as const;
