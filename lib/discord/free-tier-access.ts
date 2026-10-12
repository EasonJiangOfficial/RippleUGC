/**
 * lib/discord/free-tier-access.ts — WHO LOSES ACCESS TO THE RIPPLE DISCORD.
 *
 * Owner, 2026-10-11, verbatim: "make sure that if people are on the free tier
 * or their trial expires for Ripple, they lose access to the Discord."
 *
 * @everyone can read the community channels, so stripping a role or a private
 * overwrite removes nothing. Losing access means REMOVAL FROM THE GUILD (a
 * kick, not a ban). Trial expiry has no write event (the effective plan flips
 * by clock), so removal rides the 10-minute provisioning sweep.
 *
 * Fail direction everywhere: unknown means KEEP. A failed read, a missing
 * field, an unlinked member or a protected member is never removed.
 *
 * NO next/*, NO next-auth: the Railway worker imports this.
 */
import { prisma } from "@/lib/prisma";
import { isCreatorCapable, type CreatorCapabilityUser } from "@/lib/creator/capability";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  resolveEffectivePlan,
  type CreditEffectivePlanUser,
} from "@/lib/credits/effective-plan";
import { withDiscordIdentityLock, withDiscordRequestDeadline } from "./identity-lock";
import { getDiscordMembershipConfig, type DiscordProvisioningConfig } from "./community-config";
import { isProtectedGuildMember } from "./editing-entitlement";
import {
  fetchGuild,
  fetchGuildMember,
  fetchGuildRoles,
  removeGuildMember,
  type DiscordFailure,
  type DiscordGuildMember,
  type DiscordResult,
} from "./rest";

/** Removal attempts per tick (any failed attempt rotates that member to the back, see FAILED_AT). A kick shares the bucket the membership check uses. */
export const MAX_REVOCATIONS_PER_TICK = 10;

/** Editor applicants keep access so they can finish editor onboarding. */
const EDITOR_APPLICANT_STATUSES: ReadonlySet<string> = new Set(["PENDING", "APPROVED"]);

/** Every field the predicate reads. Callers outside the sweep select this too. */
export const DISCORD_ACCESS_USER_SELECT = {
  id: true,
  discordUserId: true,
  role: true,
  isCreatorEnabled: true,
  adminRole: true,
  adminCapabilities: true,
  isCoachingAccount: true,
  ...CREDIT_EFFECTIVE_PLAN_SELECT,
  // ANY seat exempts: editors must stay in the guild to be paid.
  teamMemberships: { select: { id: true }, take: 1 },
  editorProfile: { select: { status: true } },
} as const;

export interface DiscordAccessUser extends CreditEffectivePlanUser, CreatorCapabilityUser {
  readonly adminCapabilities?: readonly string[] | null;
  readonly isCoachingAccount?: boolean | null;
  readonly teamMemberships?: readonly unknown[] | null;
  /** null = no profile. undefined = not selected, which keeps. */
  readonly editorProfile?: { readonly status: string } | null;
}

/**
 * True iff this linked user LOSES Discord access: a creator-capable plain user
 * (no admin role or capability, not a coach, no team seat, not an editor
 * applicant, no `sub_` subscription) whose EFFECTIVE plan is FREE. Never the
 * stored column: signups and live trialists are stored FREE, and an expired
 * trialist can stay stored MAX.
 */
export function losesDiscordAccess(user: DiscordAccessUser | null | undefined, now: Date = new Date()): boolean {
  if (!user || !isCreatorCapable(user)) return false;
  if (user.adminRole !== "USER") return false;
  if (!Array.isArray(user.adminCapabilities) || user.adminCapabilities.length > 0) return false;
  if (user.isCoachingAccount !== false) return false;
  if (!Array.isArray(user.teamMemberships) || user.teamMemberships.length > 0) return false;
  if (user.editorProfile === undefined || (user.editorProfile && EDITOR_APPLICANT_STATUSES.has(user.editorProfile.status))) return false;
  if (typeof user.stripeSubscriptionId === "string" && user.stripeSubscriptionId.startsWith("sub_")) return false;
  return resolveEffectivePlan(user, now) === "FREE";
}

/**
 * Batch read: `discordUserId -> userId` for every linked id that loses access.
 * A failed read returns NULL (unknown): nobody is removed on a DB blip, and the
 * caller withholds the linked members from provisioning instead.
 */
export async function loadDiscordAccessRevocations(
  discordUserIds: readonly string[],
  now: Date = new Date(),
): Promise<ReadonlyMap<string, string> | null> {
  const out = new Map<string, string>();
  if (discordUserIds.length === 0) return out;
  try {
    const users = await prisma.user.findMany({
      where: { discordUserId: { in: [...discordUserIds] } },
      select: DISCORD_ACCESS_USER_SELECT,
    });
    for (const user of users) {
      if (user.discordUserId && losesDiscordAccess(user, now)) out.set(user.discordUserId, user.id);
    }
  } catch {
    console.warn("[discord/provisioning] free-tier access lookup failed; removing nobody this tick");
    return null;
  }
  return out;
}

