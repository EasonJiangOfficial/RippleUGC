import { isCreatorCapable } from "@/lib/creator/capability";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { isCreatorEditingEntitled } from "./creator-editing-plan";
import { deleteChannel, fetchChannel, fetchGuildMember, fetchGuildRoles, fetchGuild, putChannelRoleOverwrite, type DiscordChannel, type DiscordGuildMember, type DiscordResult, type DiscordRole } from "./rest";
import { staffRoleAllowlist } from "./commands/guild-org";
import { discordEditorRoleId, discordCreatorRoleId, resolveChannelCategoryIds, type DiscordProvisioningConfig } from "./community-config";
import { prisma } from "@/lib/prisma";
import { withDiscordIdentityLock, withDiscordRequestDeadline } from "./identity-lock";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
} from "@/lib/credits/effective-plan";

/** Pro/Max creator rooms only. Editor-to-admin rooms use a separate staff rule.
 * Read afresh each sweep so upgrades are picked up even after support completed.
 * A missing link or failed lookup must never create a client editing room.
 */
export async function loadEditingEligibleDiscordIds(
  discordUserIds: readonly string[],
  now: Date = new Date(),
): Promise<ReadonlySet<string>> {
  if (discordUserIds.length === 0) return new Set();
  try {
    const users = await prisma.user.findMany({
      where: { discordUserId: { in: [...discordUserIds] } },
      select: {
        id: true,
        role: true,
        isCreatorEnabled: true,
        discordUserId: true,
        ...CREDIT_EFFECTIVE_PLAN_SELECT,
        planExpiresAt: true,
        isCoachingAccount: true,
        stripePriceId: true,
      },
    });
    const eligible = new Set<string>();
    for (const user of users) {
      if (!isCreatorEditingEntitled(user, now)) continue;
      if (user.discordUserId) eligible.add(user.discordUserId);
    }
    return eligible;
  } catch {
    console.warn("[discord/provisioning] editing entitlement lookup failed; skipping new client editing rooms this tick");
    return new Set();
  }
}

/** Historical export name kept for callers. Only linked legacy creators are
 * candidates; deletion independently locks and checks their current entitlement. */
export async function loadConfirmedLiteDiscordIds(discordUserIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (!discordUserIds.length) return new Set();
  try {
    const users = await prisma.user.findMany({
      where: { discordUserId: { in: [...discordUserIds] } },
      select: { discordUserId: true, role: true, isCreatorEnabled: true, isCoachingAccount: true, stripePriceId: true, planExpiresAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT },
    });
    return new Set(discordUserIds.filter(id => {
      const u = users.find(user => user.discordUserId === id);
      return Boolean(u && u.plan !== "ADMIN" && !u.isCoachingAccount && isCreatorCapable(u) && !isCreatorEditingEntitled(u));
    }));
  } catch { return new Set(); }
}

function ownedCreatorRoom(config: DiscordProvisioningConfig, room: DiscordChannel, discordUserId: string, channelId: string): boolean {
  return room.id === channelId && room.guild_id === config.guildId && room.type === 0 &&
    Boolean(room.name?.startsWith("editing-") && room.name.endsWith(`-${discordUserId.slice(-4)}`)) &&
    Boolean(room.permission_overwrites?.some(o => o.type === 1 && o.id === discordUserId)) &&
    Boolean(room.parent_id && resolveChannelCategoryIds(config, "editing", false).includes(room.parent_id) &&
      !resolveChannelCategoryIds(config, "editing", true).includes(room.parent_id) &&
      !resolveChannelCategoryIds(config, "support", false).includes(room.parent_id));
}

/**
 * Discord-side protection, independent of Ripple's database: the guild owner,
 * DISCORD_OWNER_USER_ID, bots, staff roles (DISCORD_COMMUNITY_STAFF_ROLE_IDS and
 * DISCORD_STAFF_ROLE_IDS), the editor role, and any role with ADMINISTRATOR or
 * MANAGE_GUILD (0x8 | 0x20). Unknown owner or a garbled member protects.
 */
