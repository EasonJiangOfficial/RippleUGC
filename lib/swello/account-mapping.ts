import { Prisma, type Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { isAdminControlledConnect } from "@/lib/connected-account/admin-connect-policy";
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
    if (!campaign || campaign.userId !== input.creatorUserId || !isAdminControlledConnect(campaign) ||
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
    let progress = mapping;
    const remaining = [...creator.accounts].sort((a, b) => a.id - b.id).filter(a => a.id > (progress.lastSyncedAccountId ?? 0));
    for (const account of remaining) {
      if (Date.now() >= deadline || accountsProcessed >= budget.maxAccounts) return { counts, capped: true };
      accountsProcessed += 1;
      if (!validId(account.id)) { counts.invalid_remote_id = (counts.invalid_remote_id ?? 0) + 1; continue; }
      const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        // Parent-before-child order matches the journal. Cursor writes now share
        // this transaction, so acquire the creator-map lock BEFORE account writes.
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${progress.creatorUserId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${progress.campaignId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${progress.id} FOR UPDATE`;
        const importAccount = async (): Promise<SwelloImportOutcome> => {
        const current = await tx.swelloCreatorMapping.findUnique({ where: { id: mapping.id } });
        if (!current || current.revokedAt || current.updatedAt.getTime() !== progress.updatedAt.getTime() ||
            (current.lastSyncedAccountId ?? null) !== (progress.lastSyncedAccountId ?? null) ||
            current.creatorUserId !== progress.creatorUserId || current.campaignId !== progress.campaignId ||
            current.remoteCreatorId !== creator.id) return "mapping_changed";
        const campaign = await tx.campaign.findUnique({ where: { id: current.campaignId }, select: {
          id: true, userId: true, fulfilment: true, archivedAt: true,
          user: { select: { role: true, isCreatorEnabled: true } },
        } });
        if (!campaign || campaign.userId !== current.creatorUserId || campaign.archivedAt ||
            !isAdminControlledConnect(campaign) || !isCreatorCapable(campaign.user)) return "campaign_unavailable";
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
        };
        const outcome = await importAccount();
        if (outcome === "mapping_changed") return { outcome, progress: null };
        // Includes slot_taken/disconnected/refused identities: they were handled,
        // and repeating them must not starve later accounts. No effect commits
        // unless its cursor commits too; a failed cursor write rolls it all back.
        const advanced = await tx.swelloCreatorMapping.update({
          where: { id: progress.id, updatedAt: progress.updatedAt, revokedAt: null, lastSyncedAccountId: progress.lastSyncedAccountId ?? null },
          data: { lastSyncedAccountId: account.id },
        });
        return { outcome, progress: advanced };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 1_000, timeout: 3_000 });
      counts[result.outcome] = (counts[result.outcome] ?? 0) + 1;
      if (!result.progress) return { counts, capped: true };
      progress = result.progress;
    }
    // New remote IDs below the cursor are picked up in the next full cycle.
    await prisma.swelloCreatorMapping.updateMany({ where: { id: mapping.id, updatedAt: progress.updatedAt, revokedAt: null, lastSyncedAccountId: progress.lastSyncedAccountId ?? null }, data: { lastSyncedAt: now, lastSyncedAccountId: null } });
  }
  return { counts, capped: mappings.length === 50 };
}
