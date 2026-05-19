/**
 * POST /api/posts/[id]/approve
 * Manually approve a post that's PENDING_APPROVAL. User must own the campaign or be brand authorized.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { gatePostingForAccounts } from "@/lib/providers/gate";
import { handleApprovalDecision } from "@/lib/messaging";
import { checkRateLimit } from "@/lib/rate-limit";
import { createNotification } from "@/lib/notification-service";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, userId, error } = await requireSession();
  if (error) return error;

  const adminRole = (session?.user as { adminRole?: string } | undefined)?.adminRole;
  const email = session?.user?.email;

  const rl = await checkRateLimit(`approve:${userId}`, { maxRequests: 20, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  const { id } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    include: { campaign: true, targets: { select: { connectedAccountId: true } } },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Approval enqueues a publish job — gate behind the same per-account
  // check as POST /api/posts. Admins/reviewers always pass; non-admins
  // can only approve posts that target POST_FOR_ME accounts.
  const gateFail = await gatePostingForAccounts({
    adminRole,
    email,
    connectedAccountIds: post.targets.map((t) => t.connectedAccountId),
  });
  if (gateFail) return gateFail;

  // Authorization: post owner, campaign owner, brand owner, or brand team member
  const isPostOwner = post.userId === userId;
  const isCampaignOwner = post.campaign?.userId === userId;
  const isBrandAuthorized = await checkBrandAccessForApproval(userId!, post.campaign?.brandId);

  if (!isPostOwner && !isCampaignOwner && !isBrandAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json({ error: `Post is ${post.status}, not pending approval` }, { status: 409 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId! }, select: { name: true, email: true } });

  const result = await handleApprovalDecision(
    id,
    "DISCORD",
    "APPROVED",
    userId!,
    user?.name ?? user?.email ?? "Campaign Owner"
  );

  if (!result.success) {
    // Conflict: another approver/rejector won the atomic claim, or the post
    // already moved out of PENDING_APPROVAL between the authz check and here.
    const isConflict =
      typeof result.error === "string" && result.error.startsWith("Post is already");
    return NextResponse.json(
      { error: result.error },
      { status: isConflict ? 409 : 400 }
    );
  }

  // Notify the post creator that their post was approved — only the winner of
  // the atomic claim reaches here, so this fires at most once.
  if (post.userId !== userId) {
    createNotification({
      userId: post.userId,
      type: "BRAND_APPROVED",
      title: "Your post was approved",
      body: `Your post in "${post.campaign?.name ?? "a campaign"}" has been approved and will be published as scheduled.`,
      linkUrl: `/posts/${id}`,
    }).catch(() => {});
  }

  return NextResponse.json({ ok: true });
}

async function checkBrandAccessForApproval(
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
