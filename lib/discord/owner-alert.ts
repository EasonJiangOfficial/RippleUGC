/**
 * lib/discord/owner-alert.ts — PING THE OWNER IN DISCORD WHEN AN EDITOR ASKS
 * TO BE PAID.
 *
 * Owner, 2026-08-14, verbatim: *"when the editor hits the request button it
 * should ping me in the discord, their paypal email, and how much I owe them"*.
 *
 * ═══ ⚠️ THIS FUNCTION PUTS PII INTO A CHAT ROOM ════════════════════════════
 * The message carries an editor's REAL PayPal address. Every rule below exists
 * because of that one sentence, and none of them is a nicety:
 *
 *  1. THE DESTINATION HAS NO DEFAULT AND NO FALLBACK. Not the community
 *     channel, not the member category, not "the first channel we can post
 *     in". `DISCORD_OWNER_ALERT_CHANNEL_ID` unset = the ping is SKIPPED and the
 *     omission is REPORTED. The owner still gets the email either way
 *     (lib/editor/withdrawal-notify.ts), so the failure mode of being strict
 *     here is "the owner reads it in his inbox instead", and the failure mode
 *     of being lenient is several hundred editors reading each other's payout
 *     addresses. That is not a close call.
 *
 *  2. THE CHANNEL IS CHECKED AGAINST THE ONES *WE* CREATE FOR MEMBERS. Nothing
 *     offline can read a Discord channel's permission overwrites, so "is this
 *     channel really private?" is not answerable here and this module does not
 *     pretend it is. What IS answerable — and what a fat-fingered id would most
 *     plausibly hit — is whether the operator pointed it at a category or a
 *     channel this product itself provisions for members
 *     (lib/discord/provisioning.ts). Those are refused by id. Everything else
 *     is the operator's stated decision, documented in `.env.example`.
 *
 *  3. `allowed_mentions` IS AN ALLOWLIST. `postChannelMessage` sends
 *     `parse: []` always, so an editor who names themselves `@everyone` cannot
 *     make our own bot mass-ping the server off the back of a withdrawal.
 *
 *  4. NOTHING SENSITIVE IS EVER LOGGED. A failure logs the request id and the
 *     Discord failure KIND. Never the address, never the message body.
 *
 * ═══ EXACTLY ONCE PER REQUEST ══════════════════════════════════════════════
 * Two independent mechanisms, because one of them is Discord's and can change:
 *   - STRUCTURAL: the only caller runs on the ONE successful
 *     `editorWithdrawalRequest.create`, and that create is protected by the
 *     partial unique index `..._one_open_per_editor_idx`. A retry, a
 *     double-click or a second replica gets ALREADY_OPEN and never reaches
 *     here.
 *   - AT DISCORD: the request id is sent as the message `nonce` with
 *     `enforce_nonce`, so even a re-send with the same id is rejected by
 *     Discord rather than duplicated.
 *
 * ⛔ MOVES NO MONEY. Posts a chat message. Nothing else.
 *
 * NO next/*: importable by the app and the Railway worker alike.
 */
import { prisma } from "@/lib/prisma";
import {
  discordEditorCategoryId,
  discordOwnerAlertChannelId,
  discordOwnerUserId,
  getDiscordMembershipConfig,
} from "./community-config";
import { postChannelMessage } from "./rest";

/** Discord caps a message `nonce` at 25 characters. A cuid is exactly 25. */
const MAX_NONCE_LENGTH = 25;

export type OwnerAlertSkipReason =
  /** DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID are unset. */
  | "NOT_CONFIGURED"
  /** DISCORD_OWNER_ALERT_CHANNEL_ID is unset or is not a snowflake. */
  | "NO_OWNER_CHANNEL"
  /**
   * The configured channel is one members can see. REFUSED — see rule 2. This
   * is a misconfiguration that would leak PII, so it is loud and it is fatal to
   * the ping rather than being "best effort" about it.
   */
  | "CHANNEL_IS_MEMBER_VISIBLE"
  /** Discord refused or was unreachable. */
  | "SEND_FAILED";

export type OwnerAlertResult =
  | { readonly sent: true; readonly channelId: string }
  | { readonly sent: false; readonly reason: OwnerAlertSkipReason; readonly detail: string };

export interface OwnerWithdrawalAlert {
  /** Used as the idempotency nonce AND printed, so the owner can match it up. */
  readonly requestId: string;
  readonly editorName: string | null;
  readonly editorEmail: string;
  /** ⚠️ PLAINTEXT. The owner has to type it into PayPal. */
  readonly paypalEmail: string;
  /** The amount ACTUALLY REQUESTED, in whole cents. Never a balance. */
  readonly amountCents: number;
  /** The same figure in credits, already formatted by the caller ("15.00"). */
  readonly amountCredits: string;
}

/**
 * The message body. PURE and exported so a test can assert what is in it
 * without a network fake.
 *
 * ⚠️ EVERY INTERPOLATED FIELD IS USER-CONTROLLED (a display name, an email an
 * editor typed). Backticks are stripped so a hostile name cannot break out of
 * the code fence and reformat the message, and `allowed_mentions` at the
 * transport already neuters `@everyone`.
 */
