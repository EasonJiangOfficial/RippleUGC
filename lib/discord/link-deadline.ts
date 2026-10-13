/**
 * lib/discord/link-deadline.ts — WHO SEES THE "CONNECT DISCORD BY OCTOBER 15TH" ROW.
 *
 * Pure (no react, no prisma), so the client banner and its tests share one
 * predicate. The unlinked creators it targets are the ones the link-status
 * sweep will remove from the guild once the deadline passes.
 *
 * 04:00 UTC on Oct 16 is midnight US Eastern, the end of Oct 15th, which is the
 * date the copy tells people.
 */
export const DISCORD_LINK_DEADLINE_ISO = "2026-10-16T04:00:00Z";
export const DISCORD_LINK_DEADLINE_LABEL = "October 15th";

export type DiscordLinkDeadlineProfile = {
  discordLinked?: boolean;
  adminRole?: string | null;
  role?: string | null;
  isEditorStaff?: boolean;
  isCoachingAccount?: boolean;
  isCreatorEnabled?: boolean;
  discordLinkDeadlineBannerDismissed?: boolean;
};

/**
 * Creator-capable, non-admin: the audience of every Discord banner. A brand/org
 * seat, editor staff and a coaching-only account (a coach who opted in to a
 * creator account counts) are not guild members, and admins/REVIEWERs never see
 * these rows. A missing field reads as "not in the audience".
 */
export function isDiscordCreatorAudience(profile: DiscordLinkDeadlineProfile): boolean {
  // Full admins and app-review (REVIEWER) accounts never see it.
  if (profile.adminRole === "ADMIN" || profile.adminRole === "REVIEWER") return false;
  // Only creator accounts: role CREATOR, or a non-creator role that opted in
  // to a creator account. BRAND and VA seats are org-side, not members.
  if (profile.role !== "CREATOR" && profile.isCreatorEnabled !== true) return false;
  if (profile.isEditorStaff) return false;
  if (profile.isCoachingAccount && profile.isCreatorEnabled !== true) return false;
  return true;
}

/**
 * Unlinked, creator-capable, non-admin, before the deadline, not dismissed.
 * A missing field reads as "do not show": this row threatens removal, so it
 * must never guess its way onto someone's screen.
 */
export function shouldShowDiscordLinkDeadline(
  profile: DiscordLinkDeadlineProfile | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!profile) return false;
  if (now.getTime() >= Date.parse(DISCORD_LINK_DEADLINE_ISO)) return false;
  if (profile.discordLinked !== false) return false;
  if (profile.discordLinkDeadlineBannerDismissed) return false;
  return isDiscordCreatorAudience(profile);
}
