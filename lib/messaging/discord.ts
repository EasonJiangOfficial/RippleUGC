/**
 * Discord messaging provider — FOUNDATION STUB.
 *
 * This file defines the Discord side of the provider-agnostic messaging
 * contract that `lib/messaging/index.ts` dispatches to. The Auto Feedback
 * *foundation* (schema + routing + worker + approve/reject + notify
 * abstraction) ships these as STUBS so the held-before-publish flow and the
 * on-site approval path are fully wired and testable WITHOUT the Discord bot.
 *
 * The Discord SENDING workstream (WS-2 in docs/plans/auto-feedback-*) fills in
 * the real raw-REST implementations:
 *   - sendApprovalMessage / sendInfoMessage → POST /channels/{id}/messages
 *   - updateApprovalMessage                 → PATCH the message after a decision
 *   - fetchGuilds / fetchChannels           → bot install + channel pick
 *   - verifyInteraction                     → Ed25519 webhook signature verify
 *
 * Contract notes the SENDING workstream must honour (kept here so the
 * interface is stable for consumers/tests):
 *   - Button custom_ids: `approve:{postId}` / `reject:{postId}`.
 *   - Video links use a SIGNED URL (lib/storage.createSignedDownloadUrl), never
 *     a public URL — Supabase Storage is private (project CLAUDE.md, plan D7).
 *   - The webhook route runs on the Node runtime and returns HTTP 401 on a bad
 *     signature (Discord drops the endpoint otherwise).
 */

/** Resolved (decrypted) Discord config the dispatcher passes to a send. */
export interface DiscordSendConfig {
  /** Decrypted bot token (the dispatcher decrypts before calling). */
  readonly botAccessToken: string;
  /** RESOLVED destination channel id (per-creator — R1 — or fallback). */
  readonly channelId: string;
  readonly guildId: string;
  readonly mentionUserIds: readonly string[];
  readonly mentionRoleIds: readonly string[];
}

/** The post payload a send renders into an embed. */
export interface ApprovalPostInfo {
  readonly id: string;
  readonly description: string;
  readonly scheduledAt: Date;
  /** Pre-resolved signed video URL (or an in-app post link fallback). */
  readonly videoUrl: string;
  readonly campaignName: string;
  readonly submittedBy: string;
}

/**
 * Sentinel error thrown by every stub. The dispatcher catches it and records
 * the platform under `failed[]` (it does NOT crash the create/approve flow) —
 * so a held post still sits at PENDING_APPROVAL and is decidable on-site even
 * before the Discord workstream lands.
 */
export class MessagingNotImplementedError extends Error {
  constructor(fn: string) {
    super(
      `[messaging/discord] ${fn} is a foundation stub — the Discord sending ` +
        `workstream (WS-2) has not been implemented yet.`,
    );
    this.name = "MessagingNotImplementedError";
  }
}

/**
 * Send an approval message (embed + Approve/Reject buttons). Returns the
 * Discord message id so an ApprovalRecord can be stamped for later edit.
 * STUB — implemented by WS-2.
 */
export async function sendApprovalMessage(
  _config: DiscordSendConfig,
  _post: ApprovalPostInfo,
): Promise<string> {
  throw new MessagingNotImplementedError("sendApprovalMessage");
}

/** Send an informational message (no buttons). STUB — implemented by WS-2. */
export async function sendInfoMessage(
  _config: DiscordSendConfig,
  _post: ApprovalPostInfo,
): Promise<string> {
  throw new MessagingNotImplementedError("sendInfoMessage");
}

/**
 * Edit an existing approval message after a decision (append the decision,
 * clear the buttons). Best-effort — the dispatcher swallows failures so a
 * disconnected/rotated token never blocks the decision. STUB — WS-2.
 */
export async function updateApprovalMessage(
  _botToken: string,
  _channelId: string,
  _messageId: string,
  _status: "APPROVED" | "REJECTED",
  _decidedByName: string,
): Promise<void> {
  throw new MessagingNotImplementedError("updateApprovalMessage");
}

/** Channel descriptor returned by fetchChannels (text channels only). */
export interface DiscordChannel {
  readonly id: string;
  readonly name: string;
}

/** List the bot-visible text channels in a guild. STUB — WS-2. */
export async function fetchChannels(
  _botToken: string,
  _guildId: string,
): Promise<DiscordChannel[]> {
  throw new MessagingNotImplementedError("fetchChannels");
}

/**
 * Verify a Discord interaction signature (Ed25519 over `timestamp + rawBody`).
 * MUST return false on any tamper so the webhook route can 401. STUB — WS-2.
 */
export async function verifyInteraction(
  _rawBody: string,
  _signature: string,
  _timestamp: string,
  _publicKey: string,
): Promise<boolean> {
  throw new MessagingNotImplementedError("verifyInteraction");
}
