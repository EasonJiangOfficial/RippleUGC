/**
 * Discord messaging provider — Auto Feedback (WS-2).
 *
 * Fills the foundation stubs (see #254) with real raw-REST implementations
 * against the Discord HTTP API (v10). The dispatcher in
 * `lib/messaging/index.ts` owns channel resolution + the atomic approve/reject
 * claim; THIS file only knows how to talk to Discord:
 *   - sendApprovalMessage / sendInfoMessage → POST /channels/{id}/messages
 *   - updateApprovalMessage                 → PATCH the message after a decision
 *   - fetchChannels                         → GET /guilds/{id}/channels (text)
 *   - verifyInteraction                     → Ed25519 webhook signature verify
 *
 * Contract honoured:
 *   - Button custom_ids: `approve:{postId}` / `reject:{postId}`.
 *   - Video links use the SIGNED URL the dispatcher pre-resolves (D7) — this
 *     module never touches storage; it just renders the URL it is handed.
 *   - verifyInteraction returns false on any tamper so the webhook route 401s.
 *
 * Credentials: the bot token is passed in (already decrypted by the
 * dispatcher). verifyInteraction takes the public key as an argument; the
 * webhook route reads DISCORD_PUBLIC_KEY at call time and fails gracefully when
 * it is missing (clear thrown error, never a crash).
 */
import { webcrypto } from "crypto";
import { httpRequest, MessagingApiError } from "./http";
import { buildDiscordRejectModalId, MAX_REJECT_REASON_LENGTH } from "./decision";
import { approveSpendsCreditsCopy } from "@/lib/plan/premium-rail";
import { discordApiBase } from "@/lib/discord/api-base";

/**
 * Discord HTTP API base (v10). Derived in ONE place (`lib/discord/api-base.ts`)
 * shared with `lib/discord/rest.ts` — this constant used to be a second literal,
 * which meant a test seam that redirected the REST module still let this one
 * post into the real guild. Unset `DISCORD_API_BASE` resolves to
 * `https://discord.com/api/v10`, unchanged.
 */
const DISCORD_API = discordApiBase();

/** Discord interaction type: PING (endpoint verification). */
export const DISCORD_INTERACTION_PING = 1;
/** Discord interaction type: APPLICATION_COMMAND (a slash command was run). */
export const DISCORD_INTERACTION_APPLICATION_COMMAND = 2;
/** Discord interaction type: MESSAGE_COMPONENT (button / select click). */
export const DISCORD_INTERACTION_MESSAGE_COMPONENT = 3;
/**
 * Discord interaction type: APPLICATION_COMMAND_AUTOCOMPLETE — fired on EVERY
 * keystroke in an option declared `autocomplete: true`, and answered with
 * {@link DISCORD_RESPONSE_AUTOCOMPLETE_RESULT}. It CANNOT be deferred (there is
 * no deferred autocomplete response type), so the handler must stay cheap.
 */
export const DISCORD_INTERACTION_AUTOCOMPLETE = 4;
/** Discord interaction type: MODAL_SUBMIT (a modal's Submit was clicked). */
export const DISCORD_INTERACTION_MODAL_SUBMIT = 5;
/** Discord interaction response type: PONG (answer a PING). */
export const DISCORD_RESPONSE_PONG = 1;
/**
 * Discord interaction response type: CHANNEL_MESSAGE_WITH_SOURCE — reply with a
 * new message. Paired with {@link DISCORD_FLAG_EPHEMERAL} for a private reply.
 */
export const DISCORD_RESPONSE_MESSAGE = 4;
/**
 * Discord interaction response type: DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE —
 * "<bot> is thinking..." shown immediately; the real content follows via a
 * PATCH to `/webhooks/{app}/{token}/messages/@original` within 15 minutes.
 * Used by exactly one command (`/trending`,
 * tmp/PLAN-discord-trending-drops.md §8.3) whose work cannot reliably fit
 * inside Discord's 3-second window — see
 * lib/discord/commands/interaction.ts's `deferredEphemeralReply`.
 */
