/**
 * lib/discord/unlinked-deadline.ts — UNLINKED MEMBERS LEAVE AFTER THE LINK DEADLINE.
 *
 * Owner, 2026-10-12, verbatim: "make an announcment in ripple thats dismissable
 * that they need to connect their discord by October 15th or they will be
 * removed from the discord".
 *
 * After DISCORD_LINK_DEADLINE (default: end of October 15, US Eastern), a guild
 * member whose Discord id is on NO Ripple User is removed by the provisioning
 * sweep. Only a plain member qualifies: no roles, or only the creator role, and
 * in the guild for at least 24 hours. Everything else keeps.
 *
 * Pure: no prisma, no next. The app may import the deadline for its banner.
 */
import type { DiscordGuildMember } from "./rest";

/** Midnight at the end of 2026-10-15 in US Eastern (EDT, UTC-4). */
export const DEFAULT_DISCORD_LINK_DEADLINE = "2026-10-16T04:00:00Z";

/** A member who joined less than this long ago has not had time to link. */
export const UNLINKED_JOIN_GRACE_MS = 24 * 60 * 60 * 1000;

// An explicit zone is required: "Oct 20" parses in V8 as 2001, which would
// remove every unlinked member at once.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The link deadline. Unset or blank = the default. A value that is not an ISO
 * instant with a zone returns null, and null removes nobody.
 */
export function discordLinkDeadline(): Date | null {
  const raw = process.env.DISCORD_LINK_DEADLINE?.trim() || DEFAULT_DISCORD_LINK_DEADLINE;
  if (!ISO_INSTANT.test(raw)) return null;
  const at = new Date(raw);
  return Number.isFinite(at.getTime()) ? at : null;
}

/** True only at or after a valid deadline. */
export function unlinkedDeadlinePassed(now: Date, deadline: Date | null = discordLinkDeadline()): boolean {
  return deadline !== null && now.getTime() >= deadline.getTime();
}

/**
 * The Discord half of the rule, read from the member alone: a human with no
 * roles or only the creator role, whose joined_at is at least 24 hours old.
 * Missing roles or an unreadable joined_at keeps. Whether the id is linked is
 * the caller's question.
 */
export function isUnlinkedRemovalShape(
  member: DiscordGuildMember,
  creatorRoleId: string | null,
  now: Date,
): boolean {
  if (member.user?.bot === true || typeof member.user?.id !== "string" || member.user.id.length === 0) return false;
  const roles = member.roles;
  if (!Array.isArray(roles)) return false;
  const plain = roles.length === 0 || (roles.length === 1 && creatorRoleId !== null && roles[0] === creatorRoleId);
  if (!plain) return false;
  const joined = typeof member.joined_at === "string" ? Date.parse(member.joined_at) : Number.NaN;
  return Number.isFinite(joined) && now.getTime() - joined >= UNLINKED_JOIN_GRACE_MS;
}
