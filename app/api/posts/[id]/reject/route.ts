/**
 * POST /api/posts/[id]/reject
 * Manually reject a post that's PENDING_APPROVAL. User must own the campaign or be brand authorized.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { handleApprovalDecision } from "@/lib/messaging";
import { createNotification } from "@/lib/notification-service";
import { POSTING_ENABLED, POSTING_DISABLED_MESSAGE } from "@/lib/feature-flags";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!POSTING_ENABLED) {
    return NextResponse.json(
      { error: POSTING_DISABLED_MESSAGE, code: "POSTING_DISABLED" },
      { status: 503 }
    );
  }
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const body = await req.json().catch(() => ({}));
  const reason = typeof body.reason === "string" ? body.reason.trim() : undefined;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    include: { campaign: true },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Authorization: post owner, campaign owner, brand owner, or brand team member
  const isPostOwner = post.userId === userId;
  const isCampaignOwner = post.campaign?.userId === userId;
  const isBrandAuthorized = await checkBrandAccessForReject(userId!, post.campaign?.brandId);

  if (!isPostOwner && !isCampaignOwner && !isBrandAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json({ error: `Post is ${post.status}, not pending approval` }, { status: 409 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId! }, select: { name: true, email: true } });

  // handleApprovalDecision performs an atomic compare-and-set from
  // PENDING_APPROVAL → REJECTED; only the winner proceeds past this call,
  // so the rejection-reason write and notification below fire at most once
  // even under concurrent reject requests from multiple team members.
  const result = await handleApprovalDecision(
    id,
    "DISCORD",
    "REJECTED",
    userId!,
    user?.name ?? user?.email ?? "Campaign Owner"
  );

  if (!result.success) {
    const isConflict =
      typeof result.error === "string" && result.error.startsWith("Post is already");
    return NextResponse.json(
      { error: result.error },
      { status: isConflict ? 409 : 400 }
    );
  }

  // Save rejection reason AFTER the atomic claim — avoids overwriting a
  // reason for a post that another team member already approved.
  if (reason) {
    await prisma.scheduledPost.update({
      where: { id },
      data: { rejectionReason: reason },
    });
  }

  // Notify the post creator that their post was rejected — only the winner
  // of the atomic claim reaches here, so this fires at most once.
  if (post.userId !== userId) {
    const reasonText = reason ? ` Reason: "${reason}"` : "";
    createNotification({
      userId: post.userId,
      type: "BRAND_REJECTED",
      title: "Your post was rejected",
      body: `Your post in "${post.campaign?.name ?? "a campaign"}" was rejected.${reasonText}`,
      linkUrl: `/posts/${id}`,
    }).catch(() => {});
  }

  return NextResponse.json({ ok: true });
}

async function checkBrandAccessForReject(
  userId: string,
  brandId: string | null | undefined
): Promise<boolean> {
  if (!brandId) return false;
  if (userId === brandId) return true;
  const membership = await prisma.brandTeamMember.findFirst({
    where: { brandId, userId },
  });
  return !!membership;
}
