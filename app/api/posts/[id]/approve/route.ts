/**
 * POST /api/posts/[id]/approve
 * Manually approve a post that's PENDING_APPROVAL. User must own the campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { handleApprovalDecision } from "@/lib/messaging";
import { checkRateLimit } from "@/lib/rate-limit";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`approve:${userId}`, { maxRequests: 20, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  const { id } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    include: { campaign: true },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  if (post.userId !== userId && post.campaign?.userId !== userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json({ error: `Post is ${post.status}, not pending approval` }, { status: 409 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId! }, select: { name: true, email: true } });

  const result = await handleApprovalDecision(
    id,
    "DISCORD", // platform is for record-keeping; manual approval works cross-platform
    "APPROVED",
    userId!,
    user?.name ?? user?.email ?? "Campaign Owner"
  );

  if (!result.success) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
