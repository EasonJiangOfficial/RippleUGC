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
 *  1. THE DESTINATION IS THE OWNER'S OWN ROOM, OR AN EXPLICIT OVERRIDE.
 *     Nothing else.
 *
 *     ⚠️ SUPERSEDES THE 2026-08-26 RULING (owner, verbatim: *"the discord
 *     channel should be the new private chanel generated when the editor
 *     connects to discord"*), under which this ping resolved FROM THE EDITOR
 *     and landed in the EDITOR'S room. Owner, 2026-08-28, on a screenshot of
 *     his own editor channel holding both messages: *"dont incoude the
 *     instruction to use the slash paid command"* / *"also dont include the
 *     instructions to mark it in the admin panel"*. The copy was the visible
 *     half; the ROUTING was the defect under it. This message is addressed to
 *     the owner — "you owe", a payout address, an amount to send — and an
 *     editor reading their own money request being described as a debt they
 *     owe is not a copy tweak away from correct. The two messages are for two
 *     people, so they go to two rooms. The editor's half is
 *     `buildEditorChannelWithdrawalNudge` (lib/editor/withdrawal-notify.ts).
 *
 *     `DISCORD_OWNER_ALERT_CHANNEL_ID` is never set on production, so the
 *     default path is what runs: the OWNER'S OWN provisioned channel, found by
 *     `DISCORD_OWNER_USER_ID` against the (guildId, discordUserId) unique index
 *     — the owner is a member of his own guild and the sweep provisions him
 *     like anybody else. The override stays supported, guard and all.
 *
 *     ⚠️ NEITHER ID SET ⇒ NO PING, never a fallback to somebody else's room.
 *     A PayPal address has exactly one correct destination and "the nearest
 *     room we could resolve" is not it. The owner's EMAIL carries the same
 *     address and is unaffected, so a refused ping costs a glance at an inbox,
 *     never a payout.
 *
 *     ⚠️ WHY THE OWNER'S OWN ROOM IS PRIVATE, AND WHAT WOULD MAKE IT NOT.
 *     `buildPrivateChannelOverwrites` (./channel-plan.ts) denies VIEW_CHANNEL
 *     to @everyone and allows only (a) the one member and (b)
 *     `DISCORD_COMMUNITY_STAFF_ROLE_IDS`. The one way an operator can break
 *     that is by putting the EDITOR (or CREATOR) role INTO that list, which
 *     grants blanket read on every provisioned channel. That is exactly what
 *     `overlappingDiscordStaffRoles()` already detects, so this module REFUSES
 *     the PII when it is non-empty rather than trusting the env file.
 *
 *  2. AN OVERRIDE CHANNEL IS CHECKED AGAINST THE ONES *WE* CREATE FOR MEMBERS.
 *     `memberVisibleReason` is NARROWED, not removed: it still refuses every
 *     provisioned member channel — SOMEBODY ELSE's room is never a destination
 *     — and it is applied to `DISCORD_OWNER_ALERT_CHANNEL_ID` exactly as
 *     before. It is not applied to the OWNER'S OWN channel we resolve by
 *     `DISCORD_OWNER_USER_ID`, because that channel being a member channel is
 *     the whole point: it is HIS room, and he is the one who has to pay. Nothing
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
 *     {@link OWNER_NONCE_SUFFIX} appended, NOT the bare request id. The two
 *     messages went to the SAME channel until 2026-08-28 and Discord
 *     de-duplicates by nonce PER CHANNEL, so a shared nonce silently dropped
 *     whichever arrived second. The suffix is KEPT now they are in different
 *     rooms: it costs nothing, and the day somebody points
 *     DISCORD_OWNER_ALERT_CHANNEL_ID back at a shared room the collision
 *     would return silently.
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
import { type UserChannelResolveFailure } from "./user-channel";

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
   * so EVERY holder of it reads EVERY provisioned channel and the owner's own
   * room is not private to the owner. REFUSED — see rule 1.
   */
  | "EDITOR_CHANNEL_NOT_PRIVATE"
  /**
   * Neither `DISCORD_OWNER_ALERT_CHANNEL_ID` nor a provisioned channel for
   * `DISCORD_OWNER_USER_ID` — so there is no owner room to put a payout address
   * in. Reported, never guessed at: see rule 1. The owner's EMAIL still carries
   * the address, so nobody goes unpaid over it.
   */
  | "NO_OWNER_CHANNEL"
  /**
   * A channel lookup that failed rather than came back empty. Reported, never
   * thrown — the withdrawal row is already committed.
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
   * The editor's own provisioned channel — rendered as a `<#id>` jump link and
   * NOTHING ELSE.
   *
   * ⛔ **NEVER A DESTINATION.** Routing this ping from the editor is the exact
   * defect the header describes; this field exists because removing that
   * routing broke something else, and putting it back would undo the fix.
   *
   * ═══ WHY A LINK IS NEEDED AT ALL ═══════════════════════════════════════
   * `/paid` identifies which editor it is settling FROM THE CHANNEL IT IS RUN
   * IN (`resolveEditorFromChannel`, lib/discord/commands/paid.ts) and takes no
   * arguments — deliberately, so it can never fall back to "the oldest open
   * request". While this ping landed in the editor's room, the owner could
   * read it and settle it in one place. Now that it correctly lands in the
   * OWNER'S room, `/paid` typed there resolves to the owner and refuses. So
   * the ping carries a link to the room where the command works.
   *
   * `null` when the editor has no provisioned channel yet — the ping still
   * sends, just without the shortcut.
   */
  readonly editorChannelId: string | null;
  readonly editorName: string | null;
  readonly editorEmail: string;
  /** ⚠️ PLAINTEXT. The owner has to type it into PayPal. */
  readonly payoutMethod?: "PAYPAL" | "WISE";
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
 * ⛔ NO "NOW GO DO X". Owner, 2026-08-28: *"also dont include the instructions
 * to mark it in the admin panel the slash command should mark it as paid on
 * ripple's side, so either admin panel or slash command works right"*. Both
 * settle routes still work and neither was touched — `/paid`
 * (lib/discord/commands/paid.ts) and the admin button
 * (app/api/admin/editor-withdrawals) both call the ONE
 * `settleEditorWithdrawalRequest` (lib/editor/withdrawal.ts), which updates
 * `WHERE status = 'REQUESTED'` so the second is a no-op, not a double-settle.
 * What came out is the INSTRUCTIONAL PROSE only: the owner does not need his
 * own product explained to him in every ping. What stays is everything needed
 * to actually pay somebody — who, how much, the address, the request id.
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
  // A bare channel MENTION, not prose telling the owner what to type. Discord
  // renders `<#id>` as a click-through, and the owner knows their own product
  // — see this file's "NO NOW GO DO X" note. It is here because `/paid` only
  // works in that room; omitted entirely when there is no room to point at,
  // rather than printing a dead reference.
  const jump = alert.editorChannelId
    ? `\nTheir channel: <#${alert.editorChannelId.replace(/[^0-9]/g, "")}>`
    : "";
  return (
    `${mention}**Withdrawal request**: you owe **$${alert.amountCredits}** ` +
    `(${alert.amountCredits} credits).\n` +
    `Editor: ${who} (${safe(alert.editorEmail)})\n` +
    `${alert.payoutMethod === "WISE" ? "Wise" : "PayPal"}: \`${safe(alert.paypalEmail)}\`\n` +
    `Request: \`${safe(alert.requestId)}\`${jump}`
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
 * The OWNER's own provisioned channel, by `DISCORD_OWNER_USER_ID`.
 *
 * Keyed on the `(guildId, discordUserId)` UNIQUE index, so there is no
 * ambiguity to refuse — one row or none. Deliberately NOT
 * `resolveUserMoneyChannel`, which answers a different question (a Ripple
 * ACCOUNT's money room, by application user id); the owner is identified here
 * by his Discord id, which is the only id `DISCORD_OWNER_USER_ID` carries.
 *
 * Prefers the support channel and falls back to the editing one, because the
 * owner's own account is also a Ripple editor seat on this deployment and an
 * editor is provisioned with the editing channel ONLY (`channelPlanFor`,
 * ./provisioning.ts). NEVER THROWS: a failed lookup is no channel.
 */
async function resolveOwnerChannel(guildId: string): Promise<string | null> {
  const ownerDiscordUserId = discordOwnerUserId();
  if (!ownerDiscordUserId) return null;
  try {
    const row = (await prisma.discordMemberProvision.findUnique({
      where: { guildId_discordUserId: { guildId, discordUserId: ownerDiscordUserId } },
      select: { supportChannelId: true, editingChannelId: true },
    })) as { supportChannelId: string | null; editingChannelId: string | null } | null;
    return row?.supportChannelId || row?.editingChannelId || null;
  } catch {
    return null;
  }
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
    // The DEFAULT path: the OWNER'S OWN provisioned channel. See rule 1 for
    // why the editor's room is no longer a destination for this message.
    const wide = overlappingDiscordStaffRoles();
    if (wide.length > 0) {
      console.error(
        `[discord/owner-alert] REFUSING to post withdrawal request ${alert.requestId} ` +
          "into the owner's own channel: DISCORD_COMMUNITY_STAFF_ROLE_IDS contains a " +
          "narrower role (the editor and/or creator role), which grants blanket read " +
          "on EVERY provisioned channel — so that room is not private to the owner. " +
          "Remove it, or set DISCORD_OWNER_ALERT_CHANNEL_ID. The owner's email is " +
          "unaffected.",
      );
      return {
        sent: false,
        reason: "EDITOR_CHANNEL_NOT_PRIVATE",
        detail: `DISCORD_COMMUNITY_STAFF_ROLE_IDS grants ${wide.length} narrower role(s) blanket read on every provisioned channel.`,
      };
    }

    const ownerChannel = await resolveOwnerChannel(config.value.guildId);
    if (!ownerChannel) {
      // NOT an error the editor ever sees: their withdrawal row is committed,
      // their own channel got its own message, and the owner's email — which
      // carries the same address — already went out. ⚠️ NO FALLBACK. The old
      // code fell back to the EDITOR's room here, which is how an editor came
      // to read "you owe $10.00" about their own request.
      console.error(
        `[discord/owner-alert] No owner Discord destination for withdrawal request ` +
          `${alert.requestId}: set DISCORD_OWNER_USER_ID (and make sure the owner ` +
          "has a provisioned channel), or DISCORD_OWNER_ALERT_CHANNEL_ID. The " +
          "owner's email is unaffected.",
      );
      return {
        sent: false,
        reason: "NO_OWNER_CHANNEL",
        detail:
          "No provisioned channel for DISCORD_OWNER_USER_ID, and no DISCORD_OWNER_ALERT_CHANNEL_ID override.",
      };
    }
    channelId = ownerChannel;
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
