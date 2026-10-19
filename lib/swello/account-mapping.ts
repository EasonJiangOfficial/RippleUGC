import { Prisma, type Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { isAdminControlledConnect } from "@/lib/connected-account/admin-connect-policy";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";
import { swelloCreatorsSchema, type SwelloCreators } from "./types";

export class SwelloMappingRefusal extends Error {
  constructor(readonly reason: "INVALID_REMOTE_ID" | "REMOTE_CREATOR_MISSING" | "CAMPAIGN_UNAVAILABLE" | "MAPPING_CONFLICT" | "INCOMPLETE_SNAPSHOT") {
    super(`Swello mapping refused: ${reason}`);
  }
}
/** Handle comparison key: lowercase, no leading @, no whitespace. */
export const normaliseHandle = (handle: string) => handle.trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
const validId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647;

async function withAccountTxRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= 3 || !isRetryableTxConflict(error)) throw error;
    }
  }
}

export function completeCreatorSnapshot(remote: SwelloCreators) {
  const snapshot = swelloCreatorsSchema.parse(remote);
  // The documented creators endpoint is one complete response. Never infer
  // absence from an explicitly paginated/partial envelope or ambiguous IDs.
  for (const value of [snapshot, snapshot.data, ...snapshot.data.creators]) {
    if (value.has_more === true || value.partial === true || value.complete === false || value.next_cursor != null) throw new SwelloMappingRefusal("INCOMPLETE_SNAPSHOT");
  }
  const creators = new Set<number>(), accounts = new Set<number>();
  for (const creator of snapshot.data.creators) {
    if (!validId(creator.id)) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
    if (creators.has(creator.id)) throw new SwelloMappingRefusal("INCOMPLETE_SNAPSHOT");
    creators.add(creator.id);
    for (const account of creator.accounts) {
      if (!validId(account.id)) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
      if (accounts.has(account.id)) throw new SwelloMappingRefusal("INCOMPLETE_SNAPSHOT");
      accounts.add(account.id);
    }
  }
  for (const account of snapshot.data.unassigned_accounts) {
    if (!validId(account.id)) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
    if (accounts.has(account.id)) throw new SwelloMappingRefusal("INCOMPLETE_SNAPSHOT");
    accounts.add(account.id);
  }
  return snapshot;
}

/** Called only behind requireAdmin("boosted-accounts.attach"). The operator
 * explicitly supplies BOTH Ripple IDs and the remote creator ID. API names are
 * display data, never a join key. A binding cannot be reassigned by a retry. */
