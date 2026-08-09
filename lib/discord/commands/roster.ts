/**
 * lib/discord/commands/roster.ts — WHO is this Discord user, WHICH orgs may
 * they act for, and WHICH creator did they mean?
 *
 * This module is the security boundary of the whole slash-command feature.
 * Everything downstream of it assumes its answers, so it makes three
 * separations explicitly:
 *
 * ═══ 1. IDENTITY IS THE LINKED SNOWFLAKE, AND NOTHING ELSE ═════════════════
 * A slash command arrives with a Discord user id and no session. The ONLY
 * accepted mapping to a Ripple account is `User.discordUserId`, written by the
 * `scope=identify` OAuth callback while the user was signed in to Ripple — so
 * the two accounts are proven to be one human in one request. Deliberately NOT
 * used as identity, at any point:
 *   · the Discord username or global_name — renameable at will, not unique;
 *   · a guild nickname — per-guild and self-chosen;
 *   · the channel or guild the command was typed in — that is WHERE, not WHO,
 *     and anyone who can see a channel can type in it;
 *   · an email typed as an option — unverifiable from a chat message.
 * An unlinked snowflake resolves to null and the caller answers with the link
 * URL. It never falls back to a guess.
 *
 * ═══ 2. AUTHORISATION IS RE-DERIVED, NOT INHERITED ═════════════════════════
 * Knowing the Ripple user says NOTHING about which orgs they may write to.
 * {@link resolveDiscordActor} re-reads BrandTeamMember (OWNER/MANAGER only, the
 * same ORG_AUTHORITY roles requireOrgSession admits) plus the role=BRAND
 * self-org on EVERY command — no cache, no token, no trust in the autocomplete
 * value that came back through the client. A manager removed from a team
 * yesterday resolves zero orgs today. Staff seats (EDITOR / HEAD_EDITOR / VA)
 * are NOT org authority and are excluded here exactly as they are on the web.
 *
 * ═══ 3. THE ORG IS PART OF THE TARGET, NOT A SEPARATE QUESTION ═════════════
 * Every lookup is scoped by `brandId IN (the actor's own orgs)`, so an
 * attacker-supplied creatorId — or a stale autocomplete value from an org the
 * caller has since left — simply finds no membership row and is reported as
 * "not on your roster". There is no code path that reads a membership the
 * caller does not currently have authority over, which is why the autocomplete
 * value can be treated as a hint rather than a credential.
 */
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/**
 * OWNER/MANAGER are org authority; EDITOR/HEAD_EDITOR/VA are staff seats and
 * are not. Mirrors ORG_AUTHORITY_TEAM_ROLES in lib/brand-auth.ts, which is
 * module-private there. Restated rather than exported across the boundary so
 * this file is an INDEPENDENT assertion of the rule (the same reasoning
 * lib/brand-auth.ts records for hasOrgAuthority re-reading it); the structure
 * test asserts the two lists stay identical.
 */
export const DISCORD_ORG_AUTHORITY_ROLES = ["OWNER", "MANAGER"] as const;

/** An org the acting user may write to. */
export interface ActingOrg {
  orgId: string;
  /** Display label — brandName, else name, else a neutral fallback. */
  orgName: string;
  /** "community" for a COMMUNITY org, "brand" otherwise. Labels only. */
  orgKind: "brand" | "community";
}

/** The resolved Ripple identity behind a Discord snowflake. */
export interface DiscordActor {
  userId: string;
  /** Display name for audit lines. Never used for identity. */
  userName: string | null;
  /** Every org this user currently has OWNER/MANAGER authority on. */
  orgs: ActingOrg[];
}

/** One creator the actor may act on, already joined to their membership row. */
export interface RosterTarget {
  membershipId: string;
  creatorId: string;
  creatorName: string | null;
  org: ActingOrg;
}

function orgLabel(row: {
  brandName?: string | null;
  name?: string | null;
}): string {
  return row.brandName?.trim() || row.name?.trim() || "your org";
}

function orgKindOf(orgType: string | null | undefined): "brand" | "community" {
  return orgType === COMMUNITY_ORG_TYPE ? "community" : "brand";
}

