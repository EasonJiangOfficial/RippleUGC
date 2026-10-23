/**
 * lib/discord/rejoin-banner.ts — WHICH "REJOIN THE RIPPLE DISCORD" ROW A CREATOR SEES.
 *
 * Owner, 2026-10-12: "i forgot to warn people from Discord that they would be
 * kicked for Ripple. Can you allow them to reconnect their Discord on the
 * announcement bar? Tell them about it." The sweep removes free-tier members
 * and, after the link deadline, unlinked ones. This row tells them why and
 * gives them the way back (the link flow joins the guild again).
 *
 * Pure (no react, no prisma): the banner and its tests share one predicate.
 *
 *   A  linked,   entitled, not in the guild  -> Reconnect Discord
 *   B  unlinked, entitled, deadline passed   -> Connect Discord
 *   C  linked,   free tier, not in the guild -> See plans (then reconnect)
 *   D  unlinked, free tier, deadline passed  -> See plans (then connect)
 *
 * NEVER BOTH with the link-deadline row: while that row would show (unlinked,
 * before the deadline, not dismissed) this one is null. Anything unknown is
 * null too: a failed or partial read must not tell someone they were removed.
 */
import {
  DISCORD_LINK_DEADLINE_ISO,
  isDiscordCreatorAudience,
  shouldShowDiscordLinkDeadline,
  type DiscordLinkDeadlineProfile,
} from "./link-deadline";

export type DiscordRejoinVariant = "A" | "B" | "C" | "D";

export type DiscordRejoinProfile = DiscordLinkDeadlineProfile & {
  discordRejoinBannerDismissed?: boolean;
};

/** The slice of GET /api/discord/link this row reads. */
export type DiscordRejoinStatus = {
  configured?: boolean;
  linked?: boolean;
  membershipReason?: string;
  entitled?: boolean;
};

/**
 * Cheap pre-check on the profile alone, so the client skips the Discord status
 * read for everyone this row can never address.
 */
export function isRejoinCandidate(
  profile: DiscordRejoinProfile | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!profile) return false;
  if (profile.discordRejoinBannerDismissed) return false;
  if (typeof profile.discordLinked !== "boolean") return false;
  if (shouldShowDiscordLinkDeadline(profile, now)) return false;
  return isDiscordCreatorAudience(profile);
}

export function discordRejoinVariant(
  profile: DiscordRejoinProfile | null | undefined,
  status: DiscordRejoinStatus | null | undefined,
  now: Date = new Date(),
): DiscordRejoinVariant | null {
  if (!status || !isRejoinCandidate(profile, now)) return null;
  if (typeof status.entitled !== "boolean") return null;
  // A deployment that cannot run the link flow has nothing to offer.
  if (status.configured !== true) return null;
  const free = !status.entitled;

  if (profile!.discordLinked) {
    // Only Discord's own "not a member" counts; unreachable/rate-limited is unknown.
    if (status.linked !== true || status.membershipReason !== "not_in_guild") return null;
    return free ? "C" : "A";
  }
  if (status.linked !== false) return null;
  if (now.getTime() < Date.parse(DISCORD_LINK_DEADLINE_ISO)) return null;
  return free ? "D" : "B";
}
