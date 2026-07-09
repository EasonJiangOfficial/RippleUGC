/**
 * Brand ↔ creator inspiration lifecycle sync ("Same-Campaign Creators").
 *
 * Keeps CampaignRefreshLink rows (origin CAMPAIGN) in sync so that every
 * creator in a campaign group sees the accounts their campaign-mates actually
 * USE for that campaign. Idempotent and bidirectional — safe to call on any
 * lifecycle event without duplicates.
 *
 * SCOPE (fix for the over-sync bug): an account only qualifies for a
 * campaign's "Same-Campaign Creators" section when it is actually used by a
 * PEER campaign in the same campaign group:
 *   - attached to a peer campaign (ConnectedAccount.campaignId), or
 *   - targeted by a post of a peer campaign (PostTarget → ScheduledPost).
 * A peer group is the master-replica set (masterCampaignId) when grouped, or
 * the whole brand campaign set for legacy ungrouped brand campaigns. Every
 * other account a member happens to own (personal accounts, accounts used on
 * OTHER brands' campaigns) is excluded, as are disconnected accounts,
 * provider-placeholder usernames (spc_… / sa_…), and non-scrapeable
 * platforms. See lib/inspiration/campaign-scope.ts.
 *
 * Only origin=CAMPAIGN rows are ever added or removed by this module —
 * manually-added (origin=MANUAL) inspiration sources are never touched.
 *
 * Lifecycle events that should fire these helpers:
 *   - Creator joins brand (BrandMembership created) → syncBrandInspirationForCreator
 *   - Creator connects/attaches an account to a campaign → syncBrandInspirationForCreator
 *   - Creator detaches an account from a campaign → reconcileBrandInspiration
 *   - Creator disconnects a social account → removeCreatorFromBrandInspiration (scoped)
 *   - Creator leaves brand → removeCreatorFromBrandInspiration + clearBrandInspirationForCreator
 *   - Reconciliation cron (daily) → reconcileAllBrandInspirations
 *   - Creator joins / groups under a master (no brand) → syncGroupInspirationForCreator
 *   - Creator connects account in a master group → syncAllGroupInspirationsForCreator
 *   - Group reconciliation cron (daily) → reconcileAllGroupInspirations
 */
import { prisma } from "@/lib/prisma";
import { stampInspirationCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { deleteCampaignRefreshLinks, linkPublicCreatorToCampaign } from "@/lib/refresh/targets";
import {
  isSyncableInspirationUsername,
  normalizeInspirationUsername,
  peerCampaignIdsFor,
  SYNCABLE_INSPIRATION_PLATFORMS,
  type CampaignGroupInfo,
} from "@/lib/inspiration/campaign-scope";
import type { Platform } from "@prisma/client";

type AccountKey = { platform: Platform; username: string };
type ScopedAccount = { userId: string; platform: Platform; username: string };

const CAMPAIGN_GROUP_SELECT = {
  id: true,
  userId: true,
  masterCampaignId: true,
  isMaster: true,
} as const;

function accountKey(platform: Platform, username: string): string {
  return `${platform}:${username.toLowerCase()}`;
}

// ─── Core: campaign-scoped account loading + diff sync ────────────────────

/**
 * Accounts actually USED by each of the given campaigns: attached
 * (ConnectedAccount.campaignId) or targeted by one of the campaign's posts
 * (PostTarget → ScheduledPost.campaignId). Disconnected accounts,
 * non-scrapeable platforms, and placeholder/invalid usernames are excluded;
 * usernames are normalized to lowercase.
 *
 * `allowedOwnerIds` is the owner set of the candidate campaigns — accounts
 * owned by anyone else are rejected. A stale/corrupt PostTarget (or
 * attachment) pointing at another brand's account must never sync a foreign
 * account into this campaign set.
 */
async function loadAccountsUsedByCampaigns(
  campaignIds: string[],
  allowedOwnerIds: ReadonlySet<string>,
): Promise<Map<string, ScopedAccount[]>> {
  const byCampaign = new Map<string, ScopedAccount[]>();
  if (campaignIds.length === 0) return byCampaign;

  const [attached, posted] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: {
        campaignId: { in: campaignIds },
        disconnectedAt: null,
        platform: { in: SYNCABLE_INSPIRATION_PLATFORMS },
      },
      select: { userId: true, platform: true, username: true, campaignId: true },
    }),
    prisma.postTarget.findMany({
      where: {
        scheduledPost: { campaignId: { in: campaignIds } },
        connectedAccount: {
          disconnectedAt: null,
          platform: { in: SYNCABLE_INSPIRATION_PLATFORMS },
        },
      },
      select: {
        scheduledPost: { select: { campaignId: true } },
        connectedAccount: {
          select: { userId: true, platform: true, username: true },
        },
      },
    }),
  ]);

  const seenPerCampaign = new Map<string, Set<string>>();
  const push = (
    campaignId: string | null,
    acc: { userId: string; platform: Platform; username: string },
  ) => {
    if (!campaignId) return;
    // Cross-brand safety: only accounts owned by one of this campaign set's
    // owners qualify — corrupt/stale references to foreign accounts are junk.
    if (!allowedOwnerIds.has(acc.userId)) return;
    if (!isSyncableInspirationUsername(acc.username)) return;
    const username = normalizeInspirationUsername(acc.username);
    const key = `${acc.userId}|${accountKey(acc.platform, username)}`;
    let seen = seenPerCampaign.get(campaignId);
    if (!seen) {
      seen = new Set();
      seenPerCampaign.set(campaignId, seen);
    }
    if (seen.has(key)) return;
    seen.add(key);
    const list = byCampaign.get(campaignId) ?? [];
    list.push({ userId: acc.userId, platform: acc.platform, username });
    byCampaign.set(campaignId, list);
  };

  for (const a of attached) push(a.campaignId, a);
  for (const t of posted) push(t.scheduledPost.campaignId, t.connectedAccount);

  return byCampaign;
}

