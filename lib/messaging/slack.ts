/**
 * Slack messaging provider — FOUNDATION STUB.
 *
 * Mirror of lib/messaging/discord.ts for Slack. The Auto Feedback foundation
 * ships these as STUBS so the held-before-publish flow is fully wired and
 * testable without the Slack bot; the Slack SENDING workstream (WS-3 in
 * docs/plans/auto-feedback-*) fills in the real raw Web-API implementations:
 *   - sendApprovalMessage / sendInfoMessage → chat.postMessage (Block Kit)
 *   - updateApprovalMessage                 → chat.update (strip actions block)
 *   - fetchChannels                         → conversations.list (paginated)
 *   - verifySlackSignature                  → HMAC-SHA256 over `v0:ts:body`
 *
 * Contract notes WS-3 must honour (kept here so the interface stays stable):
 *   - Button action_ids: `approve_post:{postId}` / `reject_post:{postId}`.
 *   - Video links use a SIGNED URL (lib/storage.createSignedDownloadUrl).
 *   - The webhook route runs on the Node runtime, returns HTTP 403 on a stale
 *     timestamp (>300s replay window) and HTTP 401 on a bad HMAC
 *     (constant-time compare).
 */

import type { ApprovalPostInfo } from "./discord";

export type { ApprovalPostInfo };

/** Resolved (decrypted) Slack config the dispatcher passes to a send. */
export interface SlackSendConfig {
  /** Decrypted bot token (the dispatcher decrypts before calling). */
  readonly slackBotToken: string;
  /** RESOLVED destination channel id (per-creator — R1 — or fallback). */
  readonly slackChannelId: string;
  readonly mentionUserIds: readonly string[];
}

/** Sentinel error — see lib/messaging/discord.ts MessagingNotImplementedError. */
export class MessagingNotImplementedError extends Error {
  constructor(fn: string) {
    super(
      `[messaging/slack] ${fn} is a foundation stub — the Slack sending ` +
        `workstream (WS-3) has not been implemented yet.`,
    );
    this.name = "MessagingNotImplementedError";
  }
}

/**
 * Send an approval message (Block Kit + Approve/Reject buttons). Returns the
 * message `ts` so an ApprovalRecord can be stamped for later edit.
 * STUB — implemented by WS-3.
 */
export async function sendApprovalMessage(
  _config: SlackSendConfig,
  _post: ApprovalPostInfo,
): Promise<string> {
  throw new MessagingNotImplementedError("sendApprovalMessage");
}

/** Send an informational message (no buttons). STUB — implemented by WS-3. */
export async function sendInfoMessage(
  _config: SlackSendConfig,
  _post: ApprovalPostInfo,
): Promise<string> {
  throw new MessagingNotImplementedError("sendInfoMessage");
}

/**
 * Edit an existing approval message after a decision (chat.update, strip the
 * actions block, append the decision). Best-effort. STUB — WS-3.
 */
export async function updateApprovalMessage(
  _botToken: string,
  _channelId: string,
  _messageTs: string,
  _status: "APPROVED" | "REJECTED",
  _decidedByName: string,
): Promise<void> {
  throw new MessagingNotImplementedError("updateApprovalMessage");
}

/** Channel descriptor returned by fetchChannels. */
export interface SlackChannel {
  readonly id: string;
  readonly name: string;
}

/** List the bot-visible channels (public + private). STUB — WS-3. */
export async function fetchChannels(
  _botToken: string,
): Promise<SlackChannel[]> {
  throw new MessagingNotImplementedError("fetchChannels");
}

/**
 * Verify a Slack request signature: base string `v0:{ts}:{rawBody}`,
 * HMAC-SHA256 with the signing secret, constant-time compare; reject a
 * timestamp older than 300s (replay). MUST return false on any failure so the
 * webhook route can 401/403. STUB — WS-3.
 */
export async function verifySlackSignature(
  _rawBody: string,
  _signature: string,
  _timestamp: string,
  _signingSecret: string,
): Promise<boolean> {
  throw new MessagingNotImplementedError("verifySlackSignature");
}
