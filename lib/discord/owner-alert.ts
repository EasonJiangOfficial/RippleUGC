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
 *  1. THE DESTINATION IS THE EDITOR'S OWN ROOM, OR AN EXPLICIT OVERRIDE.
 *     Nothing else. Owner, 2026-08-26, verbatim: *"the discord channel should
 *     be the new private chanel generated when the editor connects to
 *     discord"*.
 *
 *     `DISCORD_OWNER_ALERT_CHANNEL_ID` is never set on production and never
 *     will be, so this ping had never once fired. It stays supported as an
 *     OPTIONAL OVERRIDE (a deployment that does configure it keeps the old
 *     behaviour, guard and all); when it is unset the destination is resolved
 *     FROM THE EDITOR — `resolveUserSupportChannel` in ./user-channel.ts, the
 *     one and only userId→channelId answer in this codebase.
 *
 *     ⚠️ WHY THAT IS NOT A LEAK, AND WHAT WOULD MAKE IT ONE.
 *     `buildPrivateChannelOverwrites` (./channel-plan.ts) denies VIEW_CHANNEL
 *     to @everyone and allows only (a) the one member and (b)
 *     `DISCORD_COMMUNITY_STAFF_ROLE_IDS`. For a SUPPORT channel the editor role
 *     is NOT added: `staffRoleIdsForKind` returns `staffRoleIds` untouched
 *     unless `kind === "editing" && !isRippleEditor`
 *     (lib/discord/channel-plan.ts:153-163). So editor A's support channel is
 *     readable by editor A and the Ripple team, and by no other editor — the
 *     address is going to the person it belongs to.
 *     The one way an operator can break that is by putting the EDITOR (or
 *     CREATOR) role INTO `DISCORD_COMMUNITY_STAFF_ROLE_IDS`, which grants
 *     blanket read on every provisioned channel. That is exactly what
 *     `overlappingDiscordStaffRoles()` already detects, so this module REFUSES
 *     the PII when it is non-empty rather than trusting the env file.
 *     The amount-only nudge (./user-channel.ts, called from
 *     lib/editor/withdrawal-notify.ts) is unaffected either way, and so is the
 *     owner's email — a refused ping costs a glance at an inbox, never a payout.
 *
 *  2. AN OVERRIDE CHANNEL IS CHECKED AGAINST THE ONES *WE* CREATE FOR MEMBERS.
 *     `memberVisibleReason` is NARROWED, not removed: it still refuses every
 *     provisioned member channel — SOMEBODY ELSE's room is never a destination
 *     — and it is applied to `DISCORD_OWNER_ALERT_CHANNEL_ID` exactly as
 *     before. It is not applied to the channel we resolved FROM the editor
 *     themselves, because that channel being a member channel is the whole
 *     point: it is THEIR channel, holding THEIR address. Nothing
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
 *   - AT DISCORD: a nonce derived from the request id is sent with
 *     `enforce_nonce`, so even a re-send with the same id is rejected by
 *     Discord rather than duplicated. ⚠️ The nonce is the request id with
 *     {@link OWNER_NONCE_SUFFIX} appended, NOT the bare request id: this ping
 *     and the amount-only nudge (./user-channel.ts) now land in the SAME
 *     channel for the same request, and Discord de-duplicates by nonce PER
 *     CHANNEL — a shared nonce would silently drop whichever arrived second.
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
  overlappingDiscordStaffRoles,
} from "./community-config";
import { postChannelMessage } from "./rest";
import {
  resolveUserSupportChannel,
  type UserChannelResolveFailure,
} from "./user-channel";

/** Discord caps a message `nonce` at 25 characters. A cuid is exactly 25. */
const MAX_NONCE_LENGTH = 25;

/**
 * Appended to the request id to keep this ping's nonce distinct from the
 * amount-only nudge's — see "EXACTLY ONCE PER REQUEST" above. Deterministic, so
 * a genuine re-send of the SAME request is still rejected by Discord.
 */
const OWNER_NONCE_SUFFIX = "-o";

/** The request id, clamped so `id + suffix` still fits Discord's 25 characters. */
function ownerNonce(requestId: string): string {
  return (
    requestId.slice(0, MAX_NONCE_LENGTH - OWNER_NONCE_SUFFIX.length) + OWNER_NONCE_SUFFIX
  );
}