/**
 * The access lookup failed, so who is free is unknown. Fail closed: withhold every
 * LINKED member from new rooms and the creator role this tick. A lighter id-only
 * read finds them; if that fails too, linked and unlinked cannot be told apart and
 * every listed member is withheld.
 */
async function linkedDiscordIdsOrAll(discordUserIds: readonly string[]): Promise<readonly string[]> {
  try {
    const rows = await prisma.user.findMany({ where: { discordUserId: { in: [...discordUserIds] } }, select: { discordUserId: true } });
    return rows.flatMap((r) => (r.discordUserId ? [r.discordUserId] : []));
  } catch {
    return discordUserIds;
  }
}

export type RevocationOutcome = "removed" | "would_remove" | "kept";

/**
 * Remove ONE member if, re-read under the identity lock with the User row
 * locked, they still lose access and Discord still shows them unprotected.
 * The row lock makes an upgrade wait for the kick instead of racing it.
 * Only ever acts in DISCORD_COMMUNITY_GUILD_ID. Their channels are kept.
 */
export async function removeIfStillFreeTier(
  config: DiscordProvisioningConfig,
  discordUserId: string,
  now: Date = new Date(),
  options: { dryRun?: boolean } = {},
): Promise<DiscordResult<{ outcome: RevocationOutcome; userId: string | null }>> {
  const community = getDiscordMembershipConfig();
  if (!community.configured || community.value.guildId !== config.guildId) {
    return { ok: true, value: { outcome: "kept", userId: null } };
  }
  try {
    return await withDiscordIdentityLock(discordUserId, () => prisma.$transaction(async (tx) => withDiscordRequestDeadline(10_000, async () => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
      const user = await tx.user.findFirst({ where: { discordUserId }, select: DISCORD_ACCESS_USER_SELECT });
      const userId = user?.id ?? null;
      if (!user || !locked.some((row) => row.id === user.id) || !losesDiscordAccess(user, now)) {
        return { ok: true as const, value: { outcome: "kept" as const, userId } };
      }
      // Own reads, not confirmedUnprotectedMember: that helper folds a failed read and a
      // protected member into the same null. A failed read is UNKNOWN (withheld by the
      // caller); only a departed or protected member is a real "kept".
      const [member, roles, guild] = await Promise.all([
        fetchGuildMember(config.botToken, config.guildId, discordUserId),
        fetchGuildRoles(config.botToken, config.guildId),
        fetchGuild(config.botToken, config.guildId),
      ]);
      for (const read of [member, roles, guild]) if (!read.ok && read.failure.kind === "rate_limited") return { ok: false as const, failure: read.failure };
      // A 401/403 on a READ is the same token/permission problem as one on the DELETE: surface it as auth-blocked.
      for (const read of [member, roles, guild]) {
        if (!read.ok && (read.failure.kind === "unauthorized" || read.failure.kind === "forbidden")) return { ok: false as const, failure: read.failure };
      }
      if (!member.ok && member.failure.kind === "not_found") return { ok: true as const, value: { outcome: "kept" as const, userId } };
      if (!member.ok || !roles.ok || !guild.ok) {
        return { ok: false as const, failure: { kind: "unavailable" as const, message: "Free-tier removal could not read the member's current Discord state; retrying later." } };
      }
      if (isProtectedGuildMember(config, member.value, discordUserId, roles.value, guild.value.owner_id)) {
        return { ok: true as const, value: { outcome: "kept" as const, userId } };
      }
      if (options.dryRun) return { ok: true as const, value: { outcome: "would_remove" as const, userId } };
      const removed = await removeGuildMember(config.botToken, config.guildId, discordUserId);
      return removed.ok ? { ok: true as const, value: { outcome: "removed" as const, userId } } : removed;
    }), { timeout: 15000, maxWait: 2000 }));
  } catch {
    return { ok: false, failure: { kind: "unavailable", message: "Free-tier removal could not confirm current access; retrying later." } };
  }
}

// ponytail: per-process memory of when each member's attempt last failed; resets on worker
// restart, which only costs one tick of the listing order.
const FAILED_AT = new Map<string, number>();
let failedClock = 0;
/** Test hook: forget which members failed. */
export function resetFreeTierRevokeMemory(): void { FAILED_AT.clear(); failedClock = 0; }

export interface FreeTierRevocationPass {
  /** Members actually removed from the guild this tick. */
  readonly removed: number;
  /** Members provisioning must skip this tick: no rooms, no role, then a kick. */
  readonly withheld: ReadonlySet<string>;
  /** Set when Discord rate limited us; the caller persists the deadline and ends the tick. */
  readonly rateLimited?: Extract<DiscordFailure, { kind: "rate_limited" }>;
  /** Set when Discord answered 401/403 to a removal or its reads: the bot cannot kick. Never set for other failures. */
  readonly authBlocked?: "unauthorized" | "forbidden";
  /** How many members hit that 401/403 this tick. Set with authBlocked. */
  readonly authBlockedCount?: number;
}