/**
 * Resolve a Discord snowflake to a Ripple user + the orgs they may act for.
 * Returns null when the snowflake is not linked to any Ripple account.
 *
 * Two indexed reads: one on `User.discordUserId` (UNIQUE index) and one on
 * `BrandTeamMember.userId` (indexed). Kept to two on purpose — this runs inside
 * Discord's 3-second interaction budget on every command AND on every
 * autocomplete keystroke.
 */
export async function resolveDiscordActor(
  discordUserId: string,
): Promise<DiscordActor | null> {
  const user = await prisma.user.findUnique({
    where: { discordUserId },
    select: {
      id: true,
      name: true,
      brandName: true,
      role: true,
      orgType: true,
    },
  });
  if (!user) return null;

  const orgs: ActingOrg[] = [];
  const seen = new Set<string>();

  // The org ACCOUNT itself (role=BRAND) is its own owner and holds no
  // BrandTeamMember row — the same special case requireOrgSession makes.
  if (user.role === "BRAND") {
    orgs.push({
      orgId: user.id,
      orgName: orgLabel(user),
      orgKind: orgKindOf(user.orgType),
    });
    seen.add(user.id);
  }

  const seats = await prisma.brandTeamMember.findMany({
    where: {
      userId: user.id,
      role: { in: [...DISCORD_ORG_AUTHORITY_ROLES] },
    },
    select: {
      brandId: true,
      brand: { select: { name: true, brandName: true, orgType: true } },
    },
    // Deterministic order so a multi-org manager sees the same list every time.
    orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
  });

  for (const seat of seats) {
    if (seen.has(seat.brandId)) continue;
    seen.add(seat.brandId);
    orgs.push({
      orgId: seat.brandId,
      orgName: orgLabel(seat.brand),
      orgKind: orgKindOf(seat.brand?.orgType),
    });
  }

  return { userId: user.id, userName: user.name, orgs };
}

/**
 * The autocomplete choice VALUE: `<orgId>:<creatorId>`.
 *
 * Carrying the org in the value is what lets a manager with seats in two orgs
 * disambiguate in the SAME keystroke that picks the person, instead of needing
 * a second `org:` option on every command. It is a HINT, not a credential — the
 * resolver below re-checks that the orgId is one of the caller's own and that
 * the membership still exists, so a hand-typed or replayed value grants nothing.
 * Both ids are cuids, so the pair fits Discord's 100-char value cap with room
 * to spare.
 */
export function encodeTargetValue(orgId: string, creatorId: string): string {
  return `${orgId}:${creatorId}`;
}

/** Inverse of {@link encodeTargetValue}. Null when the text isn't that shape. */
export function decodeTargetValue(
  value: string,
): { orgId: string; creatorId: string } | null {
  const parts = value.split(":");
  if (parts.length !== 2) return null;
  const [orgId, creatorId] = parts;
  if (!orgId || !creatorId) return null;
  return { orgId, creatorId };
}

/** How many roster matches a free-text name may return before we give up. */
export const MAX_NAME_MATCHES = 6;

/** Longest search text we will send to the database. */
const MAX_QUERY_LENGTH = 80;

/** The outcome of resolving a `creator:` option to one person. */
export type TargetResolution =
  | { kind: "ok"; target: RosterTarget }
  | { kind: "none" }
  | { kind: "ambiguous"; candidates: RosterTarget[] }
  | { kind: "no-orgs" };

/** Project a membership row (with its joined creator + org) to a RosterTarget. */
function toTarget(
  row: {
    id: string;
    brandId: string;
    creatorId: string;
    creator: { name: string | null } | null;
  },
  orgById: Map<string, ActingOrg>,
): RosterTarget | null {
  const org = orgById.get(row.brandId);
  if (!org) return null; // outside the caller's authority — never surfaced
  return {
    membershipId: row.id,
    creatorId: row.creatorId,
    creatorName: row.creator?.name ?? null,
    org,
  };
}

const MEMBERSHIP_SELECT = {
  id: true,
  brandId: true,
  creatorId: true,
  creator: { select: { name: true } },
} as const;

