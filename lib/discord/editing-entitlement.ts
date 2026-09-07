import { isCreatorCapable } from "@/lib/creator/capability";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
import { deleteChannel, fetchChannel, type DiscordResult } from "./rest";
import { resolveChannelCategoryIds, type DiscordProvisioningConfig } from "./community-config";
import { prisma } from "@/lib/prisma";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  communityWindDownPending,
  hasCatalystMembership,
  resolveEffectivePlan,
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
      },
    });
    const eligible = new Set<string>();
    for (const user of users) {
      if (!isCreatorCapable(user)) continue;
      const plan = resolveEffectivePlan(user, now);
      if (plan !== "PRO" && plan !== "MAX") continue;
      if (!isCreatorRolloutTrialActive(user, now) && communityWindDownPending(user, now) && await hasCatalystMembership(user.id)) continue;
      if (user.discordUserId) eligible.add(user.discordUserId);
    }
    return eligible;
  } catch {
    console.warn("[discord/provisioning] editing entitlement lookup failed; skipping new client editing rooms this tick");
    return new Set();
  }
}

/** Candidates only: deletion still re-reads under a row lock. Unknown means keep. */
export async function loadConfirmedLiteDiscordIds(discordUserIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (!discordUserIds.length) return new Set();
  try {
    const users = await prisma.user.findMany({
      where: { discordUserId: { in: [...discordUserIds] }, plan: "LITE", trialDecisionMade: true },
      select: { discordUserId: true, creatorTrialOfferAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT },
    });
    return new Set(users.filter((u) => u.plan === "LITE" && u.trialDecisionMade &&
      resolveEffectivePlan(u, new Date()) === "LITE" &&
      !(u.creatorTrialOfferAt && !u.creatorTrialAcceptedAt && !u.creatorTrialCompletedAt)).flatMap((u) => u.discordUserId ? [u.discordUserId] : []));
  } catch { return new Set(); }
}

/** Delete ONLY a confirmed Lite creator's client room. The User lock serializes
 * the entitlement check with upgrades; the provision lock serializes retries.
 * A failed Discord request leaves the ID for retry. A delete followed by a DB
 * failure is recovered via Discord 404 on the next attempt. Never infer Lite
 * from a missing user, a failed lookup, or Catalyst's temporary override.
 */
export async function removeConfirmedLiteEditingChannel(
  config: DiscordProvisioningConfig,
  discordUserId: string,
  rowId: string,
  channelId: string,
): Promise<DiscordResult<boolean>> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
      const user = await tx.user.findFirst({
        where: { discordUserId },
        select: { id: true, role: true, isCreatorEnabled: true, creatorTrialOfferAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT, planExpiresAt: true, isCoachingAccount: true },
      });
      if (!user || !isCreatorCapable(user) || user.plan !== "LITE" || !user.trialDecisionMade ||
          (user.creatorTrialOfferAt && !user.creatorTrialAcceptedAt && !user.creatorTrialCompletedAt) ||
          resolveEffectivePlan(user, new Date()) !== "LITE") return { ok: true, value: false };
      // Lock all existing memberships before the fresh staff check. The User
      // lock also prevents a new membership FK from being inserted mid-delete.
      await tx.$queryRaw`SELECT "id" FROM "BrandTeamMember" WHERE "userId" = ${user.id} FOR UPDATE`;
      const staff = await tx.brandTeamMember.findFirst({
        where: { userId: user.id, role: { in: [...EDITOR_STAFF_ROLES] } },
        select: { id: true },
      });
      if (staff) return { ok: true, value: false };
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
        const owned = room.permission_overwrites?.some((o) => o.type === 1 && o.id === discordUserId);
        if (room.id !== channelId || room.guild_id !== config.guildId || room.type !== 0 || !owned ||
            !room.parent_id || !resolveChannelCategoryIds(config, "editing", false).includes(room.parent_id) ||
            resolveChannelCategoryIds(config, "editing", true).includes(room.parent_id) ||
            resolveChannelCategoryIds(config, "support", false).includes(room.parent_id)) {
          return { ok: true, value: false };
        }
        const removed = await deleteChannel(config.botToken, channelId);
        if (!removed.ok) return removed;
      }
      await tx.discordMemberProvision.updateMany({
        where: { id: rowId, guildId: config.guildId, discordUserId, editingChannelId: channelId },
        data: { editingChannelId: null },
      });
      return { ok: true, value: true };
    }, { timeout: 15000, maxWait: 2000 });
  } catch {
    return { ok: false, failure: { kind: "unavailable", message: "Client editing room cleanup could not confirm current entitlement; retrying later." } };
  }
}