/**
 * One removal pass over a COMPLETE member listing (the caller guarantees it).
 * Unlinked and protected members are never candidates. At most
 * MAX_REVOCATIONS_PER_TICK attempts; a failure skips that member only. Dry-run
 * logs and changes nothing, so it withholds nothing either. A failed access
 * lookup withholds every linked member (fail closed) and removes nobody.
 */
export async function revokeFreeTierMembers(
  config: DiscordProvisioningConfig,
  members: readonly DiscordGuildMember[],
  now: Date,
  mode: "enforce" | "dry-run",
): Promise<FreeTierRevocationPass> {
  const withheld = new Set<string>();
  const humans = members.filter((m) => typeof m.user?.id === "string" && m.user.id.length > 0 && m.user.bot !== true);
  const humanIds = humans.map((m) => m.user!.id!);
  const linked = await loadDiscordAccessRevocations(humanIds, now);
  if (linked === null) {
    if (mode === "enforce") {
      const ids = await linkedDiscordIdsOrAll(humanIds);
      for (const id of ids) withheld.add(id);
      console.warn(`[discord/provisioning] withholding ${ids.length} linked member(s) from provisioning this tick: free-tier status unknown`);
    }
    return { removed: 0, withheld };
  }
  if (linked.size === 0) return { removed: 0, withheld };
  const withholdAll = () => { if (mode === "enforce") for (const id of linked.keys()) withheld.add(id); };

  // One read of the guild's owner and roles for the whole tick, so a member
  // protected on Discord's side never costs an attempt.
  const [roles, guild] = await Promise.all([fetchGuildRoles(config.botToken, config.guildId), fetchGuild(config.botToken, config.guildId)]);
  for (const read of [roles, guild]) {
    if (!read.ok && read.failure.kind === "rate_limited") return { removed: 0, withheld, rateLimited: read.failure };
  }
  if (!roles.ok || !guild.ok) {
    console.warn("[discord/provisioning] could not read the guild's roles or owner; removing nobody this tick");
    // Protection is unknown, so any linked free member might be in the remove set:
    // no rooms or creator role for them this tick (sweep rule 3).
    withholdAll();
    return { removed: 0, withheld };
  }
  // Least-recently-failed first (never = -1, ties keep listing order), so members whose
  // attempt fails (role above the bot, a 5xx every tick) rotate to the back and cannot
  // starve those behind them.
  const candidates = humans.filter((m) => linked.has(m.user!.id!) &&
    !isProtectedGuildMember(config, m, m.user!.id!, roles.value, guild.value.owner_id))
    .sort((a, b) => (FAILED_AT.get(a.user!.id!) ?? -1) - (FAILED_AT.get(b.user!.id!) ?? -1));
  const candidateIds = new Set(candidates.map((m) => m.user!.id!));
  for (const k of FAILED_AT.keys()) if (!candidateIds.has(k)) FAILED_AT.delete(k);

  let removed = 0;
  let attempts = 0;
  let authBlocked: "unauthorized" | "forbidden" | undefined;
  let authBlockedCount = 0;
  for (const member of candidates) {
    const discordUserId = member.user!.id!;
    if (attempts >= MAX_REVOCATIONS_PER_TICK) {
      if (mode === "enforce") withheld.add(discordUserId);
      continue;
    }
    attempts++;
    const result = await removeIfStillFreeTier(config, discordUserId, now, { dryRun: mode === "dry-run" });
    if (!result.ok) {
      if (mode === "enforce") withheld.add(discordUserId);
      FAILED_AT.set(discordUserId, ++failedClock);
      if (result.failure.kind === "rate_limited") return { removed, withheld, rateLimited: result.failure };
      if (result.failure.kind === "unauthorized" || result.failure.kind === "forbidden") {
        console.error(
          `[discord/provisioning] could not remove free-tier member ${discordUserId} (${result.failure.kind}). The bot needs ` +
            "Kick Members, and its role must sit ABOVE the member's highest role. Skipping this member; the rest of the tick continues.",
        );
        authBlocked = result.failure.kind;
        authBlockedCount++;
      } else {
        console.warn(`[discord/provisioning] could not remove member ${discordUserId}: ${result.failure.kind}; retrying next tick`);
      }
      continue;
    }
    const { outcome, userId } = result.value;
    if (outcome === "removed") {
      removed++;
      withheld.add(discordUserId);
      console.log(`[discord/provisioning] removed member ${discordUserId} (user ${userId}) from the community guild: free tier or expired trial`);
    } else if (outcome === "would_remove") {
      console.log(`[discord/provisioning] dry-run: would remove member ${discordUserId} (user ${userId}) from the community guild`);
    }
  }
  return { removed, withheld, ...(authBlocked ? { authBlocked, authBlockedCount } : {}) };
}
