/**
 * POST /api/posts/[id]/cancel-warmup
 *
 * Removes any pending BullMQ warmup jobs (pre-post + post-post) for the
 * given scheduled post. Safe to call even if warmup was never queued.
 * Does NOT change the post's status — the post stays SCHEDULED and will
 * still publish at its scheduled time, just without the warmup sessions.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { cancelWarmupJobs } from "@/lib/queue";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Ownership check — only the post's owner may cancel its warmup.
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: { id: true, status: true },
  });
  if (!post) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Only makes sense for posts that are still pending publication.
  const cancelable = ["SCHEDULED", "PENDING_APPROVAL", "FAILED", "REJECTED"];
  if (!cancelable.includes(post.status)) {
    return NextResponse.json(
      { error: `Cannot cancel warmup for a post with status ${post.status}` },
      { status: 409 },
    );
  }

  await cancelWarmupJobs(id);

  // Clear the flag so the "Cancel warmup" button hides after successful cancel.
  await prisma.scheduledPost.update({
    where: { id },
    data: { warmupScheduled: false },
  });

  return NextResponse.json({ ok: true });
}
