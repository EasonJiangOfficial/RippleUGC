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
import {
  isTikTokRateCapError,
  TIKTOK_RATE_CAP_MESSAGE,
} from "@/lib/providers/post-for-me";
import { type IgTrialReelType } from "@/lib/providers/types";
import { getPostForMePublishStatus } from "@/lib/providers/post-for-me";
import { checkRateLimit } from "@/lib/rate-limit";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { verifyTargetCampaignIntact } from "@/lib/publish-guard";
import { publishPostEvent } from "@/lib/redis-pubsub";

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

  // Only retry FAILED targets. PUBLISHING means another worker/request may
  // still be inside the provider call; accepting it here can double-post.
  if (target.status !== "FAILED") {
    return NextResponse.json(
      { error: `Target is ${target.status}. Only FAILED targets can be retried` },
      { status: 409 },
    );
  }

  const account = target.connectedAccount;
  if (account.disconnectedAt) {
    return NextResponse.json({ error: "Account is disconnected. Reconnect first." }, { status: 400 });
  }

  // Provider-eligibility guard — mirror the worker publish loop (worker/index.ts
  // ~L768). DIRECT providers publish through OUR platform apps and are only
  // allowed for reviewer accounts during App Review. Without this, a user who
  // connected as REVIEWER and was later demoted could publish through a direct
  // app via the retry button, bypassing the worker's guard and risking the apps
  // getting flagged.
  const DIRECT_PROVIDERS = ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"];
  if (DIRECT_PROVIDERS.includes(account.provider)) {
    const owner = await prisma.user.findUnique({
      where: { id: userId! },
      select: { adminRole: true },
    });
    if (owner?.adminRole !== "REVIEWER") {
      return NextResponse.json(
        {
          error:
            "This account is on a direct provider but is no longer reviewer-eligible. Disconnect and reconnect it to re-route through Post for Me.",
        },
        { status: 403 },
      );
    }
  }

  // Platform-config validation runs BEFORE the atomic claim. If it ran
  // after, a FAILED target that fails validation would be stranded in
  // PUBLISHING (the worker treats PUBLISHING targets as in-flight and skips
  // them). Validating first means an early 400 leaves the target FAILED.
  if (account.platform === "TIKTOK" && !target.tiktokPrivacyLevel) {
    return NextResponse.json(
      {
        error:
          "This TikTok target was scheduled before the compliant flow shipped. Please cancel and re-schedule the post.",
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
          "This YouTube target was scheduled before the YouTube flow shipped. Please cancel and re-schedule the post.",
      },
      { status: 400 },
    );
  }

  // Atomic claim + campaign-delete TOCTOU guard (scenarios P0), run as one
  // interactive transaction so it serializes against dissolveCampaign().
  //
  // The race this closes: the campaign DELETE pre-flight can pass while this
  // target is still FAILED (its parent post FAILED/PARTIALLY_PUBLISHED, not
  // counted by that pre-flight), then dissolveCampaign() runs concurrently
  // with this retry. To serialize the two without a network call inside a
  // lock, this transaction WRITE-TOUCHES the ConnectedAccount row before
  // re-reading the campaign. dissolveCampaign() also writes that same row
  // (connectedAccount.updateMany: campaignId → null) — Postgres serializes
  // row writes, so the two transactions cannot interleave:
  //   - if this retry commits first, dissolveCampaign() then sees the target
  //     PUBLISHING (its in-transaction work blocks on our row write) — but
  //     dissolveCampaign has no in-flight guard, so the route-level pre-flight
  //     is the backstop; either way our re-read below saw the campaign intact.
  //   - if dissolveCampaign() commits first, our write-touch blocks until it
  //     does, then our re-read sees the campaign gone → we abort and never
  //     publish to the detached account.
  type ClaimOutcome =
    | { kind: "ok" }
    | { kind: "claim-lost" }
    | { kind: "campaign-gone"; reason: string };

  const outcome: ClaimOutcome = await prisma.$transaction(async (tx) => {
    // 1. Claim atomically (FAILED → PUBLISHING) so a double-click or two
    //    platform retry buttons cannot double-call the provider.
    const claim = await tx.postTarget.updateMany({
      where: { id: targetId, status: "FAILED" },
      data: { status: "PUBLISHING" },
    });
    if (claim.count === 0) return { kind: "claim-lost" };

    // 2. Write-touch the connected account inside this transaction. This is a
    //    no-op data-wise (updatedAt bumps via @updatedAt) but takes a
    //    row-level write lock that conflicts with dissolveCampaign()'s
    //    connectedAccount.updateMany — forcing the two to serialize.
    await tx.connectedAccount.update({
      where: { id: account.id },
      data: { updatedAt: new Date() },
    });

    // 3. With the lock held, re-read the campaign + account. If the post had
    //    a campaign and it is now gone (or the account was detached), the
    //    campaign was deleted — abort without publishing.
    const campaignCheck = await verifyTargetCampaignIntact(
      post.campaignId,
      account.id,
      tx,
    );
    if (!campaignCheck.intact) {
      // Revert the just-claimed target — publishing is no longer possible.
      await tx.postTarget.update({
        where: { id: targetId },
        data: { status: "CANCELLED" },
      });
      return {
        kind: "campaign-gone",
        reason: campaignCheck.reason ?? "campaign deleted",
      };
    }

    return { kind: "ok" };
  });

  if (outcome.kind === "claim-lost") {
    return NextResponse.json(
      { error: "This target can no longer be retried (already published, cancelled, or retrying)." },
      { status: 409 },
    );
  }
  if (outcome.kind === "campaign-gone") {
    await prisma.postLog.create({
      data: {
        scheduledPostId: postId,
        level: "WARN",
        message: `Retry cancelled for ${account.platform} @${account.username}: campaign was deleted mid-flight (${outcome.reason})`,
      },
    });
    return NextResponse.json(
      {
        error:
          "This post's campaign was deleted. Its account is no longer attached. Retrying would publish to a disconnected campaign.",
      },
      { status: 409 },
    );
  }

  // Retry-target only runs on posts that already attempted a publish (the
  // target is FAILED or stuck PUBLISHING). DRAFT posts have no targets at
  // all, so reaching here without `post.video` would be a structural bug
  // (target exists, post has no video) — surface a clear 409 instead of
  // crashing on the `post.video.storagePath` access. Also keeps TypeScript
  // happy now that `videoId` is nullable on the schema.
  if (!post.video) {
    return NextResponse.json(
      {
        error:
          "This post has no video attached. Finish setting it up in the slideout before retrying.",
      },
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

    let result: { platformPostId: string; providerPostId?: string };
    if (account.provider === "POST_FOR_ME" && target.providerPostId) {
      const existing = await getPostForMePublishStatus(target.providerPostId);
      if (existing.status === "published") {
        result = {
          platformPostId: existing.platformPostId,
          providerPostId: target.providerPostId,
        };
      } else if (existing.status === "pending") {
        await prisma.postTarget.update({
          where: { id: targetId },
          data: { status: "FAILED" },
        });
        return NextResponse.json(
          {
            error:
              "Post for Me is still processing the previous attempt. Wait for it to finish before retrying to avoid a duplicate post.",
          },
          { status: 409 },
        );
      } else {
        result = await publishForAccount(account, {
          videoUrl,
          caption: finalCaption,
          idempotencyKey: target.id,
          onProviderPostCreated: async (providerPostId) => {
            await prisma.postTarget.update({
              where: { id: targetId },
              data: { providerPostId },
            });
          },
          // Instagram Trial Reels — mirror the worker's publish path
          // (worker/index.ts ~L875). Without this, retrying a failed IG
          // Trial Reel silently republishes it as a NORMAL reel. A null
          // column is the valid "normal reel" default, so no legacy guard.
          instagram:
            account.platform === "INSTAGRAM" && target.igTrialReelType
              ? {
                  trialReelType: target.igTrialReelType as IgTrialReelType,
                }
              : undefined,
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
      }
    } else {
      result = await publishForAccount(account, {
        videoUrl,
        caption: finalCaption,
        idempotencyKey: target.id,
        onProviderPostCreated: async (providerPostId) => {
          await prisma.postTarget.update({
            where: { id: targetId },
            data: { providerPostId },
          });
        },
        // Instagram Trial Reels — mirror the worker's publish path
        // (worker/index.ts ~L875). Without this, retrying a failed IG
        // Trial Reel silently republishes it as a NORMAL reel. A null
        // column is the valid "normal reel" default, so no legacy guard.
        instagram:
          account.platform === "INSTAGRAM" && target.igTrialReelType
            ? {
                trialReelType: target.igTrialReelType as IgTrialReelType,
              }
            : undefined,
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
    }
    const platformPostId = result.platformPostId;

    const publishedAt = new Date();
    await prisma.postTarget.update({
      where: { id: targetId },
      data: {
        status: "PUBLISHED",
        platformPostId,
        providerPostId: result.providerPostId,
        publishedAt,
      },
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
        message: `Retry succeeded for ${account.platform} @${account.username}. Post ID: ${platformPostId}`,
      },
    });

    // Recompute the parent post's final status now that this target is
    // PUBLISHED. Mirrors the worker's logic at worker/index.ts:630 so the
    // two code paths agree:
    //   - All targets PUBLISHED                                 -> PUBLISHED
    //   - At least one PUBLISHED + at least one CANCELLED       -> PARTIALLY_PUBLISHED
    //     (CANCELLED targets ARE counted as "didn't go live")
    //   - No non-published-non-cancelled targets remain         -> done
    // Codex pass-3 P3: the previous version unconditionally wrote
    // PUBLISHED when remaining=0, which over-reports success when a
    // sibling target was cancelled mid-flight.
    const targetCounts = await prisma.postTarget.groupBy({
      by: ["status"],
      where: { scheduledPostId: postId },
      _count: { _all: true },
    });
    const countOf = (s: string): number =>
      targetCounts.find((g) => g.status === s)?._count._all ?? 0;
    const liveCount = countOf("PUBLISHED");
    const totalTargets = targetCounts.reduce((acc, g) => acc + g._count._all, 0);
    const remaining = totalTargets - liveCount - countOf("CANCELLED");
    if (remaining === 0 && liveCount > 0) {
      const allLive = liveCount === totalTargets;
      const finalStatus = allLive ? "PUBLISHED" : "PARTIALLY_PUBLISHED";
      await prisma.scheduledPost.update({
        where: { id: postId },
        data: { status: finalStatus, creativePhase: "POSTED" },
      });
      // Notify SSE subscribers so the planner reflects the new live state
      // immediately (parity with the worker's post-publish event).
      publishPostEvent(postId, {
        status: finalStatus,
        creativePhase: "POSTED",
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

    // TikTok's 24h active-creator cap is a transient platform limit — retrying
    // before it resets can't succeed. Surface clear, actionable copy + a 429 so
    // the UI shows "resets within 24h" instead of a generic publish error.
    if (isTikTokRateCapError(fullMessage)) {
      return NextResponse.json(
        { error: TIKTOK_RATE_CAP_MESSAGE, code: "TIKTOK_RATE_CAP" },
        { status: 429 },
      );
    }

    return NextResponse.json({ error: message }, { status: 500 });
  }
}
