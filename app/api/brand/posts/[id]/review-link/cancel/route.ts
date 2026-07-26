/**
 * POST /api/brand/posts/[id]/review-link/cancel
 *
 * The UNDO for an anonymous approval, and the reason the 30-minute hold
 * (`LINK_APPROVAL_PUBLISH_BUFFER_MS`) is worth having: during that window the
 * brand can pull the post back to PENDING_APPROVAL before it publishes
 * irreversibly to a live social account.
 *
 * Scoped to LINK-sourced approvals only (`cancelLinkApproval` checks
 * `reviewDecidedVia`), so this never becomes a second, less-guarded way to
 * unwind a normal authenticated brand decision.
 *
 * Idempotent and safe-if-already-published — the outcomes are distinct so the
 * UI can say "cancelled", "already back in review", or "too late, it published"
 * instead of a generic failure.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { cancelLinkApproval } from "@/lib/review-link/cancel";

type Params = { params: Promise<{ id: string }> };

async function cancelHandler(_req: NextRequest, { params }: Params) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;

  const rl = await checkRateLimit(`review-link:cancel:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;

  // IDOR guard — same shape as the approve route: a post under another brand
  // is indistinguishable from a missing one.
  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { id: true, campaign: { select: { brandId: true } } },
  });
  if (!post || !post.campaign?.brandId || post.campaign.brandId !== brandId) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const result = await cancelLinkApproval(post.id);

  // Every outcome is a 200 with an explicit discriminator: none of these is a
  // client error, and the UI needs to distinguish them to say something true.
  return NextResponse.json({
    ok: result.ok,
    outcome: result.outcome,
  });
}

export const POST = withJsonErrorBoundary(
  "brand/posts/[id]/review-link/cancel POST",
  cancelHandler,
);
