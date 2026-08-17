/**
 * Slack messaging provider — Auto Feedback (WS-3).
 *
 * Fills the foundation stubs (see #254) with real Slack Web-API
 * implementations. Mirror of lib/messaging/discord.ts:
 *   - sendApprovalMessage / sendInfoMessage → chat.postMessage (Block Kit)
 *   - updateApprovalMessage                 → chat.update (strip actions block)
 *   - fetchChannels                         → conversations.list (paginated)
 *   - verifySlackSignature                  → HMAC-SHA256 over `v0:ts:body`
 *
 * Contract honoured:
 *   - Button action_ids: `approve_post:{postId}` / `reject_post:{postId}`.
 *   - Video links use the SIGNED URL the dispatcher pre-resolves (D7).
 *   - verifySlackSignature constant-time compares and rejects a timestamp older
 *     than 300s (replay) so the webhook route can 401/403 — never throws on
 *     attacker input.
 */
import { createHmac, timingSafeEqual } from "crypto";
import type { ApprovalPostInfo, SharedFeedbackInfo } from "./discord";
import { sharedFeedbackTitle } from "./discord";
import { slackApiRequest } from "./http";
import { approveSpendsCreditsCopy } from "@/lib/plan/premium-rail";
import {
  buildSlackRejectModalMetadata,
  MAX_REJECT_REASON_LENGTH,
  SLACK_REJECT_MODAL_CALLBACK_ID,
  SLACK_REJECT_REASON_ACTION_ID,
  SLACK_REJECT_REASON_BLOCK_ID,
  type SlackRejectModalMeta,
} from "./decision";

export type { ApprovalPostInfo, SharedFeedbackInfo };

/** Slack Web API base. */
const SLACK_API = "https://slack.com/api";
/** Replay window for request-signature timestamps (seconds). */
const SLACK_REPLAY_WINDOW_SEC = 300;

/** Resolved (decrypted) Slack config the dispatcher passes to a send. */
export interface SlackSendConfig {
  /** Decrypted bot token (the dispatcher decrypts before calling). */
  readonly slackBotToken: string;
  /** RESOLVED destination channel id (per-creator — R1 — or fallback). */
  readonly slackChannelId: string;
  readonly mentionUserIds: readonly string[];
}

/** Thrown when a required Slack credential is missing. */
export class SlackConfigError extends Error {
  constructor(message: string) {
    super(`[messaging/slack] ${message}`);
    this.name = "SlackConfigError";
  }
}

/** Validate the bot token shape and return the bearer header. */
function botAuth(token: string): Record<string, string> {
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new SlackConfigError(
      "bot token is empty. Connect the brand's Slack workspace first.",
    );
  }
  return { Authorization: `Bearer ${token}` };
}