/**
 * Bring the origin=CAMPAIGN inspiration links of a campaign set in line with
 * the corrected scope. For every campaign C in the set, expected sources are
 * the scoped accounts of C's PEER campaigns, excluding accounts owned by C's
 * own creator (and by `excludeOwnerIds`, e.g. the brand owner).
 *
 *   - Missing expected links are added (idempotent upserts).
 *   - With `removeStale`, origin=CAMPAIGN links that no longer qualify are
 *     deleted. Manually-added (origin=MANUAL) rows are NEVER added to,
 *     converted, or removed — an existing MANUAL row for an expected account
 *     simply stays MANUAL.
 */
async function syncCampaignSetInspiration(
  campaigns: CampaignGroupInfo[],
  opts: { excludeOwnerIds?: readonly string[]; removeStale: boolean },
): Promise<{ added: number; removed: number }> {
  if (campaigns.length === 0) return { added: 0, removed: 0 };

  const campaignIds = campaigns.map((c) => c.id);
  // Owner set for cross-brand safety: only accounts owned by one of THIS
  // set's campaign owners can qualify (see loadAccountsUsedByCampaigns).
  const campaignOwnerIds: ReadonlySet<string> = new Set(campaigns.map((c) => c.userId));
  const accountsByCampaign = await loadAccountsUsedByCampaigns(campaignIds, campaignOwnerIds);
  const excludeOwners = new Set(opts.excludeOwnerIds ?? []);

  // Campaigns owned by an excluded owner (e.g. the brand org itself) are not
  // sync RECIPIENTS: the pre-scoping sync dropped the brand owner from the
  // creator set entirely ("not cross-posted as inspiration either way"), so
  // brand-owned campaigns never gained or lost rows here. Preserve that —
  // they still count for SOURCING (an account attached to the brand's master
  // campaign is used by the group), but we neither add links to them nor
  // remove links from them.
  const receivingCampaigns = campaigns.filter((c) => !excludeOwners.has(c.userId));
  const receivingCampaignIds = receivingCampaigns.map((c) => c.id);

  // Expected accounts per campaign (deduped by platform+username).
  const expectedByCampaign = new Map<string, ScopedAccount[]>();
  const allExpected: AccountKey[] = [];
  for (const c of receivingCampaigns) {
    const peers = peerCampaignIdsFor(c, campaigns);
    const seen = new Set<string>();
    const expected: ScopedAccount[] = [];
    for (const peerId of peers) {
      for (const acc of accountsByCampaign.get(peerId) ?? []) {
        if (acc.userId === c.userId) continue; // own accounts aren't inspiration
        if (excludeOwners.has(acc.userId)) continue;
        const key = accountKey(acc.platform, acc.username);
        if (seen.has(key)) continue;
        seen.add(key);
        expected.push(acc);
        allExpected.push({ platform: acc.platform, username: acc.username });
      }
    }
    expectedByCampaign.set(c.id, expected);
  }

  const {
    resolved: publicCreatorMap,
    aliasIds: pcAliasIdsByKey,
    failed: resolutionFailures,
  } = await upsertPublicCreators(dedupeAccounts(allExpected));

  // DELETE-BLOCKING guard (fix for the mass-delete bug): if ANY expected
  // account failed to resolve to a PublicCreator, the keep-set built below
  // (expectedPcIds) is incomplete — running the diff-based reconcile now could
  // delete legitimate CAMPAIGN rows whose accounts merely failed to resolve
  // (e.g. a provider/DB outage). Defer removal to the next healthy reconcile;
  // upserts of the accounts that DID resolve still proceed. A genuinely-empty
  // candidate set (allExpected.length === 0 with zero failures) is NOT blocked
  // — real cleanup (a member left the group, an account was detached) must
  // still run, so the guard keys off failures, not emptiness.
  const canRemoveStale = opts.removeStale && resolutionFailures === 0;
  if (opts.removeStale && resolutionFailures > 0) {
    console.warn(
      `[brand-inspiration] skipping stale-link removal: ${resolutionFailures} account resolution failure(s) — keep-set incomplete, deletes deferred to next reconcile`,
    );
  }

  // Existing PUBLIC_CREATOR links for the receiving campaigns — ALL origins,
  // so an expected account the brand already tracks manually isn't re-linked
  // (which would flip its origin to CAMPAIGN and make it sync-managed).
  const existing = await prisma.campaignRefreshLink.findMany({
    where: {
      campaignId: { in: receivingCampaignIds },
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    select: {
      id: true,
      campaignId: true,
      origin: true,
      target: { select: { publicCreatorId: true } },
    },
  });
  const existingByCampaign = new Map<string, Map<string, { id: string; origin: string }>>();
  for (const row of existing) {
    const pcId = row.target.publicCreatorId;
    if (!pcId) continue;
    let map = existingByCampaign.get(row.campaignId);
    if (!map) {
      map = new Map();
      existingByCampaign.set(row.campaignId, map);
    }
    map.set(pcId, { id: row.id, origin: row.origin });
  }

  let added = 0;
  const toRemove: string[] = [];

  for (const c of receivingCampaigns) {
    const expected = expectedByCampaign.get(c.id) ?? [];
    const existingMap = existingByCampaign.get(c.id) ?? new Map<string, { id: string; origin: string }>();
    const expectedPcIds = new Set<string>();

    for (const acc of expected) {
      const key = accountKey(acc.platform, acc.username);
      const pc = publicCreatorMap.get(key);
      if (!pc) continue;
      // Keep-set covers EVERY row id for this identity, case-insensitively —
      // a link pointing at a legacy mixed-case PublicCreator row for a kept
      // handle must never be reconciled away just because the canonical row
      // differs (PublicCreator's unique key is exact-case).
      const idsForIdentity = pcAliasIdsByKey.get(key) ?? [pc.id];
      for (const id of idsForIdentity) expectedPcIds.add(id);
      // Already linked under ANY casing counts as linked — re-linking would
      // upsert the shared (lowercased) RefreshTarget dedupKey and needlessly
      // repoint it away from the row the link currently renders.
      const alreadyLinked = idsForIdentity.some((id) => existingMap.has(id));
      if (!alreadyLinked) {
        await upsertCampaignRefreshLink(c.id, pc.id, acc.platform, acc.username);
        added += 1;
      }
    }

    if (canRemoveStale) {
      for (const [pcId, row] of existingMap.entries()) {
        // Only sync-managed rows are ours to remove — never MANUAL rows.
        if (row.origin !== "CAMPAIGN") continue;
        if (!expectedPcIds.has(pcId)) toRemove.push(row.id);
      }
    }
  }

  let removed = 0;
  if (toRemove.length > 0) {
    const res = await prisma.campaignRefreshLink.deleteMany({
      where: { id: { in: toRemove } },
    });
    removed = res.count;
  }

  return { added, removed };
}

// ─── Brand-scoped sync ─────────────────────────────────────────────────────

/**
 * Sync inspiration sources between this creator and all OTHER creators in the
 * brand's campaign groups. Idempotent and bidirectional; add-only (stale rows
 * are cleaned by the daily reconcile). Only campaign-scoped accounts qualify.
 */
export async function syncBrandInspirationForCreator(
  brandId: string,
  creatorId: string,
): Promise<void> {
  try {
    // Membership is the source of truth for "who is in this brand".
    const [memberships, brandCampaigns] = await Promise.all([
      prisma.brandMembership.findMany({
        where: { brandId },
        select: { creatorId: true },
      }),
      prisma.campaign.findMany({
        where: { brandId },
        select: CAMPAIGN_GROUP_SELECT,
      }),
    ]);

    // Creator may not have a BrandMembership yet (legacy: only had a brand
    // campaign), so also consider campaign.userId.
    const allBrandCreatorIds = new Set<string>(memberships.map((m) => m.creatorId));
    for (const c of brandCampaigns) allBrandCreatorIds.add(c.userId);
    // Brand owner accounts should not be cross-posted as inspiration either way.
    allBrandCreatorIds.delete(brandId);

    if (!allBrandCreatorIds.has(creatorId)) return;
    if (allBrandCreatorIds.size < 2) return; // no other creators → nothing to sync

    await syncCampaignSetInspiration(brandCampaigns, {
      excludeOwnerIds: [brandId],
      removeStale: false,
    });
  } catch (err) {
    // Never block the caller's lifecycle event on inspiration-sync failures.
    console.error("[brand-inspiration] syncBrandInspirationForCreator failed:", err);
  }
}

/**
 * Remove this creator's social accounts from all OTHER brand creators'
 * inspiration sources. Only touches sync-managed (origin=CAMPAIGN) rows.
 *
 * @param scope Pass `{ platform, username }` to remove just one account
 *   (used when a single account is disconnected). Omit to remove ALL of this
 *   creator's accounts (used when the creator leaves the brand).
 */
export async function removeCreatorFromBrandInspiration(
  brandId: string,
  creatorId: string,
  scope?: AccountKey,
): Promise<void> {
  try {
    const brandCampaigns = await prisma.campaign.findMany({
      where: { brandId, userId: { not: creatorId } },
      select: { id: true },
    });
    const otherCampaignIds = brandCampaigns.map((c) => c.id);
    if (otherCampaignIds.length === 0) return;

    const accountsToRemove = scope
      ? [scope]
      : await prisma.connectedAccount
          .findMany({
            where: { userId: creatorId },
            select: { platform: true, username: true },
          })
          .then(dedupeAccounts);

    if (accountsToRemove.length === 0) return;

    // Resolve PublicCreator IDs (existing only — no upsert; we're deleting).
    // Case-insensitive: legacy sync rows may carry mixed-case usernames.
    const pcs = await prisma.publicCreator.findMany({
      where: {
        OR: accountsToRemove.map((a) => ({
          platform: a.platform,
          username: {
            equals: normalizeInspirationUsername(a.username),
            mode: "insensitive" as const,
          },
        })),
      },
      select: { id: true },
    });
    const pcIds = pcs.map((p) => p.id);
    if (pcIds.length === 0) return;

    await deleteCampaignRefreshLinks({
      campaignId: { in: otherCampaignIds },
      origin: "CAMPAIGN",
      target: { publicCreatorId: { in: pcIds } },
    });
  } catch (err) {
    console.error("[brand-inspiration] removeCreatorFromBrandInspiration failed:", err);
  }
}

/**
 * Remove all OTHER brand creators from THIS creator's campaigns' inspiration
 * sources. Used when the creator leaves the brand entirely. Only touches
 * sync-managed (origin=CAMPAIGN) rows.
 */
export async function clearBrandInspirationForCreator(
  brandId: string,
  creatorId: string,
): Promise<void> {
  try {
    // This creator's campaigns under the brand
    const thisCampaigns = await prisma.campaign.findMany({
      where: { brandId, userId: creatorId },
      select: { id: true },
    });
    const thisCampaignIds = thisCampaigns.map((c) => c.id);
    if (thisCampaignIds.length === 0) return;

    // Every sync-managed link on this creator's campaigns came from the brand
    // sync — clear them all (manual rows are preserved by the origin filter).
    await deleteCampaignRefreshLinks({
      campaignId: { in: thisCampaignIds },
      origin: "CAMPAIGN",
      target: { kind: "PUBLIC_CREATOR" },
    });
  } catch (err) {
    console.error("[brand-inspiration] clearBrandInspirationForCreator failed:", err);
  }
}

/**
 * Daily reconciliation — walks all brands with brand-linked campaigns and
 * ensures origin=CAMPAIGN inspiration links match the corrected campaign
 * scope: missing links are added, links that no longer qualify (account
 * detached / disconnected / placeholder / never campaign-scoped in the first
 * place) are REMOVED. Idempotent; never touches origin=MANUAL rows.
 */
export async function reconcileAllBrandInspirations(): Promise<{
  brandsScanned: number;
  sourcesAdded: number;
  sourcesRemoved: number;
}> {
  let brandsScanned = 0;
  let sourcesAdded = 0;
  let sourcesRemoved = 0;

  // Load every brand that has at least one brand-linked campaign.
  const distinctBrands = await prisma.campaign.findMany({
    where: { brandId: { not: null } },
    select: { brandId: true },
    distinct: ["brandId"],
  });

  for (const { brandId } of distinctBrands) {
    if (!brandId) continue;
    try {
      const result = await reconcileOneBrand(brandId);
      brandsScanned += 1;
      sourcesAdded += result.added;
      sourcesRemoved += result.removed;
    } catch (err) {
      // Per-brand try/catch — errors in one brand must not block others.
      console.error(
        `[brand-inspiration] reconcile failed for brand ${brandId}:`,
        err,
      );
    }
  }

  return { brandsScanned, sourcesAdded, sourcesRemoved };
}

async function reconcileOneBrand(
  brandId: string,
): Promise<{ added: number; removed: number }> {
  const brandCampaigns = await prisma.campaign.findMany({
    where: { brandId },
    select: CAMPAIGN_GROUP_SELECT,
  });
  if (brandCampaigns.length === 0) return { added: 0, removed: 0 };

  return syncCampaignSetInspiration(brandCampaigns, {
    excludeOwnerIds: [brandId],
    removeStale: true,
  });
}

/**
 * Reconcile a single brand immediately (e.g. after an account is detached
 * from a campaign) instead of waiting for the daily cron. Error-safe.
 */
export async function reconcileBrandInspiration(
  brandId: string,
): Promise<{ added: number; removed: number }> {
  try {
    return await reconcileOneBrand(brandId);
  } catch (err) {
    console.error(
      `[brand-inspiration] reconcileBrandInspiration failed for ${brandId}:`,
      err,
    );
    return { added: 0, removed: 0 };
  }
}

// ─── Internal helpers ─────────────────────────────────────────────────────

function dedupeAccounts(list: AccountKey[]): AccountKey[] {
  const seen = new Set<string>();
  const out: AccountKey[] = [];
  for (const a of list) {
    const key = accountKey(a.platform, a.username);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

type PublicCreatorMap = Map<
  string,
  { id: string; platform: Platform; username: string }
>;

/**
 * Result of resolving expected accounts to PublicCreator rows.
 *
 * `resolved` holds ONE canonical row per account identity (used when creating
 * new links); `aliasIds` holds EVERY PublicCreator row id matching the
 * identity case-insensitively. PublicCreator's unique key is exact-case, so a
 * legacy mixed-case row ("BeschyLifts") can coexist with the normalized
 * lowercase row for the same handle — the reconcile keep-set must cover ALL
 * of them or it would delete still-valid links pointing at the legacy row.
 *
 * `failed` counts accounts whose resolution threw: a non-zero value means the
 * maps are INCOMPLETE, so the caller must NOT run the diff-based delete (an
 * incomplete keep-set would mass-delete legitimate CAMPAIGN rows). Successful
 * resolutions in `resolved` may still be upserted.
 */
type PublicCreatorResolution = {
  resolved: PublicCreatorMap;
  aliasIds: ReadonlyMap<string, readonly string[]>;
  failed: number;
};

async function upsertPublicCreators(
  accounts: AccountKey[],
): Promise<PublicCreatorResolution> {
  const resolved: PublicCreatorMap = new Map();
  const aliasIds = new Map<string, string[]>();
  if (accounts.length === 0) return { resolved, aliasIds, failed: 0 };

  // Resolve case-INsensitively first and reuse an existing row of ANY casing
  // as the canonical identity — never fork a parallel lowercase row next to a
  // legacy mixed-case one (that would orphan the legacy row's links and
  // scrape history). Usernames in `accounts` are already lowercase-normalized.
  let existingRows: { id: string; platform: Platform; username: string }[];
  try {
    existingRows = await prisma.publicCreator.findMany({
      where: {
        OR: accounts.map((a) => ({
          platform: a.platform,
          username: { equals: a.username, mode: "insensitive" as const },
        })),
      },
      select: { id: true, platform: true, username: true },
    });
  } catch (err) {
    // Lookup outage — every account counts as failed so the caller's
    // delete-blocking guard kicks in (an unknown alias set is an unsafe
    // keep-set).
    console.error("[brand-inspiration] publicCreator lookup failed:", err);
    return { resolved, aliasIds, failed: accounts.length };
  }

  for (const row of existingRows) {
    const key = accountKey(row.platform, row.username);
    const ids = aliasIds.get(key);
    if (ids) ids.push(row.id);
    else aliasIds.set(key, [row.id]);
    // Prefer the exact-lowercase row as canonical when multiple casings exist.
    if (!resolved.has(key) || row.username === row.username.toLowerCase()) {
      resolved.set(key, {
        id: row.id,
        platform: row.platform,
        username: row.username,
      });
    }
  }

  let failed = 0;
  for (const a of accounts) {
    const key = accountKey(a.platform, a.username);
    if (resolved.has(key)) continue;
    try {
      const pc = await prisma.publicCreator.upsert({
        where: {
          platform_username: { platform: a.platform, username: a.username },
        },
        create: { platform: a.platform, username: a.username },
        update: {},
      });
      resolved.set(key, { id: pc.id, platform: a.platform, username: a.username });
      aliasIds.set(key, [pc.id]);
    } catch (err) {
      // Track — never swallow. A broad resolution outage (provider/DB) would
      // otherwise yield an empty keep-set and let the reconcile mass-delete
      // every legitimate CAMPAIGN row. syncCampaignSetInspiration blocks the
      // delete step whenever `failed > 0`.
      failed += 1;
      console.error(
        `[brand-inspiration] publicCreator upsert failed for ${a.platform}:${a.username}:`,
        err,
      );
    }
  }
  return { resolved, aliasIds, failed };
}

async function upsertCampaignRefreshLink(
  campaignId: string,
  publicCreatorId: string,
  platform: Platform,
  username: string,
): Promise<void> {
  try {
    await linkPublicCreatorToCampaign({
      campaignId,
      publicCreatorId,
      platform,
      username,
      origin: "CAMPAIGN",
    });
  } catch {
    // Ignore unique constraint violations
  }
  await stampInspirationCreatorNicheFromCampaign(campaignId, publicCreatorId);
}

// ─── Group-scoped sync (standalone masters, no brand) ─────────────────────

/**
 * GROUP-scoped inspiration sync — the brandless-master analogue of
 * syncBrandInspirationForCreator. Members of one master campaign group (rows
 * with masterCampaignId = the master) become each other's inspiration sources
 * even when no brand org exists (standalone masters, owner 2026-07-01).
 * Same campaign scoping as the brand sync: only accounts attached to or
 * posting for a member campaign qualify. Idempotent + bidirectional; errors
 * never block the caller.
 */
export async function syncGroupInspirationForCreator(
  masterCampaignId: string,
  creatorId: string,
): Promise<void> {
  try {
    const members = await prisma.campaign.findMany({
      where: { masterCampaignId, archivedAt: null },
      select: CAMPAIGN_GROUP_SELECT,
    });
    const memberIds = [...new Set(members.map((m) => m.userId))];
    if (!memberIds.includes(creatorId) || memberIds.length < 2) return;

    await syncCampaignSetInspiration(members, { removeStale: false });
  } catch (err) {
    console.error("[brand-inspiration] syncGroupInspirationForCreator failed:", err);
  }
}

/**
 * Re-run group inspiration sync for every master campaign this creator
 * belongs to. Called when a creator connects a new social account so peers
 * in the same master group pick up the new handle immediately.
 */
export async function syncAllGroupInspirationsForCreator(
  creatorId: string,
): Promise<void> {
  try {
    const memberships = await prisma.campaign.findMany({
      where: {
        userId: creatorId,
        masterCampaignId: { not: null },
        archivedAt: null,
      },
      select: { masterCampaignId: true },
      distinct: ["masterCampaignId"],
    });
    for (const { masterCampaignId } of memberships) {
      if (!masterCampaignId) continue;
      await syncGroupInspirationForCreator(masterCampaignId, creatorId);
    }
  } catch (err) {
    console.error(
      "[brand-inspiration] syncAllGroupInspirationsForCreator failed:",
      err,
    );
  }
}

/**
 * Reconcile inspiration for a single master campaign group. Diff-based and
 * idempotent: adds missing campaign-scoped links AND removes sync-managed
 * rows that no longer qualify (never MANUAL rows). `syncsRun` counts the
 * distinct member creators covered (kept for API compatibility).
 */
export async function reconcileGroupInspiration(
  masterCampaignId: string,
): Promise<{ syncsRun: number; sourcesAdded: number; sourcesRemoved: number }> {
  try {
    const members = await prisma.campaign.findMany({
      where: { masterCampaignId, archivedAt: null },
      select: CAMPAIGN_GROUP_SELECT,
    });
    if (members.length === 0) {
      return { syncsRun: 0, sourcesAdded: 0, sourcesRemoved: 0 };
    }
    const memberIds = [...new Set(members.map((m) => m.userId))];
    const result = await syncCampaignSetInspiration(members, { removeStale: true });
    return {
      syncsRun: memberIds.length,
      sourcesAdded: result.added,
      sourcesRemoved: result.removed,
    };
  } catch (err) {
    console.error(
      `[brand-inspiration] reconcileGroupInspiration failed for ${masterCampaignId}:`,
      err,
    );
    return { syncsRun: 0, sourcesAdded: 0, sourcesRemoved: 0 };
  }
}

/**
 * Daily reconciliation for master campaign groups. Walks every master with
 * member campaigns and diffs each group against the corrected campaign scope
 * (including single-member groups, so stale rows from departed members get
 * cleaned up). Catches drift from missed lifecycle events.
 */
export async function reconcileAllGroupInspirations(): Promise<{
  groupsScanned: number;
  syncsRun: number;
  sourcesAdded: number;
  sourcesRemoved: number;
}> {
  let groupsScanned = 0;
  let syncsRun = 0;
  let sourcesAdded = 0;
  let sourcesRemoved = 0;

  const distinctMasters = await prisma.campaign.findMany({
    where: { masterCampaignId: { not: null }, archivedAt: null },
    select: { masterCampaignId: true },
    distinct: ["masterCampaignId"],
  });

  for (const { masterCampaignId } of distinctMasters) {
    if (!masterCampaignId) continue;
    try {
      const result = await reconcileGroupInspiration(masterCampaignId);
      if (result.syncsRun === 0 && result.sourcesAdded === 0 && result.sourcesRemoved === 0) {
        continue;
      }
      groupsScanned += 1;
      syncsRun += result.syncsRun;
      sourcesAdded += result.sourcesAdded;
      sourcesRemoved += result.sourcesRemoved;
    } catch (err) {
      console.error(
        `[brand-inspiration] group reconcile failed for master ${masterCampaignId}:`,
        err,
      );
    }
  }

  return { groupsScanned, syncsRun, sourcesAdded, sourcesRemoved };
}

// ─── Backwards compatibility ──────────────────────────────────────────────

/**
 * Legacy signature — takes a campaignId + creatorId. Looks up the campaign's
 * brand and delegates to syncBrandInspirationForCreator.
 * Kept so existing callers (invite accept, campaign connect) don't break.
 */
export async function autoAddBrandCreatorsAsInspirationSources(
  campaignId: string,
  newCreatorId: string,
): Promise<void> {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { brandId: true },
    });
    if (!campaign?.brandId) return;
    await syncBrandInspirationForCreator(campaign.brandId, newCreatorId);
  } catch (err) {
    console.error("[brand-inspiration] autoAdd (legacy) failed:", err);
  }
}