export const DISCORD_RESPONSE_DEFERRED_CHANNEL_MESSAGE = 5;
/** Discord interaction response type: UPDATE_MESSAGE (edit the source message). */
export const DISCORD_RESPONSE_UPDATE_MESSAGE = 7;
/** Discord interaction response type: APPLICATION_COMMAND_AUTOCOMPLETE_RESULT. */
export const DISCORD_RESPONSE_AUTOCOMPLETE_RESULT = 8;
/** Discord interaction response type: MODAL (open a modal dialog). */
export const DISCORD_RESPONSE_MODAL = 9;
/** Discord message flag: EPHEMERAL — only the invoking user sees the reply. */
export const DISCORD_FLAG_EPHEMERAL = 64;
/** Discord message component type: ACTION_ROW. */
const COMPONENT_ACTION_ROW = 1;
/** Discord message component type: BUTTON. */
const COMPONENT_BUTTON = 2;
/** Discord component type: TEXT_INPUT (modal-only). */
const COMPONENT_TEXT_INPUT = 4;
/** Discord component type: LABEL (modal-only wrapper for inputs — the
 *  documented replacement for Action-Row-wrapped text inputs). */
const COMPONENT_LABEL = 18;
/** Text input styles. */
const TEXT_INPUT_STYLE_PARAGRAPH = 2;
/** Button styles. */
const BUTTON_STYLE_SUCCESS = 3; // green
const BUTTON_STYLE_DANGER = 4; // red
/** custom_id of the reason text input inside the reject modal. */
export const DISCORD_REJECT_REASON_INPUT_ID = "reason";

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
  /**
   * ⛳ WHAT THE APPROVE BUTTON WILL SPEND (2026-08-16). Credits, already scaled
   * by the post's platform count — `null`/absent on a free post, which is ~all
   * of them, and renders NOTHING rather than "0 credits".
   *
   * Approving a boosted post charges the CREATOR at the click
   * (`handleApprovalDecision`), and this channel's audience is the widest one
   * in the product: anybody in the brand's mapped channel can press it. The
   * four in-app approval surfaces have shown this since the charge moved to
   * approval; the bots were the hole.
   */
  readonly approveCredits?: number | null;
}

/**
 * Thrown when a required Discord credential is missing. The dispatcher catches
 * it (so a held post still sits at PENDING_APPROVAL and is decidable on-site);
 * the webhook/OAuth routes turn it into a clear 4xx/5xx instead of crashing.
 */
export class DiscordConfigError extends Error {
  constructor(message: string) {
    super(`[messaging/discord] ${message}`);
    this.name = "DiscordConfigError";
  }
}