export type OwnerAlertSkipReason =
  /** DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID are unset. */
  | "NOT_CONFIGURED"
  /**
   * The OVERRIDE channel is one members can see. REFUSED — see rule 2. This is
   * a misconfiguration that would leak PII, so it is loud and it is fatal to
   * the ping rather than being "best effort" about it.
   */
  | "CHANNEL_IS_MEMBER_VISIBLE"
  /**
   * `DISCORD_COMMUNITY_STAFF_ROLE_IDS` contains the editor (or creator) role,
   * so EVERY holder of it reads EVERY provisioned channel and this editor's
   * room is not private to this editor. REFUSED — see rule 1.
   */
  | "EDITOR_CHANNEL_NOT_PRIVATE"
  /**
   * No provisioned channel for this editor yet (usually the 10-minute sweep in
   * worker/discord-member-provision.ts has not reached a brand-new editor),
   * more than one row claims them, or the lookup itself failed. All three are
   * reported, never thrown — the withdrawal row is already committed.
   */
  | UserChannelResolveFailure
  /** Discord refused or was unreachable. */
  | "SEND_FAILED";

export type OwnerAlertResult =
  | { readonly sent: true; readonly channelId: string }
  | { readonly sent: false; readonly reason: OwnerAlertSkipReason; readonly detail: string };

export interface OwnerWithdrawalAlert {
  /** Used as the idempotency nonce AND printed, so the owner can match it up. */
  readonly requestId: string;
  /**
   * The EDITOR's application user id — whose Discord channel this lands in when
   * `DISCORD_OWNER_ALERT_CHANNEL_ID` is unset. Resolved through the shared
   * `resolveUserSupportChannel`, which refuses an ambiguous answer rather than
   * guessing a room.
   */
  readonly editorUserId: string;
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
    `${mention}**Withdrawal request**: you owe **$${alert.amountCredits}** ` +
    `(${alert.amountCredits} credits).\n` +
    `Editor: ${who} (${safe(alert.editorEmail)})\n` +
    `PayPal: \`${safe(alert.paypalEmail)}\`\n` +
    `Request: \`${safe(alert.requestId)}\`. Mark it paid in /admin?tab=editors once you've sent it.`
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

  const override = discordOwnerAlertChannelId();
  let channelId: string;
  if (override) {
    // The OVERRIDE path, unchanged: an operator-named room, and the
    // member-visibility guard applies to it in full.
    const leaky = await memberVisibleReason(override);
    if (leaky) {
      console.error(
        `[discord/owner-alert] REFUSING to post withdrawal request ${alert.requestId} ` +
          `to DISCORD_OWNER_ALERT_CHANNEL_ID: ${leaky}. It must be a channel only ` +
          "the owner can read — a PayPal address is not going in a shared room.",
      );
      return { sent: false, reason: "CHANNEL_IS_MEMBER_VISIBLE", detail: leaky };
    }
    channelId = override;
  } else {
    // The DEFAULT path: the editor's OWN provisioned support channel. See rule
    // 1 in the header for why their own address in their own room is allowed
    // and every other member channel still is not.
    const wide = overlappingDiscordStaffRoles();
    if (wide.length > 0) {
      console.error(
        `[discord/owner-alert] REFUSING to post withdrawal request ${alert.requestId} ` +
          "into the editor's own channel: DISCORD_COMMUNITY_STAFF_ROLE_IDS contains a " +
          "narrower role (the editor and/or creator role), which grants blanket read " +
          "on EVERY provisioned channel — so that room is not private to that editor. " +
          "Remove it, or set DISCORD_OWNER_ALERT_CHANNEL_ID. The owner's email is " +
          "unaffected.",
      );
      return {
        sent: false,
        reason: "EDITOR_CHANNEL_NOT_PRIVATE",
        detail: `DISCORD_COMMUNITY_STAFF_ROLE_IDS grants ${wide.length} narrower role(s) blanket read on every provisioned channel.`,
      };
    }

    const resolved = await resolveUserSupportChannel(
      alert.editorUserId,
      config.value.guildId,
    );
    if (!resolved.ok) {
      // NOT an error the editor ever sees: their withdrawal row is committed and
      // the owner's email already went out. The commonest cause is simply that
      // the 10-minute provisioning sweep has not reached a brand-new editor yet.
      console.error(
        `[discord/owner-alert] No Discord destination for withdrawal request ` +
          `${alert.requestId}: ${resolved.reason}. The owner's email is unaffected.`,
      );
      return { sent: false, reason: resolved.reason, detail: resolved.detail };
    }
    channelId = resolved.channelId;
  }

  const ownerUserId = discordOwnerUserId();
  const res = await postChannelMessage(
    config.value.botToken,
    channelId,
    buildOwnerWithdrawalPing(alert, ownerUserId),
    ownerUserId ? [ownerUserId] : [],
    ownerNonce(alert.requestId),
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
