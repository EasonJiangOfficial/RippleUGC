/**
 * Brand-side post-ownership guard.
 *
 * A brand may only mutate a PlatformPost when that post's ConnectedAccount
 * belongs to one of the brand's UGC campaigns AND the owning creator is a
 * current BrandMembership member of the brand. This prevents IDOR — a brand
 * editing a post that lives on another brand's campaign or a removed creator.
 *
 * Resolves a single PlatformPost id to the set of PlatformPost ids that the
 * mutation should touch:
 *   - cross-platform matched → ALL linked rows in the same UnifiedVideo group
 *   - standalone → just that one row
 * (mirrors the creator-side /api/finances/post-payment propagation).
 */
import { prisma } from "@/lib/prisma";

export interface GuardOk {
  ok: true;
  /** The PlatformPost that was looked up. */
  postId: string;
  /** Owning creator's user id. */
  creatorId: string;
  /** This post's UnifiedVideo group id, if matched. */
  unifiedVideoId: string | null;
  /**
   * All PlatformPost ids in the group (incl. this one) — UNSCOPED: a mixed
   * group (a member moved an account to a personal campaign after matching)
   * can include posts OUTSIDE this brand's campaign. NEVER drive a
   * PlatformPost-mutating sweep off this list — use updateGroupUnderLock
   * (campaign-scoped + race-safe) instead. Legitimate use: /unmatch's
   * MatchExclusion pairing, which must cover the WHOLE group so the
   * auto-matcher can't silently re-link the severed pair.
   */
  groupPostIds: string[];
  /** The brand's campaign the post was verified against. */
  campaignId: string;
  /** The brand program boundary the post was verified against. */
  brandId: string;
}

export interface GuardFail {
  ok: false;
  status: 403 | 404;
  message: string;
}

export async function guardBrandPost(
  brandId: string,
  postId: string,
): Promise<GuardOk | GuardFail> {
  const post = await prisma.platformPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      connectedAccount: {
        select: {
          userId: true,
          campaignId: true,
          campaign: { select: { brandId: true } },
        },
      },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  if (!post) {
    return { ok: false, status: 404, message: "Post not found" };
  }

  const creatorId = post.connectedAccount.userId;

  // The creator must still be a member of this brand's program.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return { ok: false, status: 404, message: "Post not found" };
  }

  // The post's account must live on THIS brand's campaigns.
  if (post.connectedAccount.campaign?.brandId !== brandId) {
    return { ok: false, status: 404, message: "Post not found" };
  }

  const unifiedVideoId = post.unifiedVideoLink?.unifiedVideoId ?? null;

  let groupPostIds = [post.id];
  if (unifiedVideoId) {
    const links = await prisma.unifiedVideoLink.findMany({
      where: { unifiedVideoId },
      select: { platformPostId: true },
    });
    groupPostIds = links.map((l) => l.platformPostId);
    if (!groupPostIds.includes(post.id)) groupPostIds.push(post.id);
  }

  return {
    ok: true,
    postId: post.id,
    creatorId,
    unifiedVideoId,
    groupPostIds,
    campaignId: post.connectedAccount.campaignId!,
    brandId,
  };
}
