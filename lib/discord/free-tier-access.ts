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
 * A second rule rides the same machinery: after the link deadline, a plain
 * member whose Discord id is on no Ripple User is removed too
 * (lib/discord/unlinked-deadline.ts). Free tier goes first and both share one
 * per-tick budget.
 *
 * Fail direction everywhere: unknown means KEEP. A failed read, a missing
 * field or a protected member is never removed. An unlinked member is removed
 * only by the deadline rule.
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
import {
  discordCreatorRoleId,
  getDiscordMembershipConfig,
  type DiscordProvisioningConfig,
} from "./community-config";
import { isProtectedGuildMember } from "./editing-entitlement";
import { discordLinkDeadline, isPlainCommunityMember, isUnlinkedRemovalShape, unlinkedDeadlinePassed } from "./unlinked-deadline";
import {
  fetchGuild,
  fetchGuildMember,
  fetchGuildRoles,
  removeGuildMember,
  type DiscordFailure,
  type DiscordGuildMember,
  type DiscordResult,
} from "./rest";

/**
 * Removal attempts per tick, SHARED by the free-tier and unlinked passes (free
 * tier first). Any failed attempt rotates that member to the back of its pass
 * (see RemovalKind.failedAt). A kick shares the bucket the membership check uses.
 */
export const MAX_REVOCATIONS_PER_TICK = 10;

/** Shown in the server's audit log on an unlinked removal. */
export const UNLINKED_AUDIT_LOG_REASON = "Ripple: Discord not linked to a Ripple account by the deadline";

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
 * True iff this user is a CREATOR CUSTOMER in their own right: creator-capable
 * and paying (`sub_`) or on a live trial. The role reconciler asks this of a
 * seated EDITOR: an editor who is also a creator customer holds BOTH Discord
 * roles (owner 2026-10-17, for an editor who is also a UGC creator: "I want
 * both of em"). Effective plan, never the stored column, as above.
 */
export function isCreatorCustomer(user: DiscordAccessUser | null | undefined, now: Date = new Date()): boolean {
  if (!user || !isCreatorCapable(user)) return false;
  if (typeof user.stripeSubscriptionId === "string" && user.stripeSubscriptionId.startsWith("sub_")) return true;
  return resolveEffectivePlan(user, now) !== "FREE";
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

export type RevocationOutcome = "removed" | "would_remove" | "kept";
type RemovalResult = DiscordResult<{ outcome: RevocationOutcome; userId: string | null }>;
const kept = (userId: string | null): RemovalResult => ({ ok: true, value: { outcome: "kept", userId } });

/**
 * Fresh member, guild roles and owner. null = departed (404) or protected,
 * which keeps. A failed read is `unavailable` (UNKNOWN: the caller withholds),
 * a 429 comes back as is so the caller backs off, and a 401/403 comes back as is
 * so the caller reports it as auth-blocked, same as one on the DELETE.
 */
async function liveUnprotectedMember(
  config: DiscordProvisioningConfig,
  discordUserId: string,
  what: string,
): Promise<DiscordResult<DiscordGuildMember | null>> {
  const [member, roles, guild] = await Promise.all([
    fetchGuildMember(config.botToken, config.guildId, discordUserId),
    fetchGuildRoles(config.botToken, config.guildId),
    fetchGuild(config.botToken, config.guildId),
  ]);
  for (const read of [member, roles, guild]) if (!read.ok && read.failure.kind === "rate_limited") return { ok: false, failure: read.failure };
  for (const read of [member, roles, guild]) {
    if (!read.ok && (read.failure.kind === "unauthorized" || read.failure.kind === "forbidden")) return { ok: false, failure: read.failure };
  }
  if (!member.ok && member.failure.kind === "not_found") return { ok: true, value: null };
  if (!member.ok || !roles.ok || !guild.ok) {
    return { ok: false, failure: { kind: "unavailable", message: `${what} could not read the member's current Discord state; retrying later.` } };
  }
  return { ok: true, value: isProtectedGuildMember(config, member.value, discordUserId, roles.value, guild.value.owner_id) ? null : member.value };
}

/** Only ever acts in DISCORD_COMMUNITY_GUILD_ID. */
function isCommunityGuild(config: DiscordProvisioningConfig): boolean {
  const community = getDiscordMembershipConfig();
  return community.configured && community.value.guildId === config.guildId;
}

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
): Promise<RemovalResult> {
  if (!isCommunityGuild(config)) return kept(null);
  const attempt = { deleteSent: false, userId: null as string | null };
  try {
    return await withDiscordIdentityLock(discordUserId, () => prisma.$transaction(async (tx) => withDiscordRequestDeadline(10_000, async (): Promise<RemovalResult> => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
      const user = await tx.user.findFirst({ where: { discordUserId }, select: DISCORD_ACCESS_USER_SELECT });
      const userId = user?.id ?? null;
      attempt.userId = userId;
      if (!user || !locked.some((row) => row.id === user.id) || !losesDiscordAccess(user, now)) return kept(userId);
      const live = await liveUnprotectedMember(config, discordUserId, "Free-tier removal");
      if (!live.ok) return live;
      // Same plain-member rule as the unlinked pass, on the LIVE roles: a role
      // granted since the listing (Plug, Coaching, Brand, ...) keeps.
      if (!live.value || !isPlainCommunityMember(live.value, discordCreatorRoleId())) return kept(userId);
      if (options.dryRun) return { ok: true, value: { outcome: "would_remove", userId } };
      attempt.deleteSent = true;
      const removed = await removeGuildMember(config.botToken, config.guildId, discordUserId);
      return removed.ok ? { ok: true, value: { outcome: "removed", userId } } : removed;
    }), { timeout: 15000, maxWait: 2000 }));
  } catch {
    logUnknownRemoval("free-tier", discordUserId, attempt);
    return { ok: false, failure: { kind: "unavailable", message: "Free-tier removal could not confirm current access; retrying later." } };
  }
}

