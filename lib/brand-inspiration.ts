/**
 * Brand ↔ creator inspiration lifecycle sync.
 *
 * Keeps `InspirationSource` rows in sync with `BrandMembership` +
 * `ConnectedAccount` state so that every creator in a brand sees every other
 * brand creator's social accounts in their inspiration panel. Idempotent and
 * bidirectional — safe to call on any lifecycle event without duplicates.
 *
 * Lifecycle events that should fire these helpers:
 *   - Creator joins brand (BrandMembership created) → syncBrandInspirationForCreator
 *   - Creator connects a new social account → syncBrandInspirationForCreator
 *   - Creator disconnects a social account → removeCreatorFromBrandInspiration (scoped)
 *   - Creator leaves brand → removeCreatorFromBrandInspiration + clearBrandInspirationForCreator
 *   - Reconciliation cron (daily) → reconcileAllBrandInspirations
 *   - Creator joins / groups under a master (no brand) → syncGroupInspirationForCreator
 *   - Creator connects account in a master group → syncAllGroupInspirationsForCreator
 *   - Group reconciliation cron (daily) → reconcileAllGroupInspirations
 */
import { prisma } from "@/lib/prisma";
import { stampInspirationCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { dualWriteInspirationSourceLink } from "@/lib/refresh/targets";
import type { Platform } from "@prisma/client";

type AccountKey = { platform: Platform; username: string };

function accountKey(platform: Platform, username: string): string {
  return `${platform}:${username.toLowerCase()}`;
}

/**
 * Sync inspiration sources between this creator and all OTHER creators in the
 * brand. Idempotent and bidirectional. Works for ANY brand-creator pair.
 *
 * - Adds this creator's connected accounts to all other brand creators' campaigns
 * - Adds all other brand creators' connected accounts to THIS creator's campaign
 */
export async function syncBrandInspirationForCreator(
  brandId: string,
  creatorId: string,
): Promise<void> {
  try {
    // Membership is the source of truth for "who is in this brand".
    const memberships = await prisma.brandMembership.findMany({
      where: { brandId },
      select: { creatorId: true },
    });
    const memberIds = memberships.map((m) => m.creatorId);

    // Creator may not have a BrandMembership yet (legacy: only had a brand campaign),
    // so also consider campaign.userId.
    const brandCampaigns = await prisma.campaign.findMany({
      where: { brandId },
      select: { id: true, userId: true },
    });

    const allBrandCreatorIds = new Set<string>(memberIds);
    for (const c of brandCampaigns) allBrandCreatorIds.add(c.userId);
    // Brand owner accounts should not be cross-posted as inspiration either way.
    allBrandCreatorIds.delete(brandId);

    if (!allBrandCreatorIds.has(creatorId)) return;

    const otherCreatorIds = [...allBrandCreatorIds].filter((id) => id !== creatorId);
    if (otherCreatorIds.length === 0) return;

    // This creator's brand campaigns (where this creator is the owner)
    const thisCreatorCampaigns = brandCampaigns.filter((c) => c.userId === creatorId);
    const thisCampaignIds = thisCreatorCampaigns.map((c) => c.id);

    // Other creators' brand campaigns
    const otherCreatorCampaigns = brandCampaigns.filter((c) =>
      otherCreatorIds.includes(c.userId),
    );
    const otherCampaignIds = otherCreatorCampaigns.map((c) => c.id);

    // Load connected accounts for both sides in parallel (avoid N+1)
    const [thisCreatorAccounts, otherCreatorsAccounts] = await Promise.all([
      prisma.connectedAccount.findMany({
        where: { userId: creatorId, disconnectedAt: null },
        select: { platform: true, username: true },
      }),
      prisma.connectedAccount.findMany({
        where: { userId: { in: otherCreatorIds }, disconnectedAt: null },
        select: { platform: true, username: true },
      }),
    ]);

    // Dedupe accounts by (platform, username)
    const thisAccounts = dedupeAccounts(thisCreatorAccounts);
    const otherAccounts = dedupeAccounts(otherCreatorsAccounts);

    // Upsert PublicCreator for every distinct account we'll reference.
    const allAccounts = dedupeAccounts([...thisAccounts, ...otherAccounts]);
    const publicCreatorMap = await upsertPublicCreators(allAccounts);

    // 1. This creator's accounts → every other brand creator's campaign
    for (const campaignId of otherCampaignIds) {
      for (const acc of thisAccounts) {
        const pc = publicCreatorMap.get(accountKey(acc.platform, acc.username));
        if (!pc) continue;
        await upsertInspirationSource(campaignId, pc.id, acc.platform, acc.username);
      }
    }

    // 2. Other creators' accounts → this creator's campaigns
    for (const campaignId of thisCampaignIds) {
      for (const acc of otherAccounts) {
        const pc = publicCreatorMap.get(accountKey(acc.platform, acc.username));
        if (!pc) continue;
        await upsertInspirationSource(campaignId, pc.id, acc.platform, acc.username);
      }
    }
  } catch (err) {
    // Never block the caller's lifecycle event on inspiration-sync failures.
    console.error("[brand-inspiration] syncBrandInspirationForCreator failed:", err);
  }
}

/**
 * Remove this creator's social accounts from all OTHER brand creators'
 * inspiration sources.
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
    const pcs = await prisma.publicCreator.findMany({
      where: {
        OR: accountsToRemove.map((a) => ({
          platform: a.platform,
          username: a.username,
        })),
      },
      select: { id: true, platform: true, username: true },
    });
    const pcIds = pcs.map((p) => p.id);
    if (pcIds.length === 0) return;

    await prisma.inspirationSource.deleteMany({
      where: {
        campaignId: { in: otherCampaignIds },
        publicCreatorId: { in: pcIds },
      },
    });
  } catch (err) {
    console.error("[brand-inspiration] removeCreatorFromBrandInspiration failed:", err);
  }
}

/**
 * Remove all OTHER brand creators from THIS creator's campaigns' inspiration
 * sources. Used when the creator leaves the brand entirely.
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

    // Gather every other brand creator's connected account → PublicCreator.
    const brandMemberCampaigns = await prisma.campaign.findMany({
      where: { brandId, userId: { not: creatorId } },
      select: { userId: true },
    });
    const otherCreatorIds = [
      ...new Set(brandMemberCampaigns.map((c) => c.userId).filter((id) => id !== brandId)),
    ];
    if (otherCreatorIds.length === 0) return;

    const otherAccounts = await prisma.connectedAccount.findMany({
      where: { userId: { in: otherCreatorIds } },
      select: { platform: true, username: true },
    });
    const deduped = dedupeAccounts(otherAccounts);
    if (deduped.length === 0) return;

    const pcs = await prisma.publicCreator.findMany({
      where: {
        OR: deduped.map((a) => ({ platform: a.platform, username: a.username })),
      },
      select: { id: true },
    });
    const pcIds = pcs.map((p) => p.id);
    if (pcIds.length === 0) return;

    await prisma.inspirationSource.deleteMany({
      where: {
        campaignId: { in: thisCampaignIds },
        publicCreatorId: { in: pcIds },
      },
    });
  } catch (err) {
    console.error("[brand-inspiration] clearBrandInspirationForCreator failed:", err);
  }
}

/**
 * Daily reconciliation — walks all brand memberships and ensures inspiration
 * sources match current state. Batches reads to avoid N+1.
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
  // Load all data for this brand in batched queries.
  const [brandCampaigns, memberships] = await Promise.all([
    prisma.campaign.findMany({
      where: { brandId },
      select: { id: true, userId: true },
    }),
    prisma.brandMembership.findMany({
      where: { brandId },
      select: { creatorId: true },
    }),
  ]);

  // Expected creators = campaign.userId (excl. brand owner) ∪ membership.creatorId.
  const expectedCreatorIds = new Set<string>();
  for (const c of brandCampaigns) {
    if (c.userId !== brandId) expectedCreatorIds.add(c.userId);
  }
  for (const m of memberships) expectedCreatorIds.add(m.creatorId);

  if (expectedCreatorIds.size === 0) {
    return { added: 0, removed: 0 };
  }

  const creatorIds = [...expectedCreatorIds];
  const campaignIds = brandCampaigns.map((c) => c.id);

  // All connected accounts for brand creators
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: { in: creatorIds }, disconnectedAt: null },
    select: { userId: true, platform: true, username: true },
  });

  // Group accounts by creator
  const accountsByCreator = new Map<string, AccountKey[]>();
  for (const a of accounts) {
    const list = accountsByCreator.get(a.userId) ?? [];
    list.push({ platform: a.platform, username: a.username });
    accountsByCreator.set(a.userId, list);
  }

  // Distinct account set (global for this brand)
  const allAccounts = dedupeAccounts(
    accounts.map((a) => ({ platform: a.platform, username: a.username })),
  );
  const publicCreatorMap = await upsertPublicCreators(allAccounts);

  // Build map: creatorId → set of PublicCreator.id
  const pcIdsByCreator = new Map<string, Set<string>>();
  for (const [creatorId, accs] of accountsByCreator.entries()) {
    const set = new Set<string>();
    for (const a of accs) {
      const pc = publicCreatorMap.get(accountKey(a.platform, a.username));
      if (pc) set.add(pc.id);
    }
    pcIdsByCreator.set(creatorId, set);
  }

  // Compute expected state: for each campaign owned by creator X, expected
  // PublicCreator IDs = union of PublicCreators from every OTHER brand creator.
  const campaignOwners = new Map<string, string>();
  for (const c of brandCampaigns) campaignOwners.set(c.id, c.userId);

  const expected = new Map<string, Set<string>>(); // campaignId → Set<pcId>
  for (const c of brandCampaigns) {
    const expectedForCampaign = new Set<string>();
    for (const otherCreatorId of creatorIds) {
      if (otherCreatorId === c.userId) continue;
      const pcIds = pcIdsByCreator.get(otherCreatorId);
      if (!pcIds) continue;
      for (const id of pcIds) expectedForCampaign.add(id);
    }
    expected.set(c.id, expectedForCampaign);
  }

  // Load all existing InspirationSource rows for this brand's campaigns
  const existing = await prisma.inspirationSource.findMany({
    where: { campaignId: { in: campaignIds } },
    select: { id: true, campaignId: true, publicCreatorId: true, platform: true, username: true },
  });

  const existingByCampaign = new Map<string, Map<string, { id: string }>>();
  for (const row of existing) {
    if (!row.publicCreatorId) continue;
    let map = existingByCampaign.get(row.campaignId);
    if (!map) {
      map = new Map();
      existingByCampaign.set(row.campaignId, map);
    }
    map.set(row.publicCreatorId, { id: row.id });
  }

  // Diff: additions and removals
  const toAdd: Array<{
    campaignId: string;
    publicCreatorId: string;
    platform: Platform;
    username: string;
  }> = [];
  const toRemove: string[] = []; // InspirationSource.id list

  // Reverse PublicCreator map for (platform, username) lookup when building adds
  const pcIdToInfo = new Map<string, { platform: Platform; username: string }>();
  for (const [_key, pc] of publicCreatorMap.entries()) {
    pcIdToInfo.set(pc.id, { platform: pc.platform, username: pc.username });
  }

  for (const [campaignId, expectedSet] of expected.entries()) {
    const existingMap = existingByCampaign.get(campaignId) ?? new Map();

    // Missing (expected but not in db) → add
    for (const pcId of expectedSet) {
      if (!existingMap.has(pcId)) {
        const info = pcIdToInfo.get(pcId);
        if (info) {
          toAdd.push({
            campaignId,
            publicCreatorId: pcId,
            platform: info.platform,
            username: info.username,
          });
        }
      }
    }

    // Orphaned (in db but not expected AND owner has no matching account) → remove
    // Only remove rows that originated from brand-sync; heuristic: if the pcId
    // corresponds to one of the brand-creator accounts we tracked, it was ours
    // to manage. This avoids nuking manually-added inspiration sources.
    const ownerCreatorId = campaignOwners.get(campaignId);
    for (const [pcId, row] of existingMap.entries()) {
      if (expectedSet.has(pcId)) continue;
      // Is this pcId associated with any current brand creator (other than owner)?
      let belongsToBrandCreator = false;
      for (const [otherId, pcSet] of pcIdsByCreator.entries()) {
        if (otherId === ownerCreatorId) continue;
        if (pcSet.has(pcId)) {
          belongsToBrandCreator = true;
          break;
        }
      }
      // Also: if PublicCreator matches an account of a creator who USED to be
      // in the brand but is no longer, we still want to remove it — but we
      // only know that via a historical lookup. Since we're reconciling to
      // "expected" which already reflects current state, any pc that matches
      // a PublicCreator of a past brand creator still in publicCreatorMap
      // won't appear here (they won't be in pcIdsByCreator). So we rely on
      // the `platform+username` on the InspirationSource row matching a known
      // past brand-creator account — but without historical data, we instead
      // remove any orphan whose (platform, username) matches a PublicCreator
      // we know is a social account (any brand creator past or present). For
      // safety, we only remove if belongsToBrandCreator is false AND the row
      // has a legacy platform/username that looks like a brand-creator
      // leftover. To keep the behavior predictable and scope-limited, we
      // remove the orphan only when the PublicCreator is in our reconcile
      // space (i.e. was recently referenced by a brand creator) — this covers
      // the common drift cases (disconnected account, left-brand creator).
      if (!belongsToBrandCreator && pcIdToInfo.has(pcId)) {
        toRemove.push(row.id);
      }
    }
  }

  // Execute adds + removes (in a transaction for atomicity)
  if (toAdd.length === 0 && toRemove.length === 0) {
    return { added: 0, removed: 0 };
  }

  await prisma.$transaction(async (tx) => {
    for (const row of toAdd) {
      await tx.inspirationSource
        .upsert({
          where: {
            campaignId_publicCreatorId: {
              campaignId: row.campaignId,
              publicCreatorId: row.publicCreatorId,
            },
          },
          create: { ...row, origin: "CAMPAIGN" },
          update: {},
        })
        .catch(() => {
          // Ignore unique constraint races
        });
    }
    if (toRemove.length > 0) {
      await tx.inspirationSource.deleteMany({
        where: { id: { in: toRemove } },
      });
    }
  });

  return { added: toAdd.length, removed: toRemove.length };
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

async function upsertPublicCreators(
  accounts: AccountKey[],
): Promise<Map<string, { id: string; platform: Platform; username: string }>> {
  const map = new Map<string, { id: string; platform: Platform; username: string }>();
  for (const a of accounts) {
    try {
      const pc = await prisma.publicCreator.upsert({
        where: {
          platform_username: { platform: a.platform, username: a.username },
        },
        create: { platform: a.platform, username: a.username },
        update: {},
      });
      map.set(accountKey(a.platform, a.username), {
        id: pc.id,
        platform: a.platform,
        username: a.username,
      });
    } catch {
      // Ignore individual upsert failures — continue with the rest.
    }
  }
  return map;
}

async function upsertInspirationSource(
  campaignId: string,
  publicCreatorId: string,
  platform: Platform,
  username: string,
): Promise<void> {
  await prisma.inspirationSource
    .upsert({
      where: {
        campaignId_publicCreatorId: { campaignId, publicCreatorId },
      },
      create: { campaignId, publicCreatorId, platform, username, origin: "CAMPAIGN" },
      update: {},
    })
    .catch(() => {
      // Ignore unique constraint violations
    });
  // Fill-if-null niche stamp so the admin inspiration panel shows the
  // campaign-derived niche without a manual "Assign to campaign" click.
  await stampInspirationCreatorNicheFromCampaign(campaignId, publicCreatorId);
  await dualWriteInspirationSourceLink({
    campaignId,
    publicCreatorId,
    platform,
    username,
    origin: "CAMPAIGN",
  });
}

/**
 * GROUP-scoped inspiration sync — the brandless-master analogue of
 * syncBrandInspirationForCreator. Members of one master campaign group (rows
 * with masterCampaignId = the master) become each other's inspiration sources
 * even when no brand org exists (standalone masters, owner 2026-07-01).
 * Idempotent + bidirectional; errors never block the caller.
 */
export async function syncGroupInspirationForCreator(
  masterCampaignId: string,
  creatorId: string,
): Promise<void> {
  try {
    const members = await prisma.campaign.findMany({
      where: { masterCampaignId, archivedAt: null },
      select: { id: true, userId: true },
    });
    const memberIds = [...new Set(members.map((m) => m.userId))];
    if (!memberIds.includes(creatorId) || memberIds.length < 2) return;
    const otherIds = memberIds.filter((id) => id !== creatorId);

    const [mine, theirs] = await Promise.all([
      prisma.connectedAccount.findMany({
        where: { userId: creatorId, disconnectedAt: null },
        select: { platform: true, username: true },
      }),
      prisma.connectedAccount.findMany({
        where: { userId: { in: otherIds }, disconnectedAt: null },
        select: { platform: true, username: true },
      }),
    ]);
    const myAccounts = dedupeAccounts(mine);
    const otherAccounts = dedupeAccounts(theirs);
    const pcMap = await upsertPublicCreators(
      dedupeAccounts([...myAccounts, ...otherAccounts]),
    );

    const myCampaignIds = members
      .filter((m) => m.userId === creatorId)
      .map((m) => m.id);
    const otherCampaignIds = members
      .filter((m) => m.userId !== creatorId)
      .map((m) => m.id);

    for (const campaignId of otherCampaignIds) {
      for (const acc of myAccounts) {
        const pc = pcMap.get(accountKey(acc.platform, acc.username));
        if (pc) await upsertInspirationSource(campaignId, pc.id, acc.platform, acc.username);
      }
    }
    for (const campaignId of myCampaignIds) {
      for (const acc of otherAccounts) {
        const pc = pcMap.get(accountKey(acc.platform, acc.username));
        if (pc) await upsertInspirationSource(campaignId, pc.id, acc.platform, acc.username);
      }
    }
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
 * Daily reconciliation for standalone master campaign groups (brandId null).
 * Walks every master with 2+ member campaigns and re-runs the bidirectional
 * inspiration sync for each member. Catches drift from missed lifecycle
 * events (pre-feature groups, OAuth paths that skipped group sync, etc.).
 */

/**
 * Reconcile inspiration for a single master campaign group. Idempotent.
 */
export async function reconcileGroupInspiration(
  masterCampaignId: string,
): Promise<{ syncsRun: number }> {
  let syncsRun = 0;
  try {
    const members = await prisma.campaign.findMany({
      where: { masterCampaignId, archivedAt: null },
      select: { userId: true },
    });
    const memberIds = [...new Set(members.map((m) => m.userId))];
    for (const userId of memberIds) {
      await syncGroupInspirationForCreator(masterCampaignId, userId);
      syncsRun += 1;
    }
  } catch (err) {
    console.error(
      `[brand-inspiration] reconcileGroupInspiration failed for ${masterCampaignId}:`,
      err,
    );
  }
  return { syncsRun };
}

export async function reconcileAllGroupInspirations(): Promise<{
  groupsScanned: number;
  syncsRun: number;
}> {
  let groupsScanned = 0;
  let syncsRun = 0;

  const distinctMasters = await prisma.campaign.findMany({
    where: { masterCampaignId: { not: null }, archivedAt: null },
    select: { masterCampaignId: true },
    distinct: ["masterCampaignId"],
  });

  for (const { masterCampaignId } of distinctMasters) {
    if (!masterCampaignId) continue;
    try {
      const members = await prisma.campaign.findMany({
        where: { masterCampaignId, archivedAt: null },
        select: { userId: true },
      });
      const memberIds = [...new Set(members.map((m) => m.userId))];
      if (memberIds.length < 2) continue;

      groupsScanned += 1;
      for (const userId of memberIds) {
        await syncGroupInspirationForCreator(masterCampaignId, userId);
        syncsRun += 1;
      }
    } catch (err) {
      console.error(
        `[brand-inspiration] group reconcile failed for master ${masterCampaignId}:`,
        err,
      );
    }
  }

  return { groupsScanned, syncsRun };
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