/** Truncate to Discord's field limits without throwing on odd input. */
function clamp(value: string, max: number): string {
  if (typeof value !== "string") return "";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Build the @-mention prefix (users + roles) for a message, if any. */
function mentionPrefix(config: DiscordSendConfig): {
  content: string;
  allowedUsers: string[];
  allowedRoles: string[];
} {
  const users = [...config.mentionUserIds];
  const roles = [...config.mentionRoleIds];
  const parts = [
    ...users.map((id) => `<@${id}>`),
    ...roles.map((id) => `<@&${id}>`),
  ];
  return {
    content: parts.join(" "),
    allowedUsers: users,
    allowedRoles: roles,
  };
}

/** The approve/reject action row for a pending post. */
function approvalComponents(postId: string) {
  return [
    {
      type: COMPONENT_ACTION_ROW,
      components: [
        {
          type: COMPONENT_BUTTON,
          style: BUTTON_STYLE_SUCCESS,
          label: "Approve",
          custom_id: `approve:${postId}`,
        },
        {
          type: COMPONENT_BUTTON,
          style: BUTTON_STYLE_DANGER,
          label: "Reject",
          custom_id: `reject:${postId}`,
        },
      ],
    },
  ];
}

/** The embed body shared by approval + info messages. */
function approvalEmbed(post: ApprovalPostInfo) {
  return {
    title: clamp(`Approval needed: ${post.campaignName}`, 256),
    description: clamp(post.description || "(no caption)", 4096),
    color: 0x5865f2, // Discord blurple
    fields: [
      { name: "Submitted by", value: clamp(post.submittedBy, 1024), inline: true },
      {
        name: "Scheduled",
        value: `<t:${Math.floor(post.scheduledAt.getTime() / 1000)}:F>`,
        inline: true,
      },
      { name: "Video", value: `[Download / preview](${post.videoUrl})`, inline: false },
      // LAST field, so it sits directly above the Approve/Reject row — the cost
      // is read on the way to the button, not found afterwards. Same sentence
      // the brand queue and the VA queue show; "reviewer" because a mapped
      // channel is brand staff, not the creator and not an anonymous link.
      ...(post.approveCredits != null
        ? [
            {
              name: "Cost to approve",
              value: clamp(
                approveSpendsCreditsCopy({
                  audience: "reviewer",
                  credits: post.approveCredits,
                }),
                1024,
              ),
              inline: false,
            },
          ]
        : []),
    ],
  };
}

/** Auth header for a bot request. Throws DiscordConfigError on an empty token. */
function botAuth(botToken: string): Record<string, string> {
  if (typeof botToken !== "string" || botToken.trim().length === 0) {
    throw new DiscordConfigError(
      "bot token is empty. Connect the brand's Discord workspace first.",
    );
  }
  return { Authorization: `Bot ${botToken}` };
}

/**
 * Send an approval message (embed + Approve/Reject buttons). Returns the
 * Discord message id so an ApprovalRecord can be stamped for later edit.
 */
export async function sendApprovalMessage(
  config: DiscordSendConfig,
  post: ApprovalPostInfo,
): Promise<string> {
  const mention = mentionPrefix(config);
  const res = await httpRequest<{ id: string }>(
    `${DISCORD_API}/channels/${config.channelId}/messages`,
    {
      method: "POST",
      headers: { ...botAuth(config.botAccessToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        content: mention.content || undefined,
        embeds: [approvalEmbed(post)],
        components: approvalComponents(post.id),
        allowed_mentions: {
          parse: [],
          users: mention.allowedUsers,
          roles: mention.allowedRoles,
        },
      }),
    },
  );
  if (!res?.id) {
    throw new MessagingApiError("Discord create-message returned no message id");
  }
  return res.id;
}

/** Send an informational message (no buttons). Returns the message id. */
export async function sendInfoMessage(
  config: DiscordSendConfig,
  post: ApprovalPostInfo,
): Promise<string> {
  const res = await httpRequest<{ id: string }>(
    `${DISCORD_API}/channels/${config.channelId}/messages`,
    {
      method: "POST",
      headers: { ...botAuth(config.botAccessToken), "Content-Type": "application/json" },
      body: JSON.stringify({ embeds: [approvalEmbed(post)] }),
    },
  );
  if (!res?.id) {
    throw new MessagingApiError("Discord create-message returned no message id");
  }
  return res.id;
}

// ─── Daily digest (informational embed, reused by the digest worker) ─────────

/** One field in a pre-built embed. */
export interface DiscordEmbedField {
  readonly name: string;
  readonly value: string;
  readonly inline?: boolean;
}

/** A pre-built Discord embed (title/description/color/fields/footer). The digest
 *  worker composes this itself so `sendDigestMessage` stays a dumb transport. */
export interface DiscordEmbed {
  readonly title?: string;
  /** Makes the title a clickable hyperlink (Discord embed `url`). */
  readonly url?: string;
  readonly description?: string;
  readonly color?: number;
  readonly fields?: readonly DiscordEmbedField[];
  readonly footer?: { readonly text: string };
  /** Large embed image (a still) — a publicly-fetchable https URL Discord loads. */
  readonly image?: { readonly url: string };
}

/**
 * An optional media file uploaded alongside a digest embed via multipart.
 * Discord bot uploads are capped (~8 MB unboosted); the CALLER must size-guard
 * `bytes` before passing — this transport blindly uploads what it's handed.
 */
export interface DiscordFileAttachment {
  /** Attachment filename (extension drives Discord's inline playback, e.g. .mp4). */
  readonly filename: string;
  readonly bytes: Uint8Array;
  /** MIME type (e.g. "video/mp4"); defaults to application/octet-stream. */
  readonly contentType?: string;
}

/**
 * Send a pre-built informational embed to a channel (no buttons). Used by the
 * daily-digest worker + the alert "Ping Discord" path, which compose the embed
 * themselves. Only needs a decrypted bot token + a resolved channel id — no
 * guild/mentions. Returns the message id.
 *
 * When `file` is supplied the message is sent as MULTIPART (`payload_json` +
 * `files[0]`) so an attached video plays INLINE; otherwise it stays the plain
 * JSON embed path (unchanged). A thumbnail-only card uses `embed.image.url` on
 * the JSON path — no file needed.
 */
export async function sendDigestMessage(
  config: Pick<DiscordSendConfig, "botAccessToken" | "channelId">,
  embed: DiscordEmbed,
  file?: DiscordFileAttachment,
): Promise<string> {
  const auth = botAuth(config.botAccessToken);
  const init: RequestInit = file
    ? {
        method: "POST",
        // NO Content-Type: fetch derives the multipart boundary from FormData.
        headers: auth,
        body: buildDiscordMultipartBody({ embeds: [embed] }, file),
      }
    : {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ embeds: [embed] }),
      };
  const res = await httpRequest<{ id: string }>(
    `${DISCORD_API}/channels/${config.channelId}/messages`,
    init,
  );
  if (!res?.id) {
    throw new MessagingApiError("Discord create-message returned no message id");
  }
  return res.id;
}