/** Truncate to a Slack text limit. */
function clamp(value: string, max: number): string {
  if (typeof value !== "string") return "";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** @-mention prefix for the configured Slack user ids. */
function mentionLine(config: SlackSendConfig): string {
  return config.mentionUserIds.map((id) => `<@${id}>`).join(" ");
}

/** Block Kit blocks for a pending approval (context + actions). */
function approvalBlocks(post: ApprovalPostInfo, mention: string) {
  const header = mention ? `${mention}\n` : "";
  const tsUnix = Math.floor(post.scheduledAt.getTime() / 1000);
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: clamp(
          `${header}*Approval needed: ${post.campaignName}*\n${post.description || "(no caption)"}`,
          3000,
        ),
      },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Submitted by:*\n${clamp(post.submittedBy, 1000)}` },
        { type: "mrkdwn", text: `*Scheduled:*\n<!date^${tsUnix}^{date_short_pretty} {time}|scheduled>` },
      ],
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: `<${post.videoUrl}|Download / preview video>` },
    },
    // ⛳ THE PRICE, IMMEDIATELY ABOVE THE BUTTONS (2026-08-16). Approving a
    // boosted post spends the CREATOR's credits at the click, and a mapped Slack
    // channel is the widest approve surface in the product. Same sentence as the
    // brand/VA queues — a `context` block so it reads as a caveat on the action
    // rather than competing with the caption. Absent entirely on a free post.
    ...(post.approveCredits != null
      ? [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: clamp(
                  `⚠️ ${approveSpendsCreditsCopy({
                    audience: "reviewer",
                    credits: post.approveCredits,
                  })}`,
                  3000,
                ),
              },
            ],
          },
        ]
      : []),
    {
      type: "actions",
      block_id: `approval:${post.id}`,
      elements: [
        {
          type: "button",
          style: "primary",
          text: { type: "plain_text", text: "Approve" },
          action_id: `approve_post:${post.id}`,
          value: post.id,
        },
        {
          type: "button",
          style: "danger",
          text: { type: "plain_text", text: "Reject" },
          action_id: `reject_post:${post.id}`,
          value: post.id,
        },
      ],
    },
  ];
}

/**
 * Send an approval message (Block Kit + Approve/Reject buttons). Returns the
 * message `ts` so an ApprovalRecord can be stamped for later edit.
 */
export async function sendApprovalMessage(
  config: SlackSendConfig,
  post: ApprovalPostInfo,
): Promise<string> {
  const res = await slackApiRequest<{ ok: boolean; ts?: string; error?: string }>(
    `${SLACK_API}/chat.postMessage`,
    {
      method: "POST",
      headers: { ...botAuth(config.slackBotToken), "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        channel: config.slackChannelId,
        text: `Approval needed: ${post.campaignName}`, // notification fallback
        blocks: approvalBlocks(post, mentionLine(config)),
      }),
    },
  );
  if (!res.ts) {
    throw new SlackConfigError("chat.postMessage returned no message ts");
  }
  return res.ts;
}

/** Send an informational message (no buttons). Returns the message ts. */
export async function sendInfoMessage(
  config: SlackSendConfig,
  post: ApprovalPostInfo,
): Promise<string> {
  const blocks = approvalBlocks(post, mentionLine(config)).filter(
    (b) => b.type !== "actions",
  );
  const res = await slackApiRequest<{ ok: boolean; ts?: string; error?: string }>(
    `${SLACK_API}/chat.postMessage`,
    {
      method: "POST",
      headers: { ...botAuth(config.slackBotToken), "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        channel: config.slackChannelId,
        text: `Update: ${post.campaignName}`,
        blocks,
      }),
    },
  );
  if (!res.ts) throw new SlackConfigError("chat.postMessage returned no message ts");
  return res.ts;
}

/**
 * Edit an existing approval message after a decision (chat.update): replace the
 * blocks with a decided-state section and STRIP the actions block so it can't
 * be acted on twice. chat.update needs the original channel id (not just the
 * ts) — the dispatcher stores the resolved channel on the ApprovalRecord.
 */
export async function updateApprovalMessage(
  botToken: string,
  channelId: string,
  messageTs: string,
  status: "APPROVED" | "REJECTED",
  decidedByName: string,
  reason?: string | null,
): Promise<void> {
  const label = status === "APPROVED" ? "✅ *Approved*" : "🛑 *Rejected*";
  const reasonQuote =
    status === "REJECTED" && reason
      ? `\n${reason.split("\n").map((line) => `> ${line}`).join("\n")}`
      : "";
  await slackApiRequest<{ ok: boolean; error?: string }>(
    `${SLACK_API}/chat.update`,
    {
      method: "POST",
      headers: { ...botAuth(botToken), "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        channel: channelId,
        ts: messageTs,
        text: status === "APPROVED" ? "Approved" : "Rejected",
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: clamp(`${label} by ${decidedByName}${reasonQuote}`, 3000),
            },
          },
        ],
      }),
    },
  );
}

/**
 * Post the brand's rejection feedback to the SHARED feedback channel (no
 * buttons — purely informational), framed as a learning resource for the whole
 * campaign community. Returns the message ts. The dispatcher treats this as
 * best-effort: any throw is caught + logged there and never blocks the
 * decision. Mirror of lib/messaging/discord.sendFeedbackMessage.
 */
export async function sendFeedbackMessage(
  botToken: string,
  channelId: string,
  info: SharedFeedbackInfo,
): Promise<string> {
  const quoted = info.reason
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const title = sharedFeedbackTitle(info.isBrandSponsored);
  const blocks = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: clamp(`*${title}*\n${quoted}`, 3000),
      },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: clamp(`*Creator:*\n${info.creatorName}`, 1000) },
        { type: "mrkdwn", text: clamp(`*Campaign:*\n${info.campaignName}`, 1000) },
      ],
    },
    ...(info.caption
      ? [
          {
            type: "section",
            text: { type: "mrkdwn", text: clamp(`*Caption:*\n${info.caption}`, 3000) },
          },
        ]
      : []),
    ...(info.thumbnailUrl
      ? [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `<${info.thumbnailUrl}|View the submission's thumbnail>`,
            },
          },
        ]
      : []),
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "Shared with everyone on this campaign so the whole team can learn from it",
        },
      ],
    },
  ];
  const res = await slackApiRequest<{ ok: boolean; ts?: string; error?: string }>(
    `${SLACK_API}/chat.postMessage`,
    {
      method: "POST",
      headers: { ...botAuth(botToken), "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        channel: channelId,
        text: title,
        blocks,
      }),
    },
  );
  if (!res.ts) throw new SlackConfigError("chat.postMessage returned no message ts");
  return res.ts;
}

/**
 * Open the reject-reason modal (views.open) in response to a Reject button
 * click. Must run within ~3 s of the interaction — Slack expires the
 * trigger_id after 3 seconds. The view round-trips `{ postId, channelId }`
 * through `private_metadata` (the channel-binding key — view_submission
 * payloads carry no channel), and the (optional) reason comes back under
 * `view.state.values[REJECT_REASON_BLOCK][reason].value`.
 *
 * Throws (SlackConfigError / MessagingApiError) on any failure — the caller
 * falls back to an immediate reasonless rejection so a Reject click never
 * silently does nothing.
 */
