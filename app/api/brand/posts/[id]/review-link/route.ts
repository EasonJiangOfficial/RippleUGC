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
 * ────────────────────────────────────────────────────────────────────────────
 * THIS ENDPOINT IS NO LONGER "THE FIRST SHARE". It used to say minting was LAZY
 * and that no post got a token until someone deliberately shared it. That was
 * reversed by the owner on 2026-07-26 ("the link itself should be just on all
 * posts, on all Ripple rows if a Creator has a video attached to the row"):
 * tokens are now minted EAGERLY on video attach (`lib/review-link/auto-mint.ts`)
 * and for the rows that already had a video (`lib/review-link/backfill.ts`), so
 * by the time a brand gets here a live token almost always already exists.
 *
 * WHAT IT IS NOW: the BRAND's explicit control over an existing link, and the
 * only path that can ROTATE one.
 *   - `POST`             → idempotent. A healthy link comes back unchanged, so
 *                          clicking share twice does not invalidate the URL the
 *                          brand just pasted into an email.
 *   - `POST ?rotate=1`   → a NEW token; the previous URL stops resolving. This
 *                          is the leak response, and it is also the ONLY way to
 *                          revive a REVOKED link — every other mint path
 *                          (auto-mint, backfill, and the creator's refresh in
 *                          `app/api/posts/[id]/review-link/route.ts`) refuses a
 *                          revoked row on purpose, so that the off-switch stays
 *                          an off-switch.
 *   - `DELETE`           → revoke.
 *
 * The CREATOR's counterpart lives at `POST /api/posts/[id]/review-link`. It is
 * a separate route rather than a widened session check here because the two
 * differ in both authorization (campaign-brand vs `userId` ownership) and in
 * capability (this one may rotate a live link; that one may not).
 * ────────────────────────────────────────────────────────────────────────────
 */
import { NextRequest, NextResponse } from "next/server";
import { EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  mintReviewLink,
  revokeReviewLink,
  buildReviewLinkUrl,
} from "@/lib/review-link/token";
import {
  publicReviewLinkAllowed,
  rawFootageOnly,
  reviewLinkApprovalOn,
} from "@/lib/review-link/gate";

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
      creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true,
      plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
      editedVideoId: true,
      autoFeedbackOverride: true,
      user: { select: { reviewLinksDisabled: true } },
      creatorRequireApproval: true,
      // `brandId` for the IDOR guard; the rest is the approval rule the gate
      // applies (owner 2026-10-23: no link unless approval is on).
      campaign: {
        select: {
          brandId: true,
          requireApproval: true,
          approvalMode: true,
          brand: { select: { orgType: true } },
        },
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
  const eligibility = {
    videoId: post.videoId,
    autoFeedbackOverride: post.autoFeedbackOverride,
    ownerLinksDisabled: post.user?.reviewLinksDisabled ?? false,
    creativePhase: post.creativePhase,
    editClaimDueAt: post.editClaimDueAt, editDeliveryDueAt: post.editDeliveryDueAt,
    editedVideoId: post.editedVideoId,
    plannedEditRequests: post.plannedEditRequests,
    batchEditRequest: post.batchEditRequest,
    creatorRequireApproval: post.creatorRequireApproval,
    campaign: post.campaign,
  };
  if (!publicReviewLinkAllowed(eligibility)) {
    return NextResponse.json(
      {
        error: rawFootageOnly(eligibility)
          ? "There's no finished video to review yet. This post is still in editing, so the only footage on it is the raw clips. A link is created on its own once the final cut is chosen."
          : !reviewLinkApprovalOn(eligibility)
            ? "This post has no review link because approval is off for it."
            : "This video can't have a review link. Attach a video first, or check that review links haven't been switched off for this post.",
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

export const POST = routeHandler(
  "brand/posts/[id]/review-link POST",
  postHandler,
);
export const DELETE = routeHandler(
  "brand/posts/[id]/review-link DELETE",
  deleteHandler,
);
