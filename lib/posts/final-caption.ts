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
export const YOUTUBE_TITLE_MAX_LEN = 100;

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

export function deriveYouTubeBaseTitle(
  youtubeTitle: string | null | undefined,
  description: string,
): string {
  const fromTarget = youtubeTitle?.trim();
  if (fromTarget) return fromTarget;
  const fromDescription = description.trim().split("\n")[0]?.trim();
  if (fromDescription) return fromDescription;
  return "Untitled";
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
