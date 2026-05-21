/**
 * POST /api/posts/[id]/retry-target
 * Immediately retry publishing a single failed PostTarget.
 * Skips warmup — goes straight to platform API.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";
import { publishForAccount } from "@/lib/providers";
import { checkRateLimit } from "@/lib/rate-limit";

const schema = z.object({
  targetId: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`retry-target:${userId}`, { maxRequests: 10, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many retries. Wait a moment." }, { status: 429 });

  const { id: postId } = await params;
  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "targetId is required" }, { status: 400 });
  }

  const { targetId } = parsed.data;

  // Load post + target + account
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId: userId! },
    include: { video: true },
  });
  if (!post) return NextResponse.json({ error: "Post not found" }, { status: 404 });

  const target = await prisma.postTarget.findFirst({
    where: { id: targetId, scheduledPostId: postId },
    include: { connectedAccount: true },
  });
  if (!target) return NextResponse.json({ error: "Target not found" }, { status: 404 });

  if (target.status !== "FAILED") {
    return NextResponse.json({ error: `Target is ${target.status}, not FAILED` }, { status: 409 });
  }

  const account = target.connectedAccount;
  if (account.disconnectedAt) {
    return NextResponse.json({ error: "Account is disconnected. Reconnect first." }, { status: 400 });
  }

  // Atomic claim: flip FAILED → PUBLISHING in one statement so a double-click
  // (or the worker concurrently retrying) can't both call the platform API.
  const claim = await prisma.postTarget.updateMany({
    where: { id: targetId, status: "FAILED" },
    data: { status: "PUBLISHING" },
  });
  if (claim.count === 0) {
    return NextResponse.json(
      { error: "This target is already being retried." },
      { status: 409 },
    );
  }

  // Log
  await prisma.postLog.create({
    data: {
      scheduledPostId: postId,
      level: "INFO",
      message: `Retrying ${account.platform} @${account.username}...`,
    },
  });

  try {
    const videoUrl = getPublicUrl(post.video.storagePath);
    const finalCaption = post.hashtags
      ? `${post.description}\n\n${post.hashtags}`
      : post.description;

    if (account.platform === "TIKTOK" && !target.tiktokPrivacyLevel) {
      return NextResponse.json(
        {
          error:
            "This TikTok target was scheduled before the compliant flow shipped — please cancel and re-schedule the post.",
        },
        { status: 400 },
      );
    }

    const result = await publishForAccount(account, {
      videoUrl,
      caption: finalCaption,
      tiktok:
        account.platform === "TIKTOK"
          ? {
              privacyLevel: target.tiktokPrivacyLevel as
                | "PUBLIC_TO_EVERYONE"
                | "MUTUAL_FOLLOW_FRIENDS"
                | "FOLLOWER_OF_CREATOR"
                | "SELF_ONLY",
              allowComment: target.tiktokAllowComment,
              allowDuet: target.tiktokAllowDuet,
              allowStitch: target.tiktokAllowStitch,
              isBrandOrganic: target.tiktokIsBrandOrganic,
              isBrandedContent: target.tiktokIsBrandedContent,
            }
          : undefined,
    });
    const platformPostId = result.platformPostId;

    await prisma.postTarget.update({
      where: { id: targetId },
      data: { status: "PUBLISHED", platformPostId, publishedAt: new Date() },
    });

    await prisma.postLog.create({
      data: {
        scheduledPostId: postId,
        level: "INFO",
        message: `Retry succeeded for ${account.platform} @${account.username} — post ID: ${platformPostId}`,
      },
    });

    // Check if all targets are now published — update overall post status
    const remaining = await prisma.postTarget.count({
      where: { scheduledPostId: postId, status: { notIn: ["PUBLISHED", "CANCELLED"] } },
    });
    if (remaining === 0) {
      await prisma.scheduledPost.update({
        where: { id: postId },
        data: { status: "PUBLISHED" },
      });
    }

    return NextResponse.json({ ok: true, platformPostId });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    const isAxiosLike = (e: unknown): e is { response?: { data?: unknown; status?: number } } =>
      typeof e === "object" && e !== null && "response" in e;
    const apiDetail = isAxiosLike(err) && err.response?.data
      ? JSON.stringify(err.response.data)
      : "";
    const httpStatus = isAxiosLike(err) ? err.response?.status ?? "" : "";

    await prisma.postTarget.update({
      where: { id: targetId },
      data: { status: "FAILED" },
    });

    const fullMessage = `Retry failed for ${account.platform} @${account.username}: ${message}${httpStatus ? ` | HTTP ${httpStatus}` : ""}${apiDetail ? ` | API: ${apiDetail}` : ""}`;

    await prisma.postLog.create({
      data: {
        scheduledPostId: postId,
        level: "ERROR",
        message: fullMessage,
      },
    });

    return NextResponse.json({ error: message }, { status: 500 });
  }
}