/**
 * Roster rows matching `query` across EVERY org the actor has authority on,
 * newest-agnostic and name-ordered. An empty query lists the roster (an
 * autocomplete fires on focus, before a character is typed, and an empty
 * dropdown there reads as "this is broken").
 *
 * The org scope is `brandId IN (...)` — a creator in a THIRD org that the actor
 * has no seat on is not merely hidden from the list, it is unreachable by id.
 */
export async function searchRosterCreators(
  actor: DiscordActor,
  query: string,
  limit: number,
): Promise<RosterTarget[]> {
  if (actor.orgs.length === 0) return [];
  const orgById = new Map(actor.orgs.map((o) => [o.orgId, o]));
  const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH);

  const rows = await prisma.brandMembership.findMany({
    where: {
      brandId: { in: [...orgById.keys()] },
      ...(trimmed.length > 0
        ? { creator: { name: { contains: trimmed, mode: "insensitive" as const } } }
        : {}),
    },
    select: MEMBERSHIP_SELECT,
    orderBy: [{ creator: { name: "asc" } }, { creatorId: "asc" }],
    take: limit,
  });

  return rows
    .map((r) => toTarget(r, orgById))
    .filter((t): t is RosterTarget => t !== null);
}

/**
 * Resolve the `creator:` option to exactly one roster member, or say precisely
 * why it could not.
 *
 * THREE paths, in order:
 *  1. an `<orgId>:<creatorId>` value picked from the dropdown — the common
 *     case, and the only one that is unambiguous by construction. Still fully
 *     re-checked: the org must be one the caller currently has authority on and
 *     the membership must still exist.
 *  2. a bare creatorId (someone pasted one) — looked up across the caller's
 *     orgs.
 *  3. free text the user typed without picking a suggestion — matched
 *     case-insensitively against roster names.
 *
 * "none" and "ambiguous" are RETURNED, never smoothed over. A command that
 * cannot tell which of three Sams was meant must ask, because the alternative
 * is filing a private note about the wrong student.
 */
export async function resolveTargetCreator(
  actor: DiscordActor,
  rawValue: string,
): Promise<TargetResolution> {
  if (actor.orgs.length === 0) return { kind: "no-orgs" };
  const orgById = new Map(actor.orgs.map((o) => [o.orgId, o]));
  const value = rawValue.trim();
  if (value.length === 0) return { kind: "none" };

  // 1) The dropdown's own value.
  const decoded = decodeTargetValue(value);
  if (decoded && orgById.has(decoded.orgId)) {
    const row = await prisma.brandMembership.findUnique({
      where: {
        brandId_creatorId: {
          brandId: decoded.orgId,
          creatorId: decoded.creatorId,
        },
      },
      select: MEMBERSHIP_SELECT,
    });
    const target = row ? toTarget(row, orgById) : null;
    // A stale pick (creator removed from the roster since the dropdown opened)
    // falls through to "none" rather than being silently retried by name — the
    // person genuinely is not on the roster any more.
    return target ? { kind: "ok", target } : { kind: "none" };
  }

  // 2) A bare creator id, scoped to the caller's orgs.
  const byId = await prisma.brandMembership.findMany({
    where: { brandId: { in: [...orgById.keys()] }, creatorId: value },
    select: MEMBERSHIP_SELECT,
    take: MAX_NAME_MATCHES,
  });
  if (byId.length > 0) {
    const targets = byId
      .map((r) => toTarget(r, orgById))
      .filter((t): t is RosterTarget => t !== null);
    if (targets.length === 1) return { kind: "ok", target: targets[0] };
    if (targets.length > 1) return { kind: "ambiguous", candidates: targets };
  }

  // 3) Free text. Deliberately ONLY matches on display name — not email.
  //    The community lens is documented as never exposing member email
  //    (app/api/community/creators/[id]/route.ts), and a name search that
  //    silently also matched email would make this command a way to confirm an
  //    address the same manager's own roster refuses to show them.
  const byName = await searchRosterCreators(actor, value, MAX_NAME_MATCHES + 1);
  if (byName.length === 0) return { kind: "none" };
  if (byName.length === 1) return { kind: "ok", target: byName[0] };
  return { kind: "ambiguous", candidates: byName.slice(0, MAX_NAME_MATCHES) };
}
