/**
 * resolveYouTubeTitle — the ONE definition of "what title do we send to
 * YouTube when the creator hasn't typed one?".
 *
 * ── Why this exists (production bug, 2026-08-09) ────────────────────────────
 * `NewVideoComposer` built its per-account YouTube payload as
 *
 *     youtubeByAccount[a.id] ?? { ...DEFAULT_YOUTUBE_SETTINGS, title: caption.slice(0, 95) }
 *
 * in TWO places (the Advanced-settings panel's displayed default, and the
 * submit body) — and `DEFAULT_YOUTUBE_SETTINGS.title` is `""`. The composer
 * deliberately never blocks on an empty caption ("an empty caption is
 * recoverable"), so a creator who picked a YouTube destination and left the
 * caption blank submitted `title: ""`. `POST /api/posts` and
 * `PATCH /api/posts/[id]` both require `z.string().trim().min(1).max(100)`
 * (YouTube itself refuses a title-less upload), so that save was rejected
 * 100% of the time — the "it won't allow me to schedule/post it" report.
 *
 * Two fixes came out of it and this module is the first: STOP SENDING AN
 * EMPTY TITLE when we have something perfectly good to use. The second is
 * that `NewVideoComposer` now mirrors `isYouTubeSettingsValid` client-side the
 * same way it already mirrored TikTok's gate, so the residual "genuinely
 * nothing to title this with" case is a legible in-composer message instead
 * of a server 400.
 *
 * Sources, in order — first non-empty wins:
 *   1. the CAPTION's first line. A YouTube title is single-line, and
 *      `YouTubePostSettings`'s own docblock has always said "prefilled from
 *      the caption's first line"; slicing the raw caption (what the composer
 *      did) pushed a newline and the second paragraph into the title field.
 *   2. the uploaded VIDEO FILENAME, extension stripped. Exactly the fallback
 *      `lib/planner/post-title.ts` uses for the planner row, so the row title
 *      and the YouTube title agree instead of disagreeing.
 *
 * Returns "" when there is nothing at all — the caller must treat that as
 * "block and ask", never as "send it".
 *
 * Pure — no React, no DOM. `PlannerSlideout` keeps its own `description`-only
 * seed for now: it ALREADY mirrors `isYouTubeSettingsValid` before submitting,
 * so it blocks with a message instead of crashing, and rewiring a 4,700-line
 * surface that has no reported defect was out of this fix's scope.
 */

/** YouTube's hard cap is 100; seed a little short so an edit still fits. */
export const YOUTUBE_TITLE_SEED_MAX = 95;

export interface YouTubeTitleSources {
  /** The composer's caption. Only its FIRST line is used. */
  readonly caption?: string | null;
  /** The uploaded file's name, e.g. "grwm-take-3.mp4". */
  readonly videoName?: string | null;
}

/** "grwm-take-3.mp4" → "grwm-take-3". Leaves an extension-less name alone. */
function stripExtension(filename: string): string {
  return filename.replace(/\.[^./\\]+$/, "");
}

/**
 * The seed title for a YouTube destination, or "" when no source has any
 * content. Never longer than {@link YOUTUBE_TITLE_SEED_MAX}, never padded,
 * never a bare newline.
 */
export function resolveYouTubeTitle(sources: YouTubeTitleSources): string {
  const candidates: string[] = [];

  const caption = sources.caption ?? "";
  const firstLine = caption.split("\n")[0] ?? "";
  candidates.push(firstLine);

  const videoName = sources.videoName ?? "";
  if (videoName.trim()) candidates.push(stripExtension(videoName));

  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (trimmed) return trimmed.slice(0, YOUTUBE_TITLE_SEED_MAX).trim();
  }
  return "";
}