/**
 * Build a Discord `multipart/form-data` body: a `payload_json` part carrying the
 * message JSON + one file part (`files[0]`). fetch sets the Content-Type +
 * boundary from the FormData, so callers must NOT set Content-Type themselves.
 */
export function buildDiscordMultipartBody(
  payload: unknown,
  file: DiscordFileAttachment,
): FormData {
  const form = new FormData();
  form.append("payload_json", JSON.stringify(payload));
  // Cast the Uint8Array to BlobPart: TS's newer typed-array generic
  // (Uint8Array<ArrayBufferLike>) isn't structurally a BlobPart even though the
  // runtime accepts it. A copy-free view keeps the bytes intact.
  const blob = new Blob([file.bytes as unknown as BlobPart], {
    type: file.contentType || "application/octet-stream",
  });
  form.append("files[0]", blob, file.filename);
  return form;
}

/** The decided-state footer/badge appended after a decision. */
function decidedEmbedExtra(
  status: "APPROVED" | "REJECTED",
  decidedByName: string,
) {
  const label = status === "APPROVED" ? "✅ Approved" : "🛑 Rejected";
  return {
    color: status === "APPROVED" ? 0x57f287 : 0xed4245,
    footer: { text: clamp(`${label} by ${decidedByName}`, 2048) },
  };
}

/** Render a reason as a Discord block-quote (every line `> `-prefixed). */
export function quoteReason(reason: string): string {
  return reason
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/**
 * Edit an existing approval message after a decision: append the decision and
 * CLEAR the buttons (components: []) so it can't be acted on twice. A reject
 * reason (when given) is quoted in the embed body so the channel sees the
 * brand's feedback. Best-effort from the dispatcher's perspective — it
 * try/catches around this.
 */
export async function updateApprovalMessage(
  botToken: string,
  channelId: string,
  messageId: string,
  status: "APPROVED" | "REJECTED",
  decidedByName: string,
  reason?: string | null,
): Promise<void> {
  const extra = decidedEmbedExtra(status, decidedByName);
  await httpRequest(
    `${DISCORD_API}/channels/${channelId}/messages/${messageId}`,
    {
      method: "PATCH",
      headers: { ...botAuth(botToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        components: [], // strip the buttons — decision is final
        embeds: [
          {
            title: status === "APPROVED" ? "Approved" : "Rejected",
            ...(status === "REJECTED" && reason
              ? { description: clamp(quoteReason(reason), 4096) }
              : {}),
            color: extra.color,
            footer: extra.footer,
          },
        ],
      }),
    },
  );
}

// ─── Shared community feedback (campaign-wide learning channel) ──────────────

/**
 * The payload a shared-feedback send renders. Provider-agnostic — the Slack
 * provider imports this same shape (mirroring ApprovalPostInfo).
 */
export interface SharedFeedbackInfo {
  /** The creator's display name (never their email). */
  readonly creatorName: string;
  /** The rejected post's caption (may be empty). */
  readonly caption: string;
  /** The (already normalized) reject reason. */
  readonly reason: string;
  readonly campaignName: string;
  /** Public thumbnail URL of the submitted video, when one exists. */
  readonly thumbnailUrl: string | null;
  /**
   * True only for a genuine brand-sponsored campaign (isBrandSponsoredCampaign).
   * Drives the message title: a brand-sponsored post's feedback came from "a
   * brand"; an Ultra creator's own / community post was reviewed by the Ripple
   * team (the VA), so it reads "Ripple team feedback".
   */
  readonly isBrandSponsored: boolean;
}

/** Shared-feedback message title, keyed on whether the campaign is brand-sponsored. */
export function sharedFeedbackTitle(isBrandSponsored: boolean): string {
  return isBrandSponsored
    ? "Brand feedback on a recent submission"
    : "Ripple team feedback on a recent submission";
}

/**
 * Post the brand's rejection feedback to the SHARED feedback channel (no
 * buttons — purely informational), framed as a learning resource for the whole
 * campaign community. Returns the Discord message id. The dispatcher treats
 * this as best-effort: any throw is caught + logged there and never blocks the
 * decision.
 */
export async function sendFeedbackMessage(
  botToken: string,
  channelId: string,
  info: SharedFeedbackInfo,
): Promise<string> {
  const embed = {
    title: sharedFeedbackTitle(info.isBrandSponsored),
    description: clamp(quoteReason(info.reason), 4096),
    color: 0xf59e0b, // amber: a learning resource, not an alert
    fields: [
      { name: "Creator", value: clamp(info.creatorName, 1024), inline: true },
      { name: "UGC Deal", value: clamp(info.campaignName, 1024), inline: true },
      ...(info.caption
        ? [{ name: "Caption", value: clamp(info.caption, 1024), inline: false }]
        : []),
    ],
    ...(info.thumbnailUrl ? { thumbnail: { url: info.thumbnailUrl } } : {}),
    footer: {
      text: "Shared with everyone on this UGC deal so the whole team can learn from it",
    },
  };
  const res = await httpRequest<{ id: string }>(
    `${DISCORD_API}/channels/${channelId}/messages`,
    {
      method: "POST",
      headers: { ...botAuth(botToken), "Content-Type": "application/json" },
      body: JSON.stringify({ embeds: [embed] }),
    },
  );
  if (!res?.id) {
    throw new MessagingApiError("Discord create-message returned no message id");
  }
  return res.id;
}

/**
 * Build the type-9 MODAL response `data` for the reject-reason dialog.
 * Shown when the brand clicks Reject; the (optional) paragraph input's value
 * comes back on the MODAL_SUBMIT (type 5) interaction. Field limits follow
 * the current Discord docs: title ≤45, Label label ≤45, description ≤100,
 * placeholder ≤100; the input is optional (required: false) with max_length
 * matching MAX_REJECT_REASON_LENGTH so an empty submit rejects reasonless.
 */
export function buildRejectReasonModal(postId: string) {
  return {
    custom_id: buildDiscordRejectModalId(postId),
    title: "Reject post",
    components: [
      {
        type: COMPONENT_LABEL,
        label: "Why is this being rejected?",
        description: "Sent to the creator. Leave empty for no reason.",
        component: {
          type: COMPONENT_TEXT_INPUT,
          custom_id: DISCORD_REJECT_REASON_INPUT_ID,
          style: TEXT_INPUT_STYLE_PARAGRAPH,
          required: false,
          max_length: MAX_REJECT_REASON_LENGTH,
          placeholder: "e.g. Please re-shoot in landscape and add the brand hashtag.",
        },
      },
    ],
  };
}

/** Channel descriptor returned by fetchChannels (text channels only). */
export interface DiscordChannel {
  readonly id: string;
  readonly name: string;
}

/** Discord channel type 0 = GUILD_TEXT, 5 = GUILD_ANNOUNCEMENT (postable). */
const POSTABLE_CHANNEL_TYPES = new Set([0, 5]);

interface RawDiscordChannel {
  id: string;
  name: string | null;
  type: number;
}

/**
 * List the bot-visible text channels in a guild (for the per-creator mapping
 * UI). Filters to postable text/announcement channels.
 */
export async function fetchChannels(
  botToken: string,
  guildId: string,
): Promise<DiscordChannel[]> {
  if (typeof guildId !== "string" || guildId.trim().length === 0) {
    throw new DiscordConfigError("guildId is required to list channels.");
  }
  const raw = await httpRequest<RawDiscordChannel[]>(
    `${DISCORD_API}/guilds/${guildId}/channels`,
    { method: "GET", headers: botAuth(botToken) },
  );
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => POSTABLE_CHANNEL_TYPES.has(c.type))
    .map((c) => ({ id: c.id, name: c.name ?? c.id }));
}

