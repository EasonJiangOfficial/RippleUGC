/**
 * Shared ScheduledPost field contracts.
 *
 * SCRIPT_MAX_LENGTH mirrors the zod caps on the post routes
 * (`script: z.string().max(5000)` in app/api/posts/route.ts and
 * app/api/posts/[id]/route.ts). Any SERVER-side writer that fills the script
 * outside those schemas (e.g. the reference-video transcript auto-fill) must
 * clamp to this limit, or the persisted value can no longer round-trip through
 * PATCH validation — blocking autosave/Schedule with a 400 on data we wrote
 * ourselves.
 */
export const SCRIPT_MAX_LENGTH = 5000;

/**
 * Clamp a transcript (or any generated text) to the script contract. Trims
 * first, then cuts at the last whitespace before the limit so the script never
 * ends mid-word.
 */
export function clampScript(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= SCRIPT_MAX_LENGTH) return trimmed;
  const hard = trimmed.slice(0, SCRIPT_MAX_LENGTH);
  const lastSpace = hard.lastIndexOf(" ");
  // Only back up to a word boundary when one exists reasonably close to the
  // cut — a single giant token (no spaces) falls back to the hard slice.
  return lastSpace > SCRIPT_MAX_LENGTH - 200 ? hard.slice(0, lastSpace) : hard;
}
