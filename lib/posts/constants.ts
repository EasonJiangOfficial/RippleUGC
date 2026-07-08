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
 * Mirrors the zod cap on the post routes (`description: z.string().max(2200)`
 * in app/api/posts/route.ts and app/api/posts/[id]/route.ts). A SERVER-side
 * writer that fills the description outside those schemas (the reference-video
 * caption auto-fill) must clamp to this so the persisted value can still
 * round-trip through PATCH validation.
 */
export const DESCRIPTION_MAX_LENGTH = 2200;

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

/**
 * Clamp a caption to the description contract — same word-boundary logic as
 * clampScript, at DESCRIPTION_MAX_LENGTH.
 */
export function clampDescription(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= DESCRIPTION_MAX_LENGTH) return trimmed;
  const hard = trimmed.slice(0, DESCRIPTION_MAX_LENGTH);
  const lastSpace = hard.lastIndexOf(" ");
  return lastSpace > DESCRIPTION_MAX_LENGTH - 200 ? hard.slice(0, lastSpace) : hard;
}

/**
 * Strip hashtags from a caption, leaving the human-readable text. Removes every
 * `#tag` token — trailing blocks and inline — then tidies the whitespace the
 * removal leaves behind: runs of horizontal whitespace collapse to a single
 * space, trailing per-line whitespace is dropped, 3+ blank lines cap at 2, and
 * the result is trimmed.
 *
 * A "hashtag" is `#` followed by unicode letters/numbers/underscore that
 * contain AT LEAST ONE letter — matching how Instagram/TikTok treat them, so
 * `#1` / `#100` (a rank, not a tag) in "Rated #1" is left alone.
 *
 * Used to auto-fill a planner row's caption from an attached reference video
 * (the owner wants the reference's caption WITHOUT its hashtags).
 */
export function stripHashtags(text: string): string {
  return text
    .replace(/#(?=[\p{N}_]*\p{L})[\p{L}\p{N}_]+/gu, "")
    .replace(/[^\S\r\n]{2,}/g, " ")
    .replace(/[^\S\r\n]+(\r?\n)/g, "$1")
    .replace(/(\r?\n){3,}/g, "\n\n")
    .trim();
}
