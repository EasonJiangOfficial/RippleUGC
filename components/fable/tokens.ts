/**
 * THE RIPPLE FIELD - locked design tokens for the /fable route.
 *
 * These values are the single source of truth for every canvas and shader on
 * the page. Tailwind classes in components must use the SAME hex literals
 * (Tailwind cannot read runtime constants, so the lock is enforced by
 * convention + the pre-flight grep).
 *
 * Radius system (documented rule): interactive = pill, panels/cells = 20px,
 * media = 12px. Nothing else.
 */
export const FABLE = {
  /** Page base. Blue-cast off-black, never pure #000. */
  ink: "#05070E",
  /** Panel surfaces. */
  panel: "#0A0E1A",
  /** Slightly lifted panel surface. */
  panelDeep: "#0D1322",
  /** Primary text. */
  text: "#EEF2F7",
  /** Muted text (6.6:1 on ink, AA). */
  muted: "#8A94A8",
  /** THE one UI accent, locked page-wide: CTAs, links, focus, highlights. */
  accent: "#4AE8C8",
} as const;

/** Accent as rgba() with custom alpha, for canvas strokes and fills. */
export function accentAlpha(alpha: number): string {
  return `rgba(74, 232, 200, ${alpha})`;
}

/** Text-white with custom alpha, for hairlines and dim marks on canvases. */
export function inkLineAlpha(alpha: number): string {
  return `rgba(238, 242, 247, ${alpha})`;
}