export async function verifySwelloCreatorMapping(input: {
  remoteCreatorId: number; creatorUserId: string; campaignId: string; adminUserId: string;
}, remote: SwelloCreators) {
  if (!validId(input.remoteCreatorId)) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
  const snapshot = swelloCreatorsSchema.parse(remote);
  if (!snapshot.data.creators.some(c => c.id === input.remoteCreatorId)) throw new SwelloMappingRefusal("REMOTE_CREATOR_MISSING");
  // Retried: the creator-row lock below can collide with a concurrent account
  // import that advanced a sibling mapping's cursor (Serializable conflict).
  return withAccountTxRetry(() => prisma.$transaction(async tx => {
    // Lock order matches syncVerifiedSwelloAccounts (User -> Campaign ->
    // SwelloCreatorMapping). The insert below takes FK key-share locks on both
    // users, so locking a mapping row first would deadlock (40P01) against a
    // sync of the same user's other deal.
    const users = [...new Set([input.creatorUserId, input.adminUserId])];
    await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${Prisma.join(users)}) ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${input.campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({ where: { id: input.campaignId }, select: {
      id: true, userId: true, fulfilment: true, archivedAt: true, masterCampaignId: true,
      user: { select: { role: true, isCreatorEnabled: true } },
    } });
    if (!campaign || campaign.userId !== input.creatorUserId || !isAdminControlledConnect(campaign) ||
        campaign.archivedAt || !isCreatorCapable(campaign.user)) throw new SwelloMappingRefusal("CAMPAIGN_UNAVAILABLE");
    // One deal links to at most one creator. One creator may back several deals
    // (Swello creator 42 backs two customers' deals); account exclusivity is
    // enforced per remote account by SwelloAccountMapping, not here.
    const existing = await tx.swelloCreatorMapping.findFirst({ where: { campaignId: input.campaignId } });
    if (existing) {
      if (existing.remoteCreatorId !== input.remoteCreatorId ||
          existing.creatorUserId !== input.creatorUserId || existing.revokedAt) throw new SwelloMappingRefusal("MAPPING_CONFLICT");
      return existing;
    }
    // Serialises against syncVerifiedSwelloAccounts, which locks its own mapping
    // row before deciding whether this creator is shared (see "shared_creator").
    await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE "remoteCreatorId"=${input.remoteCreatorId} ORDER BY id FOR UPDATE`;
    return tx.swelloCreatorMapping.create({ data: {
      remoteCreatorId: input.remoteCreatorId, creatorUserId: input.creatorUserId,
      campaignId: input.campaignId, verifiedByUserId: input.adminUserId,
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
}

export type SwelloImportOutcome = "created" | "updated" | "mapping_changed" | "campaign_unavailable" |
  "identity_conflict" | "disconnected" | "slot_taken" | "invalid_remote_id" | "unsupported_platform" | "stale_observation" | "shared_creator" | "claimed_elsewhere";

/** One full, validated creator snapshot. Callers must not manufacture a snapshot
 * from partial pages. Missing remote accounts are not a local disconnect signal.
 * Each import rechecks the verified mapping and campaign in its write transaction. */
export async function syncVerifiedSwelloAccounts(remote: SwelloCreators, now = new Date(), budget = { maxAccounts: 100, maxDurationMs: 120_000 }) {
  if (!Number.isInteger(budget.maxAccounts) || budget.maxAccounts < 1 || budget.maxAccounts > 100 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 120_000) throw new SwelloMappingRefusal("INVALID_REMOTE_ID");
  const deadline = Date.now() + budget.maxDurationMs;
  let accountsProcessed = 0;
  const snapshot = completeCreatorSnapshot(remote);
  const mappings = await prisma.swelloCreatorMapping.findMany({ where: { revokedAt: null }, orderBy: [{ lastSyncedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 50 });
  const counts: Partial<Record<SwelloImportOutcome, number>> = {};
  for (const mapping of mappings) {
    if (Date.now() >= deadline) return { counts, capped: true };
    const creator = snapshot.data.creators.find(c => c.id === mapping.remoteCreatorId);
    // Refuse oversized creator snapshots without partially importing them.
    // Complete mappings rotate to the end, so reconnect waves cannot starve.
    if (!creator || creator.accounts.length > 100) {
      await prisma.swelloCreatorMapping.updateMany({ where: { id: mapping.id, updatedAt: mapping.updatedAt }, data: { lastSyncedAt: now } });
      if (!creator) await invalidateMissing(mapping, undefined);
      continue;
    }
    let progress = mapping;
    const remaining = [...creator.accounts].sort((a, b) => a.id - b.id).filter(a => a.id > (progress.lastSyncedAccountId ?? 0));
    for (const account of remaining) {
      if (Date.now() >= deadline || accountsProcessed >= budget.maxAccounts) return { counts, capped: true };
      accountsProcessed += 1;
      if (!validId(account.id)) { counts.invalid_remote_id = (counts.invalid_remote_id ?? 0) + 1; continue; }
      const result = await withAccountTxRetry(() => prisma.$transaction(async (tx: Prisma.TransactionClient) => {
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
        // Facebook is a capability on an Instagram account, never a standalone
        // publishing identity. Leave existing identities untouched for review.
        if (platform === "FACEBOOK") return "unsupported_platform";
        const known = await tx.swelloAccountMapping.findUnique({ where: { remoteAccountId: account.id }, include: { connectedAccount: true } });
        if (known) {
          if (known.creatorMappingId !== current.id || known.platform !== platform) return "identity_conflict";
          const connected = known.connectedAccount;
          if (!connected || connected.disconnectedAt || connected.campaignId !== current.campaignId ||
              connected.userId !== current.creatorUserId) return "disconnected";
          if (connected.provider !== "PARTNER" || connected.accessToken !== "" || connected.providerAccountId !== String(account.id) || connected.platform !== platform || connected.platformUserId !== `partner:swello:${account.id}`) return "identity_conflict";
          if (known.observedAt > now) return "stale_observation";
          if (connected.username !== account.username) await tx.connectedAccount.update({ where: { id: connected.id }, data: { username: account.username } });
          await tx.swelloAccountMapping.update({ where: { id: known.id }, data: {
            schedulable: account.schedulable, unschedulableReason: account.unschedulable_reason, observedAt: now,
            facebookLinked: platform === "INSTAGRAM" ? account.facebook_linked : null,
            trialReelEligible: platform === "INSTAGRAM" ? (account.trial_reel_eligible ?? null) : null,
          } });
          return "updated";
        }
        const occupied = await tx.connectedAccount.findFirst({ where: {
          campaignId: current.campaignId, platform, disconnectedAt: null, ...sameRailWhere(false),
        }, select: { id: true } });
        if (occupied) return "slot_taken";
        // A creator shared by several deals never auto-imports: the new remote
        // account could belong to the OTHER customer's deal, and importing it
        // here would let this customer post (and spend credits) to it. Shared
        // creators get their accounts by explicit/auto-link mapping only.
        // INVARIANT: verifySwelloCreatorMapping locks every mapping row of this
        // remoteCreatorId FOR UPDATE before inserting a sibling, and this tx
        // holds this mapping's row lock (above) while reading siblings under
        // Serializable, so the two serialise: once a sibling mapping commits,
        // this deal never imports again (a stale read aborts and retries).
        const sibling = await tx.swelloCreatorMapping.findFirst({ where: {
          remoteCreatorId: current.remoteCreatorId, id: { not: current.id }, revokedAt: null,
        }, select: { id: true } });
        if (sibling) return "shared_creator";
        // An admin-set handle row in ANOTHER deal names this account: it is that
        // deal's, waiting for its own link (e.g. no attach record yet). Never
        // import it here, or this customer could post to the other's account.
        const handle = normaliseHandle(account.username);
        const legacyElsewhere = await tx.connectedAccount.findMany({ where: {
          campaignId: { not: current.campaignId }, platform, provider: "PARTNER", providerAccountId: null,
          disconnectedAt: null, platformUserId: { startsWith: "partner:" }, NOT: [{ platformUserId: { startsWith: "partner:swello:" } }],
        }, select: { username: true } });
        if (legacyElsewhere.some(row => normaliseHandle(row.username) === handle)) return "claimed_elsewhere";
        // The local identity is the stable remote ID, never the renameable handle.
        const connected = await tx.connectedAccount.create({ data: {
          userId: current.creatorUserId, campaignId: current.campaignId, platform,
          platformUserId: `partner:swello:${account.id}`, username: account.username,
          accessToken: "", provider: "PARTNER", providerAccountId: String(account.id),
        } });
        await tx.swelloAccountMapping.create({ data: {
          remoteAccountId: account.id, creatorMappingId: current.id, connectedAccountId: connected.id,
          platform, schedulable: account.schedulable, unschedulableReason: account.unschedulable_reason, observedAt: now,
          facebookLinked: platform === "INSTAGRAM" ? account.facebook_linked : null,
          trialReelEligible: platform === "INSTAGRAM" ? (account.trial_reel_eligible ?? null) : null,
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
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 1_000, timeout: 3_000 }));
      counts[result.outcome] = (counts[result.outcome] ?? 0) + 1;
      if (!result.progress) return { counts, capped: true };
      progress = result.progress;
    }
    // New remote IDs below the cursor are picked up in the next full cycle.
    await prisma.swelloCreatorMapping.updateMany({ where: { id: mapping.id, updatedAt: progress.updatedAt, revokedAt: null, lastSyncedAccountId: progress.lastSyncedAccountId ?? null }, data: { lastSyncedAt: now, lastSyncedAccountId: null } });
    if (Date.now() >= deadline) return { counts, capped: true };
    await invalidateMissing(mapping, creator);
  }
  return { counts, capped: mappings.length === 50 };

  // Called only after this creator completed its full validated account list;
  // a per-account budget stop returns before this point. Other creators may
  // remain capped without making this creator's complete response partial.
  async function invalidateMissing(mapping: typeof mappings[number], remoteCreator: typeof snapshot.data.creators[number] | undefined) {
    // Retried like the account import: one Serializable conflict here used to
    // throw out of the whole sync tick. Every write below is conditional.
    await withAccountTxRetry(() => prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${mapping.creatorUserId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${mapping.campaignId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${mapping.id} FOR UPDATE`;
      const current = await tx.swelloCreatorMapping.findUnique({ where: { id: mapping.id } });
      if (!current || current.revokedAt || current.creatorUserId !== mapping.creatorUserId || current.campaignId !== mapping.campaignId || current.remoteCreatorId !== mapping.remoteCreatorId || current.lastSyncedAt?.getTime() !== now.getTime()) return;
      const campaign = await tx.campaign.findUnique({ where: { id: current.campaignId }, include: { user: true } });
      if (!campaign || campaign.userId !== current.creatorUserId || campaign.archivedAt || !isAdminControlledConnect(campaign) || !isCreatorCapable(campaign.user)) return;
      const absent = await tx.swelloAccountMapping.findMany({ where: { creatorMappingId: current.id, platform: "INSTAGRAM", remoteAccountId: { notIn: remoteCreator?.accounts.map(a => a.id) ?? [] }, observedAt: { lte: now } }, include: { connectedAccount: true } });
      for (const known of absent) {
        const account = known.connectedAccount;
        if (!account || account.disconnectedAt || account.userId !== current.creatorUserId || account.campaignId !== current.campaignId || account.platform !== "INSTAGRAM" || account.provider !== "PARTNER" || account.accessToken !== "" || account.providerAccountId !== String(known.remoteAccountId) || account.platformUserId !== `partner:swello:${known.remoteAccountId}`) continue;
        await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${account.id} FOR UPDATE`;
        await tx.swelloAccountMapping.updateMany({ where: { id: known.id, creatorMappingId: current.id, connectedAccountId: account.id, observedAt: { lte: now }, connectedAccount: { userId: current.creatorUserId, campaignId: current.campaignId, disconnectedAt: null, platform: "INSTAGRAM", provider: "PARTNER", accessToken: "", providerAccountId: String(known.remoteAccountId), platformUserId: `partner:swello:${known.remoteAccountId}` } }, data: { facebookLinked: null, trialReelEligible: null, observedAt: now } });
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 1_000, timeout: 3_000 }));
  }
}
