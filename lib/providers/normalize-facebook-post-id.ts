/**
 * Canonicalizes a Facebook native post id coming from PFM's feed.
 *
 * PlatformPost.platformPostId is documented (prisma/schema.prisma) as
 * "FB video/Reel ID" — a BARE id — and getPlatformVideoUrl's FACEBOOK
 * branch (lib/platform-display.ts) builds `facebook.com/reel/{id}` from it
 * directly. Facebook's Graph API returns some feed items in its native Page
 * post composite format `<pageId>_<postId>` rather than the bare Reel/video
 * id we publish with (PFM's `platform_data.id` at publish-confirmation time
 * is always bare — see lib/providers/__tests__/post-for-me-facebook.test.ts).
 * PFM passes the feed value through as-is, so the SAME logical class of post
 * ends up stored under two different id shapes depending on which PFM
 * endpoint produced it.
 *
 * Normalize by stripping the connected account's own FB Page id prefix
 * (ConnectedAccount.platformUserId — set from PFM's social-account `user_id`
 * at connect time, see lib/providers/pfm-reconcile.ts) whenever the raw id
 * carries it. Non-FB platforms and ids that don't carry the prefix pass
 * through unchanged.
 */
export function normalizeFacebookPlatformPostId(
  rawPlatformPostId: string,
  pageId: string | null | undefined,
): string {
  if (!pageId) return rawPlatformPostId;
  const prefix = `${pageId}_`;
  if (
    rawPlatformPostId.startsWith(prefix) &&
    rawPlatformPostId.length > prefix.length
  ) {
    return rawPlatformPostId.slice(prefix.length);
  }
  return rawPlatformPostId;
}

/**
 * The composite legacy form of an already-canonical Facebook id, used to
 * find pre-existing PlatformPost rows written before this normalization
 * landed (no data migration — rows self-heal the next time they sync).
 * Returns null when there is no page id to prefix with.
 */
export function legacyFacebookPlatformPostId(
  canonicalPlatformPostId: string,
  pageId: string | null | undefined,
): string | null {
  if (!pageId) return null;
  return `${pageId}_${canonicalPlatformPostId}`;
}
