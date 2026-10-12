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
import { DISCORD_LINK_DEADLINE_ISO } from "./link-deadline";

/** Midnight at the end of 2026-10-15 in US Eastern (EDT, UTC-4). One constant
 *  with the in-app banner, so the date users are told is the date enforced. */
export const DEFAULT_DISCORD_LINK_DEADLINE = DISCORD_LINK_DEADLINE_ISO;

/** A member who joined less than this long ago has not had time to link. */
export const UNLINKED_JOIN_GRACE_MS = 24 * 60 * 60 * 1000;

// An explicit zone is required: "Oct 20" parses in V8 as 2001, which would
// remove every unlinked member at once.
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
/** Earliest year accepted: a typo like 0026 would remove every unlinked member at once. */
const MIN_DEADLINE_YEAR = 2026;

/**
 * The link deadline. Unset or blank = the default. A value that is not an ISO
 * instant with a zone returns null, and null removes nobody.
 */
export function discordLinkDeadline(): Date | null {
  const raw = process.env.DISCORD_LINK_DEADLINE?.trim() || DEFAULT_DISCORD_LINK_DEADLINE;
  const m = ISO_INSTANT.exec(raw);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = "00", ms = "0", zone] = m;
  if (Number(y) < MIN_DEADLINE_YEAR) return null;
  // Round-trip the wall-clock fields, normalised to ms precision and Z: a
  // well-formed but impossible value (2026-02-30, 25:00) rolls over in Date and
  // must be rejected, not silently moved.
  const wall = `${y}-${mo}-${d}T${h}:${mi}:${sec}.${ms.padEnd(3, "0")}Z`;
  const probe = new Date(wall);
  if (!Number.isFinite(probe.getTime()) || probe.toISOString() !== wall) return null;
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return null;
  const at = new Date(raw);
  return Number.isFinite(at.getTime()) && at.getUTCFullYear() >= MIN_DEADLINE_YEAR ? at : null;
}

/** True only at or after a valid deadline. */
export function unlinkedDeadlinePassed(now: Date, deadline: Date | null = discordLinkDeadline()): boolean {
  return deadline !== null && now.getTime() >= deadline.getTime();
}

/**
 * A PLAIN community member, read from the member alone: a human holding no
 * roles, or only the creator role. Any other role (Plug, Coaching, Brand,
 * staff, Editor) keeps, and so do missing roles. BOTH removal passes (free
 * tier and unlinked) require it. Owner: "if theyre normal people and not plugs
 * or other higher tier roles like staff admin or others".
 */
export function isPlainCommunityMember(member: DiscordGuildMember, creatorRoleId: string | null): boolean {
  if (member.user?.bot === true || typeof member.user?.id !== "string" || member.user.id.length === 0) return false;
  const roles = member.roles;
  if (!Array.isArray(roles)) return false;
  return roles.length === 0 || (roles.length === 1 && creatorRoleId !== null && roles[0] === creatorRoleId);
}

/**
 * The Discord half of the UNLINKED rule: a plain member (isPlainCommunityMember)
 * whose joined_at is at least 24 hours old. An unreadable joined_at keeps.
 * Whether the id is linked is the caller's question.
 */
export function isUnlinkedRemovalShape(
  member: DiscordGuildMember,
  creatorRoleId: string | null,
  now: Date,
): boolean {
  if (!isPlainCommunityMember(member, creatorRoleId)) return false;
  const joined = typeof member.joined_at === "string" ? Date.parse(member.joined_at) : Number.NaN;
  return Number.isFinite(joined) && now.getTime() - joined >= UNLINKED_JOIN_GRACE_MS;
}