/**
 * Remove ONE unlinked member if, re-read under the identity lock, the deadline
 * has passed, no Ripple User holds the id, and Discord still shows a plain,
 * unprotected member past the 24h grace. The OAuth link callback writes the
 * link under the same lock, so a link that lands first is seen here and keeps.
 */
export async function removeIfStillUnlinked(
  config: DiscordProvisioningConfig,
  discordUserId: string,
  now: Date = new Date(),
  options: { dryRun?: boolean } = {},
): Promise<RemovalResult> {
  if (!isCommunityGuild(config) || !unlinkedDeadlinePassed(now)) return kept(null);
  const attempt = { deleteSent: false, userId: null as string | null };
  try {
    return await withDiscordIdentityLock(discordUserId, () => withDiscordRequestDeadline(10_000, async (): Promise<RemovalResult> => {
      const user = await prisma.user.findUnique({ where: { discordUserId }, select: { id: true } });
      if (user) return kept(user.id);
      const live = await liveUnprotectedMember(config, discordUserId, "Unlinked removal");
      if (!live.ok) return live;
      if (!live.value || !isUnlinkedRemovalShape(live.value, discordCreatorRoleId(), now)) return kept(null);
      if (options.dryRun) return { ok: true, value: { outcome: "would_remove", userId: null } };
      attempt.deleteSent = true;
      const removed = await removeGuildMember(config.botToken, config.guildId, discordUserId, UNLINKED_AUDIT_LOG_REASON);
      return removed.ok ? { ok: true, value: { outcome: "removed", userId: null } } : removed;
    }));
  } catch {
    logUnknownRemoval("unlinked", discordUserId, attempt);
    return { ok: false, failure: { kind: "unavailable", message: "Unlinked removal could not confirm the member is still unlinked; retrying later." } };
  }
}

/**
 * The DELETE went out, then the lock, transaction or deadline threw: the kick may
 * have landed. Still classified `unavailable`, but the audit trail gets one line.
 */
function logUnknownRemoval(label: string, discordUserId: string, attempt: { deleteSent: boolean; userId: string | null }): void {
  if (!attempt.deleteSent) return;
  console.error(
    `[discord/provisioning] ${label} member ${discordUserId} (${attempt.userId ? `user ${attempt.userId}` : "no Ripple user"}): ` +
      "removal attempted, result unknown",
  );
}

// ponytail: per-process memory of when each member was last TRIED without being removed
// (any failure, or a dry-run would_remove); resets on worker restart, which only costs one
// tick of the listing order. One map per pass, so one pass's pruning never forgets the
// other's; one shared clock.
interface RemovalKind {
  readonly label: "free-tier" | "unlinked";
  readonly why: string;
  readonly failedAt: Map<string, number>;
  readonly remove: typeof removeIfStillFreeTier;
}
const FREE_TIER: RemovalKind = { label: "free-tier", why: "free tier or expired trial", failedAt: new Map(), remove: removeIfStillFreeTier };
const UNLINKED: RemovalKind = { label: "unlinked", why: "Discord not linked to a Ripple account by the deadline", failedAt: new Map(), remove: removeIfStillUnlinked };
let failedClock = 0;
/** Test hook: forget which members failed. */
export function resetFreeTierRevokeMemory(): void { FREE_TIER.failedAt.clear(); UNLINKED.failedAt.clear(); failedClock = 0; }

