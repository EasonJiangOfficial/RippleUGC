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

interface PostForNotification {
  id: string;
  description: string;
  scheduledAt: Date;
  videoId: string;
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

  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId: post.campaign.id },
  });

  if (integrations.length === 0) {
    result.skipped.push("No messaging integrations configured");
    return result;
  }

  // Generate a long-lived signed URL for the video (24 hours)
  const video = await prisma.video.findUnique({ where: { id: post.videoId } });
  let videoUrl = "";
  let videoFilename = "video.mp4";
  if (video) {
    videoFilename = video.filename ?? `video-${post.id}.mp4`;
    try {
      const { supabase, STORAGE_BUCKET } = await import("@/lib/supabase");
      const { data, error } = await supabase.storage
        .from(STORAGE_BUCKET)
        .createSignedUrl(video.storagePath, 86400, { download: false }); // 24h, inline viewing
      if (data && !error) {
        videoUrl = data.signedUrl;
      }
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

  // Update the approval record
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

  if (decision === "APPROVED") {
    const timeUntilScheduled = post.scheduledAt.getTime() - Date.now();

    if (timeUntilScheduled <= 0) {
      // Scheduled time has already passed — post in 5 minutes
      const bufferMs = 5 * 60 * 1000;
      const newScheduledAt = new Date(Date.now() + bufferMs);
      await prisma.scheduledPost.update({
        where: { id: postId },
        data: { status: "SCHEDULED", scheduledAt: newScheduledAt },
      });
      await postQueue.add(
        "publish-post",
        { scheduledPostId: postId } satisfies PublishJobData,
        { delay: bufferMs, jobId: `post-${postId}` }
      );
      console.log(`[messaging] Post ${postId} approved — scheduled time passed, posting in 5 minutes`);
    } else {
      // Still in the future — schedule normally
      await prisma.scheduledPost.update({
        where: { id: postId },
        data: { status: "SCHEDULED" },
      });

      await postQueue.add(
        "publish-post",
        { scheduledPostId: postId } satisfies PublishJobData,
        { delay: timeUntilScheduled, jobId: `post-${postId}` }
      );
    }

    // Update all PostTarget statuses to SCHEDULED too
    await prisma.postTarget.updateMany({
      where: { scheduledPostId: postId, status: "PENDING_APPROVAL" },
      data: { status: "SCHEDULED" },
    });

    publishPostEvent(postId, { status: "SCHEDULED" });
  } else {
    await prisma.scheduledPost.update({
      where: { id: postId },
      data: { status: "REJECTED" },
    });

    publishPostEvent(postId, { status: "REJECTED" });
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
    include: {
      campaign: { include: { messagingIntegrations: true } },
    },
  });

  for (const record of records) {
    try {
      if (record.platform === "DISCORD") {
        const integration = post?.campaign?.messagingIntegrations.find(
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
        const integration = post?.campaign?.messagingIntegrations.find(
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
