/**
 * POST /api/posts/[id]/resend-approval
 * Resend Discord/Slack approval notification for a PENDING_APPROVAL post.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { notifyNewPost } from "@/lib/messaging";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      campaign: true,
      user: { select: { name: true, email: true } },
    },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json(
      { error: `Post is ${post.status}, not pending approval` },
      { status: 400 }
    );
  }

  if (!post.campaign) {
    return NextResponse.json(
      { error: "Post has no campaign with messaging integrations" },
      { status: 400 }
    );
  }

  try {
    const result = await notifyNewPost(post);

    if (result.sent.length === 0) {
      const reason = result.failed.length > 0
        ? result.failed.join("; ")
        : result.skipped.join("; ");
      return NextResponse.json(
        { error: `No notifications sent: ${reason}` },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      sent: result.sent,
      ...(result.skipped.length > 0 ? { skipped: result.skipped } : {}),
      ...(result.failed.length > 0 ? { failed: result.failed } : {}),
    });
  } catch (err) {
    console.error("[resend-approval] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to resend" },
      { status: 500 }
    );
  }
}
