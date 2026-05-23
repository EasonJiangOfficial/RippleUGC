/**
 * Unified messaging dispatcher — sends notifications and handles approval decisions
 * across Discord and Slack integrations for a campaign.
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { postQueue, type PublishJobData } from "@/lib/queue";
import { publishPostEvent } from "@/lib/redis-pubsub";
import * as discord from "./discord";
import * as slack from "./slack";

/**
 * Resolve the ID of the campaign that holds messaging configuration for this
 * post's campaign.
 *
 * For brand campaigns (`brandId != null`), the BRAND's master campaign
 * (where `userId == brandId`) is the single source of truth — every creator
 * copy routes feedback to the brand's channels. For personal (non-brand)
 * campaigns, the creator's own campaign holds the config.
 *
 * If a brand campaign has no master row for any reason, we fall back to the
 * campaign itself so that legacy/test setups still work.
 */
export async function resolveMessagingSourceCampaignId(
  campaignId: string,
): Promise<string | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, brandId: true },
  });
  if (!campaign) return null;
  if (!campaign.brandId) return campaign.id;

  const master = await prisma.campaign.findFirst({
    where: { brandId: campaign.brandId, userId: campaign.brandId },
    select: { id: true },
  });
  return master?.id ?? campaign.id;
}

interface PostForNotification {
  id: string;
  description: string;
  scheduledAt: Date;
  /**
   * Nullable as of the draft-row migration — DRAFT posts created via
   * POST /api/posts/draft start with no linked video. notifyNewPost is
   * only invoked from the regular schedule path (POST /api/posts) where
   * videoId is still required, so this widening is purely a type-level
   * compatibility fix. The video lookup tolerates null via an explicit
   * guard.
   */
  videoId: string | null;
  status: string;
  campaign: { id: string; name: string } | null;
  user?: { name: string | null; email: string } | null;
}

/**
 * Send notifications for a new post to all messaging integrations on its campaign.
 * Creates ApprovalRecord entries when the post requires approval (PENDING_APPROVAL status).
 */
export interface NotifyResult {
  sent: string[];       // platforms that received the message
  skipped: string[];    // platforms skipped (missing config)
  failed: string[];     // platforms that threw an error
}

