/**
 * The caption sent to the posting provider = `description` + hashtags.
 *
 * Hashtags resolve with a campaign-default SAFETY NET, applied HERE at publish
 * time (the single chokepoint every publish path flows through): the post's own
 * `hashtags` win, else the campaign's `defaultHashtags`, else none. Precedence
 * mirrors `resolveFillHashtags` (lib/drive/slot-fill.ts).
 *
 * Why a publish-time fallback rather than trusting `post.hashtags`: several
 * row-creation paths persist ONLY client-sent hashtags with no server-side
 * default — the daily-ingest backlog rows (empty placeholders), POST /api/posts,
 * POST /api/posts/draft, PATCH /api/posts/[id] (autosave), and
 * /api/videos/from-drive-batch. So a post can reach publish with `hashtags`
 * null (default not loaded in the form, field cleared, an empty daily row
 * Posted-Now caption-only, or any non-UI caller) and would otherwise publish
 * with NO hashtags on EVERY platform. (YouTube is just where it's most visible —
 * the first ~3 description hashtags render as chips above the title.) Resolving
 * here guarantees the campaign default lands regardless of creation path.
 */
export function buildFinalCaption(
  description: string,
  postHashtags: string | null | undefined,
  campaignDefaultHashtags: string | null | undefined,
): string {
  const own = (postHashtags ?? "").trim();
  const fallback = (campaignDefaultHashtags ?? "").trim();
  const hashtags =
    own.length > 0
      ? postHashtags!.toString()
      : fallback.length > 0
        ? campaignDefaultHashtags!.toString()
        : null;
  return hashtags ? `${description}\n\n${hashtags}` : description;
}