/**
 * Verify a Discord interaction signature (Ed25519 over `timestamp + rawBody`)
 * using Node's native WebCrypto — no third-party dep (the same scheme Discord's
 * own discord-interactions library uses).
 *
 * The public key is a 64-char hex string (32 raw bytes) imported as a raw
 * Ed25519 key. Returns false on ANY problem (bad hex, wrong length, tampered
 * body, bad signature) so the webhook route can respond 401 — never throws on
 * attacker-controlled input.
 */
export async function verifyInteraction(
  rawBody: string,
  signature: string,
  timestamp: string,
  publicKey: string,
): Promise<boolean> {
  try {
    if (!rawBody || !signature || !timestamp || !publicKey) return false;

    const keyBytes = hexToBytes(publicKey);
    const sigBytes = hexToBytes(signature);
    // Ed25519: 32-byte public key, 64-byte signature. Reject anything else.
    if (keyBytes.length !== 32 || sigBytes.length !== 64) return false;

    const message = new TextEncoder().encode(timestamp + rawBody);

    const key = await webcrypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await webcrypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, message);
  } catch {
    // Malformed hex / unsupported key / any crypto error ⇒ reject, never crash.
    return false;
  }
}

/** Strict hex → Uint8Array. Throws on odd length / non-hex (caught by callers). */
function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0) {
    throw new Error("invalid hex");
  }
  if (!/^[0-9a-fA-F]+$/.test(hex)) throw new Error("invalid hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
