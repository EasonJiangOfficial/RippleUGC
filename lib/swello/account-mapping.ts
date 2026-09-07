import { Prisma, type Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { swelloCreatorsSchema, type SwelloCreators } from "./types";

export class SwelloMappingRefusal extends Error {
  constructor(readonly reason: "INVALID_REMOTE_ID" | "REMOTE_CREATOR_MISSING" | "CAMPAIGN_UNAVAILABLE" | "MAPPING_CONFLICT") {
    super(`Swello mapping refused: ${reason}`);
  }
}
const validId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647;

/** Called only behind requireAdmin("boosted-accounts.attach"). The operator
 * explicitly supplies BOTH Ripple IDs and the remote creator ID. API names are
 * display data, never a join key. A binding cannot be reassigned by a retry. */
export async function verifySwelloCreatorMapping(input: {
  remoteCreatorId: number; creatorUserId: string; campaignId: string; adminUserId: string;
}, remote: SwelloCreators) {
  if (!validId(input.remoteCreatorId)) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
  const snapshot = swelloCreatorsSchema.parse(remote);
  if (!snapshot.data.creators.some(c => c.id === input.remoteCreatorId)) throw new SwelloMappingRefusal("REMOTE_CREATOR_MISSING");
  return prisma.$transaction(async tx => {
    const campaign = await tx.campaign.findUnique({ where: { id: input.campaignId }, select: {
      id: true, userId: true, fulfilment: true, archivedAt: true, masterCampaignId: true,
      user: { select: { role: true, isCreatorEnabled: true } },
    } });
    if (!campaign || campaign.userId !== input.creatorUserId || campaign.fulfilment !== "BOOSTED" ||
        campaign.archivedAt || !isCreatorCapable(campaign.user)) throw new SwelloMappingRefusal("CAMPAIGN_UNAVAILABLE");
    const existing = await tx.swelloCreatorMapping.findFirst({ where: { OR: [
      { remoteCreatorId: input.remoteCreatorId }, { campaignId: input.campaignId },
    ] } });
    if (existing) {
      if (existing.remoteCreatorId !== input.remoteCreatorId || existing.campaignId !== input.campaignId ||
          existing.creatorUserId !== input.creatorUserId || existing.revokedAt) throw new SwelloMappingRefusal("MAPPING_CONFLICT");
      return existing;
    }
    return tx.swelloCreatorMapping.create({ data: {
      remoteCreatorId: input.remoteCreatorId, creatorUserId: input.creatorUserId,
      campaignId: input.campaignId, verifiedByUserId: input.adminUserId,
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export type SwelloImportOutcome = "created" | "updated" | "mapping_changed" | "campaign_unavailable" |
  "identity_conflict" | "disconnected" | "slot_taken" | "invalid_remote_id";

/** One full, validated creator snapshot. Callers must not manufacture a snapshot
 * from partial pages. Missing remote accounts are not a local disconnect signal.
 * Each import rechecks the verified mapping and campaign in its write transaction. */
export async function syncVerifiedSwelloAccounts(remote: SwelloCreators, now = new Date(), budget = { maxAccounts: 100, maxDurationMs: 120_000 }) {
  if (!Number.isInteger(budget.maxAccounts) || budget.maxAccounts < 1 || budget.maxAccounts > 100 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 120_000) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
  const deadline = Date.now() + budget.maxDurationMs;
  let accountsProcessed = 0;
  const snapshot = swelloCreatorsSchema.parse(remote);
  const mappings = await prisma.swelloCreatorMapping.findMany({ where: { revokedAt: null }, orderBy: [{ lastSyncedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 50 });
  const counts: Partial<Record<SwelloImportOutcome, number>> = {};
  for (const mapping of mappings) {
    if (Date.now() >= deadline) return { counts, capped: true };
    const creator = snapshot.data.creators.find(c => c.id === mapping.remoteCreatorId);
    // Refuse oversized creator snapshots without partially importing them.
    // Complete mappings rotate to the end, so reconnect waves cannot starve.
    if (!creator || creator.accounts.length > 100) {
      await prisma.swelloCreatorMapping.updateMany({ where: { id: mapping.id, updatedAt: mapping.updatedAt }, data: { lastSyncedAt: now } });
      continue;
    }
    // Stop before a whole creator would exceed the per-tick budget. Its
    // lastSyncedAt is untouched, so it leads the next tick rather than starving.
    if (accountsProcessed + creator.accounts.length > budget.maxAccounts) return { counts, capped: true };
    for (const account of creator.accounts) {
      if (Date.now() >= deadline) return { counts, capped: true };
      const outcome = await prisma.$transaction(async (tx: Prisma.TransactionClient): Promise<SwelloImportOutcome> => {
        if (!validId(account.id)) return "invalid_remote_id";
        const current = await tx.swelloCreatorMapping.findUnique({ where: { id: mapping.id } });
        if (!current || current.revokedAt || current.updatedAt.getTime() !== mapping.updatedAt.getTime() ||
            current.creatorUserId !== mapping.creatorUserId || current.campaignId !== mapping.campaignId ||
            current.remoteCreatorId !== creator.id) return "mapping_changed";
        const campaign = await tx.campaign.findUnique({ where: { id: current.campaignId }, select: {
          id: true, userId: true, fulfilment: true, archivedAt: true,
          user: { select: { role: true, isCreatorEnabled: true } },
        } });
        if (!campaign || campaign.userId !== current.creatorUserId || campaign.archivedAt ||
            campaign.fulfilment !== "BOOSTED" || !isCreatorCapable(campaign.user)) return "campaign_unavailable";
        const platform = account.platform.toUpperCase() as Platform;
        const known = await tx.swelloAccountMapping.findUnique({ where: { remoteAccountId: account.id }, include: { connectedAccount: true } });
        if (known) {
          if (known.creatorMappingId !== current.id || known.platform !== platform) return "identity_conflict";
          const connected = known.connectedAccount;
          if (!connected || connected.disconnectedAt || connected.campaignId !== current.campaignId ||
              connected.userId !== current.creatorUserId) return "disconnected";
          if (connected.provider !== "PARTNER" || connected.accessToken !== "" || connected.providerAccountId !== String(account.id)) return "identity_conflict";
          await tx.connectedAccount.update({ where: { id: connected.id }, data: { username: account.username } });
          await tx.swelloAccountMapping.update({ where: { id: known.id }, data: {
            schedulable: account.schedulable, unschedulableReason: account.unschedulable_reason, observedAt: now,
          } });
          return "updated";
        }
        const occupied = await tx.connectedAccount.findFirst({ where: {
          campaignId: current.campaignId, platform, disconnectedAt: null, ...sameRailWhere(false),
        }, select: { id: true } });
        if (occupied) return "slot_taken";
        // The local identity is the stable remote ID, never the renameable handle.
        const connected = await tx.connectedAccount.create({ data: {
          userId: current.creatorUserId, campaignId: current.campaignId, platform,
          platformUserId: `partner:swello:${account.id}`, username: account.username,
          accessToken: "", provider: "PARTNER", providerAccountId: String(account.id),
        } });
        await tx.swelloAccountMapping.create({ data: {
          remoteAccountId: account.id, creatorMappingId: current.id, connectedAccountId: connected.id,
          platform, schedulable: account.schedulable, unschedulableReason: account.unschedulable_reason, observedAt: now,
        } });
        await tx.adminAccountConnection.create({ data: {
          connectedAccountId: connected.id, campaignId: current.campaignId,
          creatorUserId: current.creatorUserId, connectedByAdminId: current.verifiedByUserId,
          note: "Imported from an explicitly verified Swello creator mapping.",
        } });
        return "created";
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 1_000, timeout: 3_000 });
      accountsProcessed += 1;
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    await prisma.swelloCreatorMapping.updateMany({ where: { id: mapping.id, updatedAt: mapping.updatedAt, revokedAt: null }, data: { lastSyncedAt: now } });
  }
  return { counts, capped: mappings.length === 50 };
}
