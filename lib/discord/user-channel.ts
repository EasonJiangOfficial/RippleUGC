/**
 * lib/discord/user-channel.ts — POST ONE MESSAGE INTO ONE MEMBER'S OWN
 * PROVISIONED DISCORD CHANNEL.
 *
 * ═══ ⛔ THIS IS NOT A PII CHANNEL, AND IT NEVER BECOMES ONE ════════════════
 * A member's provisioned channel is a room THE MEMBER CAN READ. `postToUserChannel`
 * itself is for content you would post in public — "there is a withdrawal request
 * here, run /paid" — and never for an amount or an address tied to anyone else.
 * Callers of THIS function must not pass anything they would not post in public.
 *
 * ⚠️ ONE NARROW EXCEPTION LIVES ELSEWHERE. Owner, 2026-08-26, verbatim: *"the
 * discord channel should be the new private chanel generated when the editor
 * connects to discord"*. `lib/discord/owner-alert.ts` may put an editor's OWN
 * PayPal address into that SAME editor's OWN channel — their own data, in their
 * own room — by reusing {@link resolveUserSupportChannel} below. It does NOT go
 * through `postToUserChannel`, and every OTHER member channel is still refused
 * by `memberVisibleReason` there. The resolver is shared precisely so there is
 * one userId→channelId answer and not two.
 *
 * ═══ AMBIGUITY REFUSES ═════════════════════════════════════════════════════
 * `findMany` + a distinct count, never `findFirst` — the same discipline
 * `resolveEditorFromChannel` (lib/discord/commands/paid.ts) applies in the
 * opposite direction. The schema does not make `userId` unique across provision
 * rows, and taking the first row of an ambiguous answer would post one person's
 * business into another person's room. Two rows = no message.
 *
 * ═══ WHICH OF THE TWO CHANNELS ═════════════════════════════════════════════
 * A Ripple editor has BOTH `supportChannelId` and `editingChannelId`, both under
 * DISCORD_EDITOR_CATEGORY_ID, and `/paid` accepts either. This module uses
 * `supportChannelId` and only that: money is support, not the edit thread.
 * Nothing declared this before; it is declared here.
 *
 * ═══ NEVER THROWS ══════════════════════════════════════════════════════════
 * Every caller so far runs after a committed database write. A chat message
 * that did not send must never turn into a failed request.
 *
 * NO next/*: importable by the app and the Railway worker alike.
 */
import { prisma } from "@/lib/prisma";
import { getDiscordMembershipConfig } from "./community-config";
import { postChannelMessage } from "./rest";

/** Discord caps a message `nonce` at 25 characters. */
const MAX_NONCE_LENGTH = 25;

export type UserChannelResolveFailure =
  /**
   * No provisioned support channel for this user in this guild. The commonest
   * real cause is timing: the 10-minute sweep
   * (worker/discord-member-provision.ts) has not reached a brand-new editor yet.
   */
  | "NO_CHANNEL"
  /** More than one provision row claims this user. Refused — see the header. */
  | "AMBIGUOUS"
  /** The lookup itself failed. Fail closed: an unresolved channel is no channel. */
  | "LOOKUP_FAILED";

export type UserChannelSkipReason =
  /** DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID are unset. */
  | "NOT_CONFIGURED"
  | UserChannelResolveFailure
  /** Discord refused or was unreachable. */
  | "SEND_FAILED";

export type UserChannelResolution =
  | { readonly ok: true; readonly channelId: string }
  | {
      readonly ok: false;
      readonly reason: UserChannelResolveFailure;
      readonly detail: string;
    };

/**
 * userId → THE ONE support channel we provisioned for them, or a refusal.
 *
 * THE ONLY resolver — `postToUserChannel` and `pingOwnerAboutWithdrawal`
 * (lib/discord/owner-alert.ts) both call this, so "which room is this editor's"
 * has exactly one answer and one ambiguity rule. NEVER THROWS.
 */
export async function resolveUserSupportChannel(
  userId: string,
  guildId: string,
): Promise<UserChannelResolution> {
  let channelIds: string[];
  try {
    const rows = await prisma.discordMemberProvision.findMany({
      where: { guildId, userId, supportChannelId: { not: null } },
      select: { supportChannelId: true },
      // `take` bounds the read; anything above 1 is already a refusal, so 4 is
      // enough to KNOW it is ambiguous without scanning a table.
      take: 4,
    });
    channelIds = [
      ...new Set(
        rows
          .map((r) => r.supportChannelId)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ];
  } catch (err) {
    return {
      ok: false,
      reason: "LOOKUP_FAILED",
      detail: err instanceof Error ? err.message : "database unavailable",
    };
  }

  if (channelIds.length === 0) {
    return {
      ok: false,
      reason: "NO_CHANNEL",
      detail: "No provisioned support channel for this user yet.",
    };
  }
  if (channelIds.length > 1) {
    return {
      ok: false,
      reason: "AMBIGUOUS",
      detail: `${channelIds.length} provision rows claim this user; refusing to guess.`,
    };
  }
  return { ok: true, channelId: channelIds[0] };
}

export type UserChannelPostResult =
  | { readonly sent: true; readonly channelId: string }
  | {
      readonly sent: false;
      readonly reason: UserChannelSkipReason;
      readonly detail: string;
    };

/**
 * Post `content` into `userId`'s own support channel.
 *
 * `nonce` (clamped to Discord's 25 characters) makes Discord itself reject a
 * repeat of the same id in the same channel, which is the only de-duplication
 * that survives two app replicas.
 */
export async function postToUserChannel(
  userId: string,
  content: string,
  nonce?: string,
): Promise<UserChannelPostResult> {
  const config = getDiscordMembershipConfig();
  if (!config.configured) {
    return {
      sent: false,
      reason: "NOT_CONFIGURED",
      detail: `Discord is not configured: ${config.missing.join(", ")} unset.`,
    };
  }

  const resolved = await resolveUserSupportChannel(userId, config.value.guildId);
  if (!resolved.ok) {
    return { sent: false, reason: resolved.reason, detail: resolved.detail };
  }

  const channelId = resolved.channelId;
  const res = await postChannelMessage(
    config.value.botToken,
    channelId,
    content,
    // NO mention ids. `postChannelMessage` already sends `parse: []`, and this
    // module has no business pinging anybody in a member's own room.
    [],
    nonce ? nonce.slice(0, MAX_NONCE_LENGTH) : undefined,
  );
  if (!res.ok) {
    return { sent: false, reason: "SEND_FAILED", detail: res.failure.kind };
  }
  return { sent: true, channelId };
}
