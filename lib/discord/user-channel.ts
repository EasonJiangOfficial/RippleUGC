/**
 * lib/discord/user-channel.ts — POST ONE MESSAGE INTO ONE MEMBER'S OWN
 * PROVISIONED DISCORD CHANNEL.
 *
 * ═══ ⛔ THIS IS NOT A PII CHANNEL, AND IT NEVER BECOMES ONE ════════════════
 * A member's provisioned channel is a room THE MEMBER CAN READ. It is the right
 * destination for "there is a withdrawal request here, run /paid" and the wrong
 * destination for a PayPal address, an email, or an amount tied to anyone else.
 * The PII half of the withdrawal ping stays where it has always been — the
 * owner-only `DISCORD_OWNER_ALERT_CHANNEL_ID`, guarded by
 * `memberVisibleReason` in `lib/discord/owner-alert.ts`, which REFUSES to post
 * into any provisioned member channel. That guard is deliberately UNTOUCHED:
 * narrowing it to "any channel that is not this editor's" would put a real
 * PayPal address one wrong userId→channelId resolution away from a stranger's
 * room, to save the owner a glance at a second channel he does not need.
 * Callers of this module must not pass anything they would not post in public.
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

export type UserChannelSkipReason =
  /** DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID are unset. */
  | "NOT_CONFIGURED"
  /**
   * No provisioned support channel for this user in this guild. The commonest
   * real cause is timing: the 10-minute sweep
   * (worker/discord-member-provision.ts) has not reached a brand-new editor yet.
   */
  | "NO_CHANNEL"
  /** More than one provision row claims this user. Refused — see the header. */
  | "AMBIGUOUS"
  /** The lookup itself failed. Fail closed: an unresolved channel is no channel. */
  | "LOOKUP_FAILED"
  /** Discord refused or was unreachable. */
  | "SEND_FAILED";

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

  let channelIds: string[];
  try {
    const rows = await prisma.discordMemberProvision.findMany({
      where: {
        guildId: config.value.guildId,
        userId,
        supportChannelId: { not: null },
      },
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
      sent: false,
      reason: "LOOKUP_FAILED",
      detail: err instanceof Error ? err.message : "database unavailable",
    };
  }

  if (channelIds.length === 0) {
    return {
      sent: false,
      reason: "NO_CHANNEL",
      detail: "No provisioned support channel for this user yet.",
    };
  }
  if (channelIds.length > 1) {
    return {
      sent: false,
      reason: "AMBIGUOUS",
      detail: `${channelIds.length} provision rows claim this user; refusing to guess.`,
    };
  }

  const channelId = channelIds[0];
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
