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
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";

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

  // Accept FAILED and PUBLISHING. A target stuck in PUBLISHING is the
  // recovery case: the worker crashed after the atomic claim but before
  // writing the result, and the worker itself conservatively skips
  // PUBLISHING targets to avoid an auto double-post. This endpoint is the
  // user-initiated escape hatch — they accept the small re-post risk.
  if (target.status !== "FAILED" && target.status !== "PUBLISHING") {
    return NextResponse.json(
      { error: `Target is ${target.status} — only FAILED or stuck (PUBLISHING) targets can be retried` },
      { status: 409 },
    );
  }

  const account = target.connectedAccount;
  if (account.disconnectedAt) {
    return NextResponse.json({ error: "Account is disconnected. Reconnect first." }, { status: 400 });
  }

  // Platform-config validation runs BEFORE the atomic claim. If it ran
  // after, a FAILED target that fails validation would be stranded in
  // PUBLISHING (the worker treats PUBLISHING targets as in-flight and skips
  // them). Validating first means an early 400 leaves the target FAILED.
  if (account.platform === "TIKTOK" && !target.tiktokPrivacyLevel) {
    return NextResponse.json(
      {
        error:
          "This TikTok target was scheduled before the compliant flow shipped — please cancel and re-schedule the post.",
      },
      { status: 400 },
    );
  }
  // YouTube needs privacy + an explicit COPPA made-for-kids choice.
  if (
    account.platform === "YOUTUBE" &&
    (!target.youtubePrivacy || target.youtubeMadeForKids === null)
  ) {
    return NextResponse.json(
      {
        error:
          "This YouTube target was scheduled before the YouTube flow shipped — please cancel and re-schedule the post.",
      },
      { status: 400 },
    );
  }

  // For a FAILED target, claim atomically (FAILED → PUBLISHING) so a
  // double-click can't double-call the platform API. For a stuck PUBLISHING
  // target this is already a manual recovery override — the user explicitly
  // chose to retry a target whose prior attempt's outcome is unknown; the
  // 10/min rate limit bounds accidental repeats.
  if (target.status === "FAILED") {
    const claim = await prisma.postTarget.updateMany({
      where: { id: targetId, status: "FAILED" },
      data: { status: "PUBLISHING" },
    });
    if (claim.count === 0) {
      return NextResponse.json(
        { error: "This target can no longer be retried (already published, cancelled, or retrying)." },
        { status: 409 },
      );
    }
  }
  // (target.status === "PUBLISHING" — already in the right state, proceed.)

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
      // Mirrors the worker's publish path — the retry route previously
      // omitted this block entirely, so retrying a YouTube target sent
      // options.youtube=undefined and the provider rejected it.
      youtube:
        account.platform === "YOUTUBE"
          ? {
              title:
                target.youtubeTitle?.trim() ||
                finalCaption.split("\n")[0]?.trim() ||
                "Untitled",
              privacyStatus:
                (target.youtubePrivacy as
                  | "public"
                  | "unlisted"
                  | "private") ?? "public",
              categoryId: target.youtubeCategoryId ?? "22",
              madeForKids: target.youtubeMadeForKids ?? false,
            }
          : undefined,
    });
    const platformPostId = result.platformPostId;

    const publishedAt = new Date();
    await prisma.postTarget.update({
      where: { id: targetId },
      data: { status: "PUBLISHED", platformPostId, publishedAt },
    });

    // Register the retried post as a PlatformPost immediately so it is
    // tracked (views / earnings / matching) identically to a scraped post
    // from the moment it goes live. Dedupe is on (connectedAccountId,
    // platformPostId) — the later feed sync updates this row instead of
    // double-counting. Best-effort: the post is already live.
    try {
      await trackPublishedPost({
        postTargetId: targetId,
        connectedAccountId: account.id,
        platform: account.platform,
        platformPostId,
        caption: finalCaption,
        mediaUrl: post.video.thumbnailPath
          ? getPublicUrl(post.video.thumbnailPath)
          : null,
        postedAt: publishedAt,
      });
    } catch (trackErr) {
      console.error(
        `[retry-target] Published OK but failed to register PlatformPost for ${account.platform} @${account.username}:`,
        trackErr instanceof Error ? trackErr.message : String(trackErr),
      );
    }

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

    // Auto-link cross-platform PlatformPosts that originated from this same
    // ScheduledPost — mirrors the worker's post-publish linking. Without it,
    // a video whose IG target published in the worker and whose TikTok
    // target only succeeded here via retry would stay two standalone posts
    // (double-counted in earnings) until a later match/refresh path. Now
    // that trackPublishedPost mints the PlatformPost rows at publish time,
    // the rows exist and linking can run immediately. Guarded at 2+
    // published targets — a single-platform post has nothing to unify.
    const publishedTargets = await prisma.postTarget.count({
      where: { scheduledPostId: postId, status: "PUBLISHED" },
    });
    if (publishedTargets >= 2) {
      await linkFromScheduledPosts(userId!, postId).catch((e) =>
        console.error("[retry-target] Failed to auto-link published posts:", e),
      );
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