export interface FreeTierRevocationPass {
  /** Members actually removed from the guild this tick. */
  readonly removed: number;
  /** Removal attempts this pass spent from the shared per-tick budget. */
  readonly attempts: number;
  /** Members provisioning must skip this tick: no rooms, no role, then a kick. */
  readonly withheld: ReadonlySet<string>;
  /** Set when Discord rate limited us; the caller persists the deadline and ends the tick. */
  readonly rateLimited?: Extract<DiscordFailure, { kind: "rate_limited" }>;
  /** Set when Discord answered 401/403 to a removal or its reads: the bot cannot kick. Never set for other failures. */
  readonly authBlocked?: "unauthorized" | "forbidden";
  /** How many members hit that 401/403 this pass. Set with authBlocked. */
  readonly authBlockedCount?: number;
}

const emptyPass = (): FreeTierRevocationPass => ({ removed: 0, attempts: 0, withheld: new Set<string>() });
const humanMembers = (members: readonly DiscordGuildMember[]) =>
  members.filter((m) => typeof m.user?.id === "string" && m.user.id.length > 0 && m.user.bot !== true);

/**
 * One removal pass over `targets` (ids the caller has already judged). At most
 * `budget` attempts; any failure skips that member only and rotates it to the
 * back. Dry-run logs and changes nothing, so it withholds nothing either.
 */
