/**
 * The caption sent to the posting provider = `description` + hashtags.
 *
 * Hashtags resolve with a campaign-default SAFETY NET, applied HERE at publish
 * time (the single chokepoint every publish path flows through): the post's own
 * `hashtags` win, else the campaign's `defaultHashtags`, else none. Precedence
 * mirrors `resolveFillHashtags` (lib/drive/slot-fill.ts).
 *
 * YouTube puts hashtags in the title instead — see buildYouTubePublishTitle.
 */

/**
 * YouTube's PLATFORM cap, not a product choice: the Data API rejects a
 * `videos.insert` whose `snippet.title` runs past 100 characters, and rejects
 * `<` / `>` anywhere in it. Three other places already encode the same number —
 * `TITLE_MAX_LEN` in lib/posting/youtube.ts, and `z.string().trim().min(1)
 * .max(100)` on both POST /api/posts and PATCH /api/posts/[id]. Titling with
 * less than this is a product choice; titling with more is a rejected upload.
 */
export const YOUTUBE_TITLE_MAX_LEN = 100;

/**
 * Any caption text → something YouTube will accept as a title.
 *
 * A YouTube title is ONE line, so newlines become single spaces and whitespace
 * runs collapse; `<`/`>` are dropped; the result is cut to `max` at a word
 * boundary rather than mid-word, with no ellipsis. See
 * {@link YOUTUBE_TITLE_MAX_LEN} — every rule here is the platform's, not ours.
 * Returns "" for text with no content.
 */
export function flattenToYouTubeTitle(
  text: string,
  max: number = YOUTUBE_TITLE_MAX_LEN,
): string {
  const flat = text.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const head = flat.slice(0, max);
  const lastSpace = head.lastIndexOf(" ");
  // Honour the word boundary only when it keeps most of the title — one long
  // token (a URL, a hashtag wall) must not gut the whole thing.
  return (lastSpace > max * 0.6 ? head.slice(0, lastSpace) : head).trimEnd();
}

export function buildYouTubePublishDescription(description: string): string {
  const trimmed = description.trim();
  return trimmed.length > 0 ? trimmed : " ";
}

export const buildYouTubePublishCaption = buildYouTubePublishDescription;

export function resolvePublishHashtags(
  postHashtags: string | null | undefined,
  campaignDefaultHashtags: string | null | undefined,
): string | null {
  const own = (postHashtags ?? "").trim();
  const fallback = (campaignDefaultHashtags ?? "").trim();
  if (own.length > 0) return postHashtags!.toString();
  if (fallback.length > 0) return campaignDefaultHashtags!.toString();
  return null;
}

/**
 * The title before hashtags. First non-empty source wins:
 *   1. the target's explicitly-set `youtubeTitle` — a creator who typed one
 *      always beats anything we derive.
 *   2. the WHOLE caption, flattened to one line and cut to YouTube's cap
 *      (owner directive 2026-08-10: "youtube title should be the entire
 *      caption"; it was the caption's first line only for a day).
 *   3. "Untitled", because YouTube refuses a title-less upload.
 */
export function deriveYouTubeBaseTitle(
  youtubeTitle: string | null | undefined,
  description: string,
): string {
  const fromTarget = youtubeTitle?.trim();
  if (fromTarget) return fromTarget;
  return flattenToYouTubeTitle(description) || "Untitled";
}

export function buildYouTubePublishTitle(
  youtubeTitle: string | null | undefined,
  description: string,
  postHashtags: string | null | undefined,
  campaignDefaultHashtags: string | null | undefined,
): string {
  const base = deriveYouTubeBaseTitle(youtubeTitle, description);
  const hashtags = resolvePublishHashtags(postHashtags, campaignDefaultHashtags);
  if (!hashtags?.trim()) return base.slice(0, YOUTUBE_TITLE_MAX_LEN);
  const combined = `${base} ${hashtags.trim()}`;
  return combined.slice(0, YOUTUBE_TITLE_MAX_LEN);
}

export function buildFinalCaption(
  description: string,
  postHashtags: string | null | undefined,
  campaignDefaultHashtags: string | null | undefined,
): string {
  const hashtags = resolvePublishHashtags(
    postHashtags,
    campaignDefaultHashtags,
  );
  return hashtags ? `${description}\n\n${hashtags}` : description;
}