export function isProtectedGuildMember(
  config: DiscordProvisioningConfig,
  member: DiscordGuildMember,
  discordUserId: string,
  guildRoles: readonly DiscordRole[],
  guildOwnerId: string | undefined,
): boolean {
  const roleIds = member.roles;
  if (member.user?.id !== discordUserId || member.user?.bot || !Array.isArray(roleIds)) return true;
  if (!guildOwnerId || guildOwnerId === discordUserId || discordUserId === process.env.DISCORD_OWNER_USER_ID) return true;
  const protectedRoles = new Set<string | null>([...config.staffRoleIds, ...staffRoleAllowlist(), discordEditorRoleId(),
    ...guildRoles.filter(role => (BigInt(role.permissions ?? "0") & BigInt(40)) !== BigInt(0)).map(role => role.id)]);
  return roleIds.some(id => protectedRoles.has(id));
}

/** Live positive evidence that a member is unprotected: the fresh member, or
 * null to keep. Failed reads keep; a rate limit is returned so callers back off. */
export async function confirmedUnprotectedMember(config: DiscordProvisioningConfig, discordUserId: string): Promise<DiscordResult<DiscordGuildMember | null>> {
  const [member, roles, guild] = await Promise.all([fetchGuildMember(config.botToken, config.guildId, discordUserId), fetchGuildRoles(config.botToken, config.guildId), fetchGuild(config.botToken, config.guildId)]);
  for (const read of [member, roles, guild]) if (!read.ok && read.failure.kind === "rate_limited") return { ok: false, failure: read.failure };
  if (!member.ok || !roles.ok || !guild.ok) return { ok: true, value: null };
  return { ok: true, value: isProtectedGuildMember(config, member.value, discordUserId, roles.value, guild.value.owner_id) ? null : member.value };
}

/** Member identity is positive evidence; unknown, departed, staff and bot keep. */
async function confirmedCreatorMember(config: DiscordProvisioningConfig, discordUserId: string): Promise<boolean> {
  const live = await confirmedUnprotectedMember(config, discordUserId);
  const creatorRole = discordCreatorRoleId();
  return Boolean(live.ok && live.value && creatorRole && live.value.roles?.includes(creatorRole));
}

/** Delete only positively identified creator rooms without new paid/trial access.
 * Historical export name is retained for the existing provisioning contract.
 * The shared Discord identity lock also serializes an unlinked member against
 * a new OAuth link. The User lock protects entitlement changes for linked
 * members; the provision lock and compare-and-set protect reference retries.
 * A failed Discord request leaves the ID for retry. A delete followed by a DB
 * failure is recovered via Discord 404 on the next attempt. Linked members must
 * also pass live creator-role, category, channel-name and owner-overwrite checks;
 * missing or failed Discord identity means keep.
 */