async function runRemovalPass(
  config: DiscordProvisioningConfig,
  humans: readonly DiscordGuildMember[],
  targets: ReadonlySet<string>,
  now: Date,
  mode: "enforce" | "dry-run",
  budget: number,
  kind: RemovalKind,
): Promise<FreeTierRevocationPass> {
  const withheld = new Set<string>();
  const withholdAll = () => { if (mode === "enforce") for (const id of targets) withheld.add(id); };
  if (budget <= 0) {
    // No attempt to spend, so no guild reads: every target waits for the next tick,
    // with no rooms or creator role meanwhile (targets are plain members, never staff).
    withholdAll();
    return { removed: 0, attempts: 0, withheld };
  }

  // One read of the guild's owner and roles for the whole pass, so a member
  // protected on Discord's side never costs an attempt.
  const [roles, guild] = await Promise.all([fetchGuildRoles(config.botToken, config.guildId), fetchGuild(config.botToken, config.guildId)]);
  for (const read of [roles, guild]) {
    if (!read.ok && read.failure.kind === "rate_limited") return { removed: 0, attempts: 0, withheld, rateLimited: read.failure };
  }
  if (!roles.ok || !guild.ok) {
    console.warn("[discord/provisioning] could not read the guild's roles or owner; removing nobody this tick");
    // Protection is unknown, so any target might be in the remove set:
    // no rooms or creator role for them this tick (sweep rule 3).
    withholdAll();
    return { removed: 0, attempts: 0, withheld };
  }
  // Least-recently-failed first (never = -1, ties keep listing order), so members whose
  // attempt fails (role above the bot, a 5xx every tick) rotate to the back and cannot
  // starve those behind them.
  const failedAt = kind.failedAt;
  const candidates = humans.filter((m) => targets.has(m.user!.id!) &&
    !isProtectedGuildMember(config, m, m.user!.id!, roles.value, guild.value.owner_id))
    .sort((a, b) => (failedAt.get(a.user!.id!) ?? -1) - (failedAt.get(b.user!.id!) ?? -1));
  const candidateIds = new Set(candidates.map((m) => m.user!.id!));
  for (const k of failedAt.keys()) if (!candidateIds.has(k)) failedAt.delete(k);

  let removed = 0;
  let attempts = 0;
  let authBlocked: "unauthorized" | "forbidden" | undefined;
  let authBlockedCount = 0;
  for (const member of candidates) {
    const discordUserId = member.user!.id!;
    if (attempts >= budget) {
      if (mode === "enforce") withheld.add(discordUserId);
      continue;
    }
    attempts++;
    const result = await kind.remove(config, discordUserId, now, { dryRun: mode === "dry-run" });
    if (!result.ok) {
      if (mode === "enforce") withheld.add(discordUserId);
      failedAt.set(discordUserId, ++failedClock);
      if (result.failure.kind === "rate_limited") return { removed, attempts, withheld, rateLimited: result.failure };
      if (result.failure.kind === "unauthorized" || result.failure.kind === "forbidden") {
        console.error(
          `[discord/provisioning] could not remove ${kind.label} member ${discordUserId} (${result.failure.kind}). The bot needs ` +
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
    const who = `member ${discordUserId} (${userId ? `user ${userId}` : "no Ripple user"})`;
    if (outcome === "removed") {
      removed++;
      withheld.add(discordUserId);
      console.log(`[discord/provisioning] removed ${who} from the community guild: ${kind.why}`);
    } else if (outcome === "would_remove") {
      // Dry-run rotates too, so successive ticks cover every candidate.
      failedAt.set(discordUserId, ++failedClock);
      console.log(`[discord/provisioning] dry-run: would remove ${who} from the community guild: ${kind.why}`);
    }
  }
  return { removed, attempts, withheld, ...(authBlocked ? { authBlocked, authBlockedCount } : {}) };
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

/**
 * Free-tier pass over a COMPLETE member listing (the caller guarantees it).
 * Unlinked and protected members are never candidates. A failed access lookup
 * withholds every linked member (fail closed) and removes nobody.
 */
export async function revokeFreeTierMembers(
  config: DiscordProvisioningConfig,
  members: readonly DiscordGuildMember[],
  now: Date,
  mode: "enforce" | "dry-run",
  budget: number = MAX_REVOCATIONS_PER_TICK,
): Promise<FreeTierRevocationPass> {
  const humans = humanMembers(members);
  const humanIds = humans.map((m) => m.user!.id!);
  const linked = await loadDiscordAccessRevocations(humanIds, now);
  if (linked === null) {
    const pass = emptyPass();
    if (mode === "enforce") {
      const ids = await linkedDiscordIdsOrAll(humanIds);
      for (const id of ids) (pass.withheld as Set<string>).add(id);
      console.warn(`[discord/provisioning] withholding ${ids.length} linked member(s) from provisioning this tick: free-tier status unknown`);
    }
    return pass;
  }
  if (linked.size === 0) return emptyPass();
  // Only PLAIN members (no roles, or only the creator role): a free account holding
  // Plug, Coaching, Brand or any staff role keeps (same rule as the unlinked pass).
  const creatorRoleId = discordCreatorRoleId();
  const targets = new Set(humans.filter((m) => linked.has(m.user!.id!) && isPlainCommunityMember(m, creatorRoleId)).map((m) => m.user!.id!));
  if (targets.size === 0) return emptyPass();
  return runRemovalPass(config, humans, targets, now, mode, budget, FREE_TIER);
}

/** Every listed id a Ripple User holds, or null when the read failed (null removes nobody and withholds the candidates). */
async function loadLinkedDiscordIds(discordUserIds: readonly string[]): Promise<ReadonlySet<string> | null> {
  try {
    const users = await prisma.user.findMany({
      where: { discordUserId: { in: [...discordUserIds] } },
      select: { discordUserId: true },
    });
    return new Set(users.flatMap((u) => (u.discordUserId ? [u.discordUserId] : [])));
  } catch {
    console.warn("[discord/provisioning] linked-account lookup failed; removing no unlinked members this tick");
    return null;
  }
}

/**
 * Unlinked pass over a COMPLETE member listing, run AFTER the free-tier pass
 * with what is left of the shared budget. Nothing happens before the deadline.
 * Candidates: plain members (no roles or only the creator role) past the 24h
 * join grace whose id is on no Ripple User.
 */
export async function revokeUnlinkedMembers(
  config: DiscordProvisioningConfig,
  members: readonly DiscordGuildMember[],
  now: Date,
  mode: "enforce" | "dry-run",
  budget: number = MAX_REVOCATIONS_PER_TICK,
): Promise<FreeTierRevocationPass> {
  const deadline = discordLinkDeadline();
  if (!deadline) {
    console.warn(
      "[discord/provisioning] DISCORD_LINK_DEADLINE is not an ISO instant with a zone (example: 2026-10-16T04:00:00Z); " +
        "removing no unlinked members",
    );
    return emptyPass();
  }
  if (!unlinkedDeadlinePassed(now, deadline)) return emptyPass();
  const creatorRoleId = discordCreatorRoleId();
  const humans = humanMembers(members);
  const shaped = humans.filter((m) => isUnlinkedRemovalShape(m, creatorRoleId, now)).map((m) => m.user!.id!);
  if (shaped.length === 0) return emptyPass();
  const linked = await loadLinkedDiscordIds(shaped);
  if (!linked) {
    // Undecided candidates get no room or creator role this tick (fail closed, as the free-tier pass).
    const pass = emptyPass();
    if (mode === "enforce") for (const id of shaped) (pass.withheld as Set<string>).add(id);
    return pass;
  }
  const targets = new Set(shaped.filter((id) => !linked.has(id)));
  if (targets.size === 0) return emptyPass();
  return runRemovalPass(config, humans, targets, now, mode, budget, UNLINKED);
}