export async function notifyNewPost(post: PostForNotification): Promise<NotifyResult> {
  const result: NotifyResult = { sent: [], skipped: [], failed: [] };

  if (!post.campaign) {
    result.skipped.push("No campaign linked");
    return result;
  }

  // For brand campaigns, the brand's master campaign holds the messaging
  // config that every creator copy routes through.
  const sourceCampaignId =
    (await resolveMessagingSourceCampaignId(post.campaign.id)) ?? post.campaign.id;

  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId: sourceCampaignId },
  });

  if (integrations.length === 0) {
    result.skipped.push("No messaging integrations configured");
    return result;
  }

  // Generate a long-lived signed URL for the video (24 hours). Null
  // videoId means the post is still a DRAFT — notifyNewPost shouldn't
  // be invoked on drafts, but guard so a stray call falls back to "no
  // video" cleanly instead of throwing on `findUnique({ id: null })`.
  const video = post.videoId
    ? await prisma.video.findUnique({ where: { id: post.videoId } })
    : null;
  let videoUrl = "";
  let videoFilename = "video.mp4";
  if (video) {
    videoFilename = video.filename ?? `video-${post.id}.mp4`;
    try {
      const { createSignedDownloadUrl } = await import("@/lib/storage");
      videoUrl = await createSignedDownloadUrl(video.storagePath);
    } catch (err) {
      console.warn("[messaging] Failed to create video URL:", err);
    }
  }

  const baseUrl = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  const submittedBy = post.user?.name || post.user?.email || "Unknown";

  const postInfo = {
    id: post.id,
    description: post.description,
    scheduledAt: post.scheduledAt,
    videoUrl: videoUrl || `${baseUrl}/posts/${post.id}`,
    campaignName: post.campaign.name,
    submittedBy,
  };

  // If the post is PENDING_APPROVAL, always send approval buttons regardless
  // of the per-integration approvalRequired setting.
  const needsApproval = post.status === "PENDING_APPROVAL";

  for (const integration of integrations) {
    try {
      if (integration.platform === "DISCORD") {
        if (!integration.botAccessToken || !integration.channelId || !integration.guildId) {
          result.skipped.push(`Discord (missing ${!integration.channelId ? "channel" : !integration.botAccessToken ? "bot token" : "guild ID"})`);
          continue;
        }
        const botToken = decrypt(integration.botAccessToken);
        const config = {
          botAccessToken: botToken,
          channelId: integration.channelId,
          guildId: integration.guildId,
          mentionUserIds: integration.mentionUserIds,
          mentionRoleIds: integration.mentionRoleIds,
        };

        const messageId = needsApproval
          ? await discord.sendApprovalMessage(config, postInfo)
          : await discord.sendInfoMessage(config, postInfo);

        if (needsApproval) {
          await prisma.approvalRecord.create({
            data: {
              scheduledPostId: post.id,
              platform: "DISCORD",
              messageId,
              channelId: integration.channelId,
            },
          });
        }
        result.sent.push("Discord");
      }

      if (integration.platform === "SLACK") {
        if (!integration.slackBotToken || !integration.slackChannelId) {
          result.skipped.push(`Slack (missing ${!integration.slackChannelId ? "channel" : "bot token"})`);
          continue;
        }
        const botToken = decrypt(integration.slackBotToken);
        const config = {
          slackBotToken: botToken,
          slackChannelId: integration.slackChannelId,
          mentionUserIds: integration.mentionUserIds,
        };

        const messageTs = needsApproval
          ? await slack.sendApprovalMessage(config, postInfo)
          : await slack.sendInfoMessage(config, postInfo);

        if (needsApproval) {
          await prisma.approvalRecord.create({
            data: {
              scheduledPostId: post.id,
              platform: "SLACK",
              messageId: messageTs,
              channelId: integration.slackChannelId,
            },
          });
        }
        result.sent.push("Slack");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[messaging] Failed to notify via ${integration.platform}:`, err);
      result.failed.push(`${integration.platform}: ${msg}`);
    }
  }

  return result;
}

/**
 * Handle an approval decision from Discord or Slack button click.
 * Transitions post status and enqueues BullMQ job if approved.
 *
 * Concurrency: the PENDING_APPROVAL → SCHEDULED/REJECTED transition is an
 * atomic compare-and-set via `updateMany(where: { status: PENDING_APPROVAL })`.
 * Only the caller whose update returns `count === 1` enqueues a BullMQ job,
 * publishes the SSE event, and performs the rest of the side effects. All
 * other concurrent approvers/rejectors receive a 409 conflict.
 */
export async function handleApprovalDecision(
  postId: string,
  platform: "DISCORD" | "SLACK",
  decision: "APPROVED" | "REJECTED",
  decidedBy: string,
  decidedByName: string
): Promise<{ success: boolean; error?: string }> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    include: { campaign: true },
  });

  if (!post) return { success: false, error: "Post not found" };
  if (post.status !== "PENDING_APPROVAL") {
    return { success: false, error: `Post is already ${post.status}` };
  }

  if (decision === "APPROVED") {
    const timeUntilScheduled = post.scheduledAt.getTime() - Date.now();
    const jobId = `post-${postId}-${Date.now()}`;
    const scheduledTimePassed = timeUntilScheduled <= 0;
    const bufferMs = 5 * 60 * 1000;
    const newScheduledAt = scheduledTimePassed
      ? new Date(Date.now() + bufferMs)
      : null;

    // Atomic claim: only the winner transitions PENDING_APPROVAL → SCHEDULED.
    const claim = await prisma.scheduledPost.updateMany({
      where: { id: postId, status: "PENDING_APPROVAL" },
      data: {
        status: "SCHEDULED",
        publishJobId: jobId,
        ...(newScheduledAt ? { scheduledAt: newScheduledAt } : {}),
      },
    });

    if (claim.count === 0) {
      // Someone else approved/rejected this first — re-read for error clarity.
      const fresh = await prisma.scheduledPost.findUnique({
        where: { id: postId },
        select: { status: true },
      });
      return {
        success: false,
        error: `Post is already ${fresh?.status ?? "not pending approval"}`,
      };
    }

    // Winner only: enqueue, update approval record, fan-out SSE, message ack.
    if (scheduledTimePassed) {
      await postQueue.add(
        "publish-post",
        { scheduledPostId: postId } satisfies PublishJobData,
        { delay: bufferMs, jobId }
      );
      console.log(`[messaging] Post ${postId} approved — scheduled time passed, posting in 5 minutes`);
    } else {
      await postQueue.add(
        "publish-post",
        { scheduledPostId: postId } satisfies PublishJobData,
        { delay: timeUntilScheduled, jobId }
      );
    }

    // Update all PostTarget statuses to SCHEDULED too
    await prisma.postTarget.updateMany({
      where: { scheduledPostId: postId, status: "PENDING_APPROVAL" },
      data: { status: "SCHEDULED" },
    });

    publishPostEvent(postId, { status: "SCHEDULED" });
  } else {
    // Atomic claim for REJECT.
    const claim = await prisma.scheduledPost.updateMany({
      where: { id: postId, status: "PENDING_APPROVAL" },
      data: { status: "REJECTED" },
    });

    if (claim.count === 0) {
      const fresh = await prisma.scheduledPost.findUnique({
        where: { id: postId },
        select: { status: true },
      });
      return {
        success: false,
        error: `Post is already ${fresh?.status ?? "not pending approval"}`,
      };
    }

    // Flip all targets from PENDING_APPROVAL → REJECTED so the UI doesn't
    // keep showing per-account "pending approval" badges on rejected posts.
    await prisma.postTarget.updateMany({
      where: { scheduledPostId: postId, status: "PENDING_APPROVAL" },
      data: { status: "REJECTED" },
    });

    publishPostEvent(postId, { status: "REJECTED" });
  }

  // Below runs only for the WINNER of the atomic claim.

  // Update the approval record (best-effort — records may not exist for
  // approvals that came through the UI rather than Discord/Slack).
  const approvalRecord = await prisma.approvalRecord.findFirst({
    where: { scheduledPostId: postId, platform, status: "PENDING" },
  });

  if (approvalRecord) {
    await prisma.approvalRecord.update({
      where: { id: approvalRecord.id },
      data: {
        status: decision,
        decidedBy,
        decidedByName,
        decidedAt: new Date(),
      },
    });
  }

  // Update all approval messages across platforms
  await updateAllApprovalMessages(postId, decision, decidedByName);

  return { success: true };
}

/**
 * Update all Discord/Slack messages for a post after a decision.
 */
async function updateAllApprovalMessages(
  postId: string,
  status: "APPROVED" | "REJECTED",
  decidedByName: string
): Promise<void> {
  const records = await prisma.approvalRecord.findMany({
    where: { scheduledPostId: postId },
  });

  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: { campaignId: true },
  });

  // Resolve messaging config from the brand's master campaign if this is a
  // brand campaign — same source of truth as notifyNewPost.
  let integrations: Awaited<
    ReturnType<typeof prisma.campaignMessaging.findMany>
  > = [];
  if (post?.campaignId) {
    const sourceId =
      (await resolveMessagingSourceCampaignId(post.campaignId)) ?? post.campaignId;
    integrations = await prisma.campaignMessaging.findMany({
      where: { campaignId: sourceId },
    });
  }

  for (const record of records) {
    try {
      if (record.platform === "DISCORD") {
        const integration = integrations.find(
          (i) => i.platform === "DISCORD" && i.botAccessToken
        );
        if (integration?.botAccessToken) {
          const botToken = decrypt(integration.botAccessToken);
          await discord.updateApprovalMessage(
            botToken,
            record.channelId,
            record.messageId,
            status,
            decidedByName
          );
        }
      }

      if (record.platform === "SLACK") {
        const integration = integrations.find(
          (i) => i.platform === "SLACK" && i.slackBotToken
        );
        if (integration?.slackBotToken) {
          const botToken = decrypt(integration.slackBotToken);
          await slack.updateApprovalMessage(
            botToken,
            record.channelId,
            record.messageId,
            status,
            decidedByName
          );
        }
      }
    } catch (err) {
      console.error(`[messaging] Failed to update ${record.platform} message:`, err);
    }
  }
}
