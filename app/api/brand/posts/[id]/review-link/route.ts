/**
 * Brand-side management of a post's public review link.
 *
 *   POST   /api/brand/posts/[id]/review-link            -> mint (or rotate)
 *   DELETE /api/brand/posts/[id]/review-link            -> REVOKE (off-switch)
 *
 * These are the AUTHENTICATED counterparts to the anonymous surface. They live
 * under `/api/brand`, which `middleware.ts` gates on a session, and they apply
 * the same IDOR guard the authenticated approve route uses: the post's
 * campaign must belong to THIS brand, and a mismatch 404s rather than 403s so
 * post ids under other brands are not enumerable.
 *
 * Minting is LAZY — this endpoint is the "first share" that brings a token
 * into existence. See `lib/review-link/token.ts` for why no post gets a token
 * until someone deliberately shares it.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  mintReviewLink,
  revokeReviewLink,
  buildReviewLinkUrl,
} from "@/lib/review-link/token";
import { publicReviewLinkAllowed } from "@/lib/review-link/gate";

type Params = { params: Promise<{ id: string }> };

/**
 * Resolve the post and prove it belongs to this brand.
 *
 * Selects the kill-switch columns too, so the mint path can refuse to create a
 * token that `resolveReviewLink` would immediately reject as NOT_ENABLED —
 * handing the brand a dead URL with no explanation is worse than a clean 409.
 */
async function resolvePost(brandId: string, postId: string) {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      videoId: true,
      autoFeedbackOverride: true,
      user: { select: { reviewLinksDisabled: true } },
      campaign: {
        select: { brandId: true },
      },
    },
  });

  // IDOR guard, identical in shape to app/api/posts/[id]/approve/route.ts:
  // a missing post and a post under ANOTHER brand are the same 404.
  if (!post || !post.campaign?.brandId || post.campaign.brandId !== brandId) {
    return null;
  }
  return post;
}

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;

  const rl = await checkRateLimit(`review-link:mint:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;
  const post = await resolvePost(brandId!, id);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Refuse to mint a token the public resolver would reject anyway. Same
  // predicate, so "can I share this?" and "does this link work?" can never
  // disagree.
  const allowed = publicReviewLinkAllowed({
    videoId: post.videoId,
    autoFeedbackOverride: post.autoFeedbackOverride,
    ownerLinksDisabled: post.user?.reviewLinksDisabled ?? false,
  });
  if (!allowed) {
    return NextResponse.json(
      {
        error:
          "This video can't have a review link. Attach a video first, or check that review links haven't been switched off for this post.",
      },
      { status: 409 },
    );
  }

  // `rotate: true` mints a NEW token and kills the previous URL — the "rotate"
  // half of revocation, and also the only way to revive an expired link.
  const rotate = new URL(req.url).searchParams.get("rotate") === "1";
  const link = await mintReviewLink(post.id, { rotate });

  return NextResponse.json({
    url: buildReviewLinkUrl(link.token),
    expiresAt: link.expiresAt.toISOString(),
    createdAt: link.createdAt.toISOString(),
    rotated: rotate,
  });
}

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id } = await params;
  const post = await resolvePost(brandId!, id);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Idempotent: revoking an already-revoked or never-minted link reports
  // success with `revoked: false` rather than erroring. The brand's intent
  // ("this link must not work") is satisfied either way.
  const result = await revokeReviewLink(post.id);
  return NextResponse.json({ success: true, revoked: result.revoked });
}

export const POST = withJsonErrorBoundary(
  "brand/posts/[id]/review-link POST",
  postHandler,
);
export const DELETE = withJsonErrorBoundary(
  "brand/posts/[id]/review-link DELETE",
  deleteHandler,
);
