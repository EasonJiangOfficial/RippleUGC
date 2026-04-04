/**
 * Slack messaging integration — send approval/info messages and handle interactions.
 * Uses raw Slack Web API calls (no @slack/bolt SDK).
 */

const SLACK_API = "https://slack.com/api";

interface SlackConfig {
  slackBotToken: string;
  slackChannelId: string;
  mentionUserIds: string[];
}

interface PostInfo {
  id: string;
  description: string;
  scheduledAt: Date;
  videoUrl: string;
  campaignName: string;
  submittedBy: string;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

async function postToSlack(botToken: string, body: Record<string, unknown>) {
  const res = await fetch(`${SLACK_API}/chat.postMessage`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function joinChannel(botToken: string, channelId: string) {
  const res = await fetch(`${SLACK_API}/conversations.join`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ channel: channelId }),
  });
  const data = await res.json();
  if (!data.ok) {
    console.warn(`[slack] Failed to auto-join channel ${channelId}: ${data.error}`);
  }
}

// ─── Send Messages ──────────────────────────────────────────────────────────

/**
 * Send a Block Kit message with Approve/Reject buttons.
 * Returns the Slack message timestamp (ts) used as message ID.
 */
export async function sendApprovalMessage(
  config: SlackConfig,
  post: PostInfo
): Promise<string> {
  const mentions = config.mentionUserIds.map((id) => `<@${id}>`).join(" ");

  const blocks = [
    {
      type: "header",
      text: { type: "plain_text", text: "New Video — Approval Required", emoji: true },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Campaign:*\n${post.campaignName}` },
        { type: "mrkdwn", text: `*Submitted By:*\n${post.submittedBy}` },
      ],
    },
    ...(post.description ? [{
      type: "section",
      text: { type: "mrkdwn", text: `*Caption:*\n${post.description}` },
    }] : []),
    {
      type: "section",
      text: { type: "mrkdwn", text: `*Video:* <${post.videoUrl}|View Video>` },
    },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Approve", emoji: true },
          style: "primary",
          action_id: `approve_post:${post.id}`,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Reject", emoji: true },
          style: "danger",
          action_id: `reject_post:${post.id}`,
        },
      ],
    },
  ];

  const body = {
    channel: config.slackChannelId,
    text: `${mentions ? mentions + " " : ""}New video needs approval for campaign "${post.campaignName}"`,
    blocks,
  };

  let data = await postToSlack(config.slackBotToken, body);

  // Auto-join the channel if the bot isn't a member yet
  if (!data.ok && data.error === "not_in_channel") {
    await joinChannel(config.slackBotToken, config.slackChannelId);
    data = await postToSlack(config.slackBotToken, body);
  }

  if (!data.ok) {
    throw new Error(`Slack send failed: ${data.error}`);
  }

  return data.ts as string;
}

/**
 * Send an info-only notification (no buttons).
 */
export async function sendInfoMessage(
  config: SlackConfig,
  post: PostInfo
): Promise<string> {
  const mentions = config.mentionUserIds.map((id) => `<@${id}>`).join(" ");
  const blocks = [
    {
      type: "header",
      text: { type: "plain_text", text: "New Video Scheduled", emoji: true },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Submitted By:*\n${post.submittedBy}` },
        { type: "mrkdwn", text: `*Video Link:*\n<${post.videoUrl}|View Video>` },
      ],
    },
  ];

  const body = {
    channel: config.slackChannelId,
    text: `${mentions ? mentions + " " : ""}New video scheduled for campaign "${post.campaignName}"`,
    blocks,
  };

  let data = await postToSlack(config.slackBotToken, body);

  if (!data.ok && data.error === "not_in_channel") {
    await joinChannel(config.slackBotToken, config.slackChannelId);
    data = await postToSlack(config.slackBotToken, body);
  }

  if (!data.ok) throw new Error(`Slack send failed: ${data.error}`);

  return data.ts as string;
}

/**
 * Update the original message to show the decision and remove buttons.
 */
export async function updateApprovalMessage(
  botToken: string,
  channelId: string,
  messageTs: string,
  status: "APPROVED" | "REJECTED",
  decidedByName: string
): Promise<void> {
  const emoji = status === "APPROVED" ? ":white_check_mark:" : ":x:";
  const label = status === "APPROVED" ? "Approved" : "Rejected";

  // Fetch the original message to preserve video link and details
  const historyRes = await fetch(
    `${SLACK_API}/conversations.history?channel=${channelId}&latest=${messageTs}&limit=1&inclusive=true`,
    { headers: { Authorization: `Bearer ${botToken}` } }
  );
  const historyData = await historyRes.json();
  const originalBlocks: { type: string }[] =
    historyData.ok && historyData.messages?.[0]?.blocks
      ? historyData.messages[0].blocks
      : [];

  // Keep all blocks except the action buttons, then append the decision
  const updatedBlocks = [
    ...originalBlocks.filter((b) => b.type !== "actions"),
    { type: "divider" },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `${emoji} *${label}* by *${decidedByName}*`,
      },
    },
  ];

  const res = await fetch(`${SLACK_API}/chat.update`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      channel: channelId,
      ts: messageTs,
      text: `Video ${label} by ${decidedByName}`,
      blocks: updatedBlocks,
    }),
  });

  const data = await res.json();
  if (!data.ok) {
    console.error(`[slack] Failed to update message: ${data.error}`);
  }
}

// ─── Channel Discovery ─────────────────────────────────────────────────────

export async function fetchChannels(
  botToken: string
): Promise<{ id: string; name: string }[]> {
  const channels: { id: string; name: string }[] = [];
  let cursor: string | undefined;

  do {
    const params = new URLSearchParams({
      types: "public_channel,private_channel",
      limit: "200",
      exclude_archived: "true",
    });
    if (cursor) params.set("cursor", cursor);

    const res = await fetch(`${SLACK_API}/conversations.list?${params}`, {
      headers: { Authorization: `Bearer ${botToken}` },
    });

    const data = await res.json();
    if (!data.ok) throw new Error(`Failed to fetch channels: ${data.error}`);

    for (const ch of data.channels) {
      channels.push({ id: ch.id, name: ch.name });
    }

    cursor = data.response_metadata?.next_cursor || undefined;
  } while (cursor);

  return channels;
}

// ─── Signature Verification ─────────────────────────────────────────────────

/**
 * Verify Slack request signature using HMAC-SHA256.
 */
export function verifySlackSignature(
  rawBody: string,
  timestamp: string,
  signature: string,
  signingSecret: string
): boolean {
  const { createHmac } = require("crypto") as typeof import("crypto");
  const baseString = `v0:${timestamp}:${rawBody}`;
  const expected = "v0=" + createHmac("sha256", signingSecret).update(baseString).digest("hex");

  // Constant-time comparison
  if (expected.length !== signature.length) return false;
  const { timingSafeEqual } = require("crypto") as typeof import("crypto");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}