export function buildOwnerWithdrawalPing(
  alert: OwnerWithdrawalAlert,
  ownerUserId: string | null,
): string {
  const who = safe(alert.editorName?.trim() || alert.editorEmail);
  const mention = ownerUserId ? `<@${ownerUserId}> ` : "";
  return (
    `${mention}**Withdrawal request** — you owe **$${alert.amountCredits}** ` +
    `(${alert.amountCredits} credits).\n` +
    `Editor: ${who} (${safe(alert.editorEmail)})\n` +
    `PayPal: \`${safe(alert.paypalEmail)}\`\n` +
    `Request: \`${safe(alert.requestId)}\` — mark it paid in /admin?tab=editors once you've sent it.`
  );
}

/**
 * Strip backticks and control characters (newlines included) from an untrusted
 * field. NOTHING ELSE is removed — an email is allowed to contain `-`, `+`, `.`
 * and `_`, and mangling the address the owner has to type into PayPal would be
 * a worse bug than the formatting it is guarding against.
 */
function safe(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[`\u0000-\u001f\u007f]/g, "").slice(0, 200);
}

/**
 * Refuse a destination that this product itself exposes to members.
 *
 * This is the ONLY "is it really owner-only?" property provable without a live
 * Discord call, and it is the one a real misconfiguration would trip: the
 * operator copies the editor category id (or a provisioned channel id) out of
 * the same env file into the wrong variable.
 *
 * A database failure while checking counts as NOT PROVEN and therefore refuses.
 * Fail closed: an unverifiable destination for a PayPal address is not a
 * destination.
 */
async function memberVisibleReason(channelId: string): Promise<string | null> {
  if (channelId === discordEditorCategoryId()) {
    return "it is DISCORD_EDITOR_CATEGORY_ID — editors can see that category";
  }
  if (channelId === process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID?.trim()) {
    return "it is DISCORD_COMMUNITY_MEMBER_CATEGORY_ID — members can see that category";
  }
  try {
    const provisioned = await prisma.discordMemberProvision.findFirst({
      where: {
        OR: [{ supportChannelId: channelId }, { editingChannelId: channelId }],
      },
      select: { id: true },
    });
    if (provisioned) {
      return "it is a channel we provisioned for a member, who can read it";
    }
  } catch (err) {
    return `we could not verify it is private (${
      err instanceof Error ? err.message : "database unavailable"
    })`;
  }
  return null;
}

/**
 * Post the ping. NEVER THROWS — the withdrawal row is already committed by the
 * time this runs, and failing the editor's request because a chat message did
 * not send would tell them their money request failed when it did not.
 */
export async function pingOwnerAboutWithdrawal(
  alert: OwnerWithdrawalAlert,
): Promise<OwnerAlertResult> {
  const config = getDiscordMembershipConfig();
  if (!config.configured) {
    return {
      sent: false,
      reason: "NOT_CONFIGURED",
      detail: `Discord is not configured: ${config.missing.join(", ")} unset.`,
    };
  }

  const channelId = discordOwnerAlertChannelId();
  if (!channelId) {
    // LOUD, because the owner explicitly asked for this ping and silence would
    // read as "it works". It is not fatal: the email still goes out.
    console.error(
      "[discord/owner-alert] DISCORD_OWNER_ALERT_CHANNEL_ID is unset (or is not " +
        `a snowflake), so the Discord ping for withdrawal request ${alert.requestId} ` +
        "was SKIPPED. Set it to a channel only the owner can read. The owner's " +
        "email notification is unaffected.",
    );
    return {
      sent: false,
      reason: "NO_OWNER_CHANNEL",
      detail: "DISCORD_OWNER_ALERT_CHANNEL_ID is unset or is not a snowflake.",
    };
  }

  const leaky = await memberVisibleReason(channelId);
  if (leaky) {
    console.error(
      `[discord/owner-alert] REFUSING to post withdrawal request ${alert.requestId} ` +
        `to DISCORD_OWNER_ALERT_CHANNEL_ID: ${leaky}. It must be a channel only ` +
        "the owner can read — a PayPal address is not going in a shared room.",
    );
    return { sent: false, reason: "CHANNEL_IS_MEMBER_VISIBLE", detail: leaky };
  }

  const ownerUserId = discordOwnerUserId();
  const res = await postChannelMessage(
    config.value.botToken,
    channelId,
    buildOwnerWithdrawalPing(alert, ownerUserId),
    ownerUserId ? [ownerUserId] : [],
    alert.requestId.slice(0, MAX_NONCE_LENGTH),
  );

  if (!res.ok) {
    // KIND ONLY. The body contains a PayPal address; the failure message from
    // the transport can echo request content, so neither is logged.
    console.error(
      `[discord/owner-alert] Discord ping failed for withdrawal request ` +
        `${alert.requestId}: ${res.failure.kind}. The owner's email is unaffected.`,
    );
    return { sent: false, reason: "SEND_FAILED", detail: res.failure.kind };
  }
  return { sent: true, channelId };
}