export async function openRejectReasonModal(
  botToken: string,
  triggerId: string,
  metadata: SlackRejectModalMeta,
): Promise<void> {
  if (typeof triggerId !== "string" || triggerId.trim().length === 0) {
    throw new SlackConfigError("views.open requires a trigger_id");
  }
  await slackApiRequest<{ ok: boolean; error?: string }>(
    `${SLACK_API}/views.open`,
    {
      method: "POST",
      headers: { ...botAuth(botToken), "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        trigger_id: triggerId,
        view: {
          type: "modal",
          callback_id: SLACK_REJECT_MODAL_CALLBACK_ID,
          private_metadata: buildSlackRejectModalMetadata(metadata),
          // Slack limits: title/submit/close ≤ 24 chars.
          title: { type: "plain_text", text: "Reject post" },
          submit: { type: "plain_text", text: "Reject" },
          close: { type: "plain_text", text: "Cancel" },
          blocks: [
            {
              type: "input",
              block_id: SLACK_REJECT_REASON_BLOCK_ID,
              optional: true,
              label: {
                type: "plain_text",
                text: "Why is this being rejected? (sent to the creator)",
              },
              element: {
                type: "plain_text_input",
                action_id: SLACK_REJECT_REASON_ACTION_ID,
                multiline: true,
                max_length: MAX_REJECT_REASON_LENGTH,
                placeholder: {
                  type: "plain_text",
                  text: "e.g. Please re-shoot in landscape and add the brand hashtag.",
                },
              },
            },
          ],
        },
      }),
    },
  );
}

/** Channel descriptor returned by fetchChannels. */
export interface SlackChannel {
  readonly id: string;
  readonly name: string;
}

interface RawConversationsList {
  ok: boolean;
  error?: string;
  channels?: Array<{ id: string; name: string; is_archived?: boolean }>;
  response_metadata?: { next_cursor?: string };
}

/**
 * List the bot-visible channels (public + private), following the cursor
 * pagination. Skips archived channels. Caps at 10 pages (10k channels) as a
 * safety bound for very large workspaces.
 */
export async function fetchChannels(botToken: string): Promise<SlackChannel[]> {
  const auth = botAuth(botToken);
  const out: SlackChannel[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: "1000",
    });
    if (cursor) params.set("cursor", cursor);
    const res = await slackApiRequest<RawConversationsList>(
      `${SLACK_API}/conversations.list?${params.toString()}`,
      { method: "GET", headers: auth },
    );
    for (const c of res.channels ?? []) {
      if (!c.is_archived) out.push({ id: c.id, name: c.name });
    }
    cursor = res.response_metadata?.next_cursor || undefined;
    if (!cursor) break;
  }
  return out;
}

/**
 * Verify a Slack request signature.
 *   base string = `v0:{ts}:{rawBody}`
 *   HMAC-SHA256 with the signing secret → hex, prefixed `v0=`
 *   constant-time compare against the X-Slack-Signature header.
 * Rejects a timestamp older than 300s (replay). Returns false on ANY failure
 * (bad secret, length mismatch, stale ts) so the route can 401/403 — never
 * throws on attacker-controlled input.
 */
export async function verifySlackSignature(
  rawBody: string,
  signature: string,
  timestamp: string,
  signingSecret: string,
): Promise<boolean> {
  try {
    if (!rawBody || !signature || !timestamp || !signingSecret) return false;

    // Replay window: reject a timestamp more than 5 min from now.
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;
    const ageSec = Math.abs(Date.now() / 1000 - ts);
    if (ageSec > SLACK_REPLAY_WINDOW_SEC) return false;

    const base = `v0:${timestamp}:${rawBody}`;
    const expected =
      "v0=" + createHmac("sha256", signingSecret).update(base).digest("hex");

    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(signature, "utf8");
    // timingSafeEqual throws on length mismatch — guard first.
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Exchange an OAuth v2 code for a bot token (oauth.v2.access). Returns the bot
 * token + team identity. Throws SlackConfigError when client creds are missing
 * or the exchange fails.
 */
export interface SlackOAuthResult {
  botToken: string;
  teamId: string;
  teamName: string | null;
  botUserId: string | null;
  scope: string | null;
}

export async function exchangeSlackOAuthCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<SlackOAuthResult> {
  const { code, clientId, clientSecret, redirectUri } = params;
  if (!clientId || !clientSecret) {
    throw new SlackConfigError(
      "SLACK_CLIENT_ID / SLACK_CLIENT_SECRET are not configured.",
    );
  }
  const form = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
  });
  const res = await slackApiRequest<{
    ok: boolean;
    error?: string;
    access_token?: string; // bot token (xoxb-)
    scope?: string;
    bot_user_id?: string;
    team?: { id: string; name: string };
  }>(`${SLACK_API}/oauth.v2.access`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!res.access_token) {
    throw new SlackConfigError("oauth.v2.access returned no bot access_token");
  }
  return {
    botToken: res.access_token,
    teamId: res.team?.id ?? "",
    teamName: res.team?.name ?? null,
    botUserId: res.bot_user_id ?? null,
    scope: res.scope ?? null,
  };
}
