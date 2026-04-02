/**
 * POST /api/videos/from-drive-batch/notify
 *
 * Sends a summary notification to Discord/Slack with the Drive folder link
 * and list of scheduled videos for a campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";

const schema = z.object({
  campaignId: z.string().min(1),
  folderUrl: z.string().url(),
  videos: z.array(
    z.object({
      filename: z.string(),
      scheduledAt: z.string(),
    })
  ),
});

const DISCORD_API = "https://discord.com/api/v10";
const SLACK_API = "https://slack.com/api";

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { campaignId, folderUrl, videos } = parsed.data;

  // Verify campaign belongs to user
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // Get messaging integrations
  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId },
  });

  if (integrations.length === 0) {
    return NextResponse.json({
      sent: [],
      skipped: ["No messaging integrations configured"],
    });
  }

  // Get user info for "submitted by"
  const user = await prisma.user.findUnique({ where: { id: userId! } });
  const submittedBy = user?.name || user?.email || "Unknown";

  // Build video list text
  const videoList = videos
    .map((v, i) => {
      const date = new Date(v.scheduledAt);
      const formatted = date.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      return `${i + 1}. **${v.filename}** — ${formatted}`;
    })
    .join("\n");

  const sent: string[] = [];
  const failed: string[] = [];

  for (const integration of integrations) {
    try {
      if (integration.platform === "DISCORD" && integration.botAccessToken && integration.channelId) {
        const botToken = decrypt(integration.botAccessToken);
        const mentions = [
          ...integration.mentionUserIds.map((id) => `<@${id}>`),
          ...integration.mentionRoleIds.map((id) => `<@&${id}>`),
        ].join(" ");

        const discordBody = {
          content: mentions || undefined,
          embeds: [
            {
              title: `Batch Upload — ${campaign.name}`,
              description: `${submittedBy} scheduled **${videos.length}** video(s) from a Google Drive folder.`,
              color: 0x3b82f6,
              fields: [
                { name: "Drive Folder", value: `[Open Folder](${folderUrl})` },
                { name: "Scheduled Videos", value: videoList.slice(0, 1024) },
              ],
              timestamp: new Date().toISOString(),
            },
          ],
        };

        const res = await fetch(`${DISCORD_API}/channels/${integration.channelId}/messages`, {
          method: "POST",
          headers: {
            Authorization: `Bot ${botToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(discordBody),
        });

        if (!res.ok) {
          const err = await res.text();
          throw new Error(`Discord (${res.status}): ${err}`);
        }
        sent.push("Discord");
      }

      if (integration.platform === "SLACK" && integration.slackBotToken && integration.slackChannelId) {
        const botToken = decrypt(integration.slackBotToken);
        const mentions = integration.mentionUserIds.map((id) => `<@${id}>`).join(" ");

        const slackVideoList = videos
          .map((v, i) => {
            const date = new Date(v.scheduledAt);
            const formatted = date.toLocaleString("en-US", {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            });
            return `${i + 1}. *${v.filename}* — ${formatted}`;
          })
          .join("\n");

        const blocks = [
          {
            type: "header",
            text: { type: "plain_text", text: `Batch Upload — ${campaign.name}`, emoji: true },
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `${submittedBy} scheduled *${videos.length}* video(s) from a Google Drive folder.\n\n<${folderUrl}|Open Drive Folder>`,
            },
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `*Scheduled Videos:*\n${slackVideoList.slice(0, 2900)}`,
            },
          },
        ];

        const slackBody = {
          channel: integration.slackChannelId,
          text: `${mentions ? mentions + " " : ""}Batch upload: ${videos.length} video(s) scheduled for ${campaign.name}`,
          blocks,
        };

        const postRes = await fetch(`${SLACK_API}/chat.postMessage`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${botToken}`,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify(slackBody),
        });

        const data = await postRes.json();

        // Auto-join if needed
        if (!data.ok && data.error === "not_in_channel") {
          await fetch(`${SLACK_API}/conversations.join`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${botToken}`,
              "Content-Type": "application/json; charset=utf-8",
            },
            body: JSON.stringify({ channel: integration.slackChannelId }),
          });
          const retryRes = await fetch(`${SLACK_API}/chat.postMessage`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${botToken}`,
              "Content-Type": "application/json; charset=utf-8",
            },
            body: JSON.stringify(slackBody),
          });
          const retryData = await retryRes.json();
          if (!retryData.ok) throw new Error(`Slack: ${retryData.error}`);
        } else if (!data.ok) {
          throw new Error(`Slack: ${data.error}`);
        }

        sent.push("Slack");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[batch-notify] ${integration.platform} error:`, err);
      failed.push(`${integration.platform}: ${msg}`);
    }
  }

  return NextResponse.json({ sent, failed });
}