export async function removeConfirmedLiteEditingChannel(
  config: DiscordProvisioningConfig,
  discordUserId: string,
  rowId: string,
  channelId: string,
  options: { dryRun?: boolean } = {},
): Promise<DiscordResult<boolean>> {
  try {
    return await withDiscordIdentityLock(discordUserId, () => prisma.$transaction(async (tx) => withDiscordRequestDeadline(10_000, async () => {
      const lockedUsers = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
      const user = await tx.user.findFirst({
        where: { discordUserId },
        select: { id: true, role: true, isCreatorEnabled: true, creatorTrialOfferAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT, planExpiresAt: true, isCoachingAccount: true, stripePriceId: true },
      });
      if (user && (!lockedUsers.some(row => row.id === user.id) || !isCreatorCapable(user) || user.plan === "ADMIN" || user.isCoachingAccount || isCreatorEditingEntitled(user))) return { ok: true, value: false };
      if (user) {
        await tx.$queryRaw`SELECT "id" FROM "BrandTeamMember" WHERE "userId" = ${user.id} FOR UPDATE`;
        const staff = await tx.brandTeamMember.findFirst({ where: { userId: user.id, role: { in: [...EDITOR_STAFF_ROLES] } }, select: { id: true } });
        if (staff) return { ok: true, value: false };
      }
      if (!(await confirmedCreatorMember(config, discordUserId))) return { ok: true, value: false };
      await tx.$queryRaw`SELECT "id" FROM "DiscordMemberProvision" WHERE "id" = ${rowId} FOR UPDATE`;
      const current = await tx.discordMemberProvision.findUnique({ where: { id: rowId } });
      if (!current || current.guildId !== config.guildId || current.discordUserId !== discordUserId ||
          current.editingChannelId !== channelId || current.supportChannelId === channelId) {
        return { ok: true, value: false };
      }
      const channel = await fetchChannel(config.botToken, channelId, AbortSignal.timeout(4000));
      if (!channel.ok && channel.failure.kind !== "not_found") return channel;
      if (channel.ok) {
        const room = channel.value;
        if (!ownedCreatorRoom(config, room, discordUserId, channelId)) return { ok: true, value: false };
        // Keep a final defensive read before deletion. The linked User row
        // remains locked, so upgrades and unlinking cannot commit mid-DELETE.
        const latest = await tx.user.findFirst({ where: { discordUserId }, select: { role: true, isCreatorEnabled: true, isCoachingAccount: true, stripePriceId: true, planExpiresAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT } });
        if (latest && (!isCreatorCapable(latest) || latest.plan === "ADMIN" || latest.isCoachingAccount || isCreatorEditingEntitled(latest))) return { ok: true, value: false };
        if (options.dryRun) return { ok: true, value: true };
        const removed = await deleteChannel(config.botToken, channelId);
        if (!removed.ok) return removed;
      }
      if (options.dryRun) return { ok: true, value: true };
      await tx.discordMemberProvision.updateMany({
        where: { id: rowId, guildId: config.guildId, discordUserId, editingChannelId: channelId },
        data: { editingChannelId: null },
      });
      return { ok: true, value: true };
    }), { timeout: 15000, maxWait: 2000 }));
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
    console.warn("[discord/provisioning] cleanup failed safely", /^[A-Z][0-9]{4}$/.test(code) ? code : "unknown");
    return { ok: false, failure: { kind: "unavailable", message: "Client editing room cleanup could not confirm current entitlement; retrying later." } };
  }
}


/** Add the Editor role only, merging its bits without replacing other overwrites. */
export async function ensureEligibleEditingRole(config: DiscordProvisioningConfig, discordUserId: string, channelId: string): Promise<DiscordResult<boolean>> {
  const roleId = discordEditorRoleId();
  if (!roleId || roleId === config.guildId) return { ok: true, value: false };
  try {
    return await withDiscordIdentityLock(discordUserId, () => prisma.$transaction(async tx => withDiscordRequestDeadline(10_000, async () => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "DiscordMemberProvision" WHERE "discordUserId" = ${discordUserId} AND "editingChannelId" = ${channelId} FOR UPDATE`;
    const user = await tx.user.findFirst({ where: { discordUserId }, select: { role: true, isCreatorEnabled: true, stripePriceId: true, planExpiresAt: true, isCoachingAccount: true, ...CREDIT_EFFECTIVE_PLAN_SELECT } });
    if (!isCreatorEditingEntitled(user)) return { ok: true, value: false };
    const room = await fetchChannel(config.botToken, channelId);
    if (!room.ok) return room;
    if (!ownedCreatorRoom(config, room.value, discordUserId, channelId)) return { ok: true, value: false };
    const existing = room.value.permission_overwrites?.find(o => o.type === 0 && o.id === roleId);
    const needed = BigInt(1024) | BigInt(2048) | BigInt(65536); // ViewChannel, SendMessages, ReadMessageHistory.
    const allow = BigInt(existing?.allow ?? "0") | needed;
    const deny = BigInt(existing?.deny ?? "0") & ~needed;
    if (existing && allow.toString() === existing.allow && deny.toString() === existing.deny) return { ok: true, value: false };
    const result = await putChannelRoleOverwrite(config.botToken, channelId, roleId, allow.toString(), deny.toString());
    return result.ok ? { ok: true, value: true } : result;
    }), { timeout: 15000, maxWait: 2000 }));
  } catch { return { ok: false, failure: { kind: "unavailable", message: "Editor role access could not be confirmed." } }; }
}
