/**
 * Brand ↔ creator inspiration lifecycle sync ("Same-Campaign Creators").
 *
 * Keeps CampaignRefreshLink rows (origin CAMPAIGN) in sync so that every
 * creator in a campaign group sees the accounts their campaign-mates actually
 * USE for that campaign. Idempotent and bidirectional — safe to call on any
 * lifecycle event without duplicates.
 *
 * SCOPE (fix for the over-sync bug): a handle qualifies for a campaign's
 * "Same-Campaign Creators" section when EITHER:
 *   - it is actually used by a PEER campaign in the same campaign group
 *     (attached via ConnectedAccount.campaignId, or targeted by a post of a
 *     peer campaign via PostTarget → ScheduledPost), OR
 *   - an admin assigned it to that campaign (or a peer) on Popular Creators
 *     (`PublicCreator.isPopular` + `popularCampaignId` in the peer set)
 *     — owner 2026-07-28: "it should be both of them".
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
  pickMostViralAccountPerCreator,
  NO_ACCOUNT_VIEW_SIGNAL,
  SYNCABLE_INSPIRATION_PLATFORMS,
  type AccountViewSignal,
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

/**
 * Synthetic owner id namespace for admin Popular Creators assignments. Real
 * campaign members never have a userId in this namespace, so own-account /
 * brand-owner exclusion in collectExpectedAccounts never drops an
 * admin-assigned handle (the reason the synthetic owner exists at all).
 */
const ADMIN_ASSIGNED_OWNER_PREFIX = "__admin_popular_assign__";

/**
 * A synthetic owner id that is UNIQUE PER HANDLE.
 *
 * It must never collide with a real `campaign.userId` (cuid) — that is what
 * keeps the exclusions above from dropping admin assignments. But it must ALSO
 * never collide with ANOTHER admin-assigned handle: pickMostViralAccountPerCreator
 * groups the expected set by `userId` and keeps exactly ONE account per group,
 * so a single shared synthetic owner collapsed a campaign's entire assigned set
 * down to one survivor. And because the keep-set (`expectedPcIds` below) is
 * derived from the POST-narrowing map while syncInspirationForAssignedCampaign
 * passes `removeStale: true`, the collapsed-away creators were not merely
 * skipped on add — their existing links were DELETED. (Measured 2026-07-29: 16
 * of 23 campaigns with an admin assignment had more than one assigned creator.)
 *
 * Per-handle owners are the fix rather than excluding admin rows from the
 * narrowing altogether, because that narrowing's real intent — "one account per
 * REAL creator", so a member's active IG and dormant TikTok don't both sync — is
 * unchanged: every genuine member row keeps its real userId and still groups
 * with that member's other accounts. Admin-assigned rows have no owner to group
 * by (most are external handles with no ConnectedAccount at all), so each one is
 * simply its own group: nothing to collapse against, nothing lost.
 */
function adminAssignedOwnerId(platform: Platform, username: string): string {
  return `${ADMIN_ASSIGNED_OWNER_PREFIX}#${accountKey(platform, username)}`;
}

// ─── Core: campaign-scoped account loading + diff sync ────────────────────

/** One "account used by campaign X" row, either leg (attachment or posting). */
type UsedAccountRow = {
  campaignId: string | null;
  userId: string;
  platform: Platform;
  username: string;
};

/**
 * Attachment leg — accounts currently attached to one of the campaigns.
 * Kept as its own (single, indexed) read so syncCampaignSetInspiration can
 * RE-RUN it just before the add writes (stale-snapshot guard for the
 * reconcile-vs-move race).
 */
async function loadAttachedAccountRows(
  campaignIds: string[],
): Promise<UsedAccountRow[]> {
  return prisma.connectedAccount.findMany({
    where: {
      campaignId: { in: campaignIds },
      disconnectedAt: null,
      platform: { in: SYNCABLE_INSPIRATION_PLATFORMS },
    },
    select: { userId: true, platform: true, username: true, campaignId: true },
  });
}

/** Posting leg — accounts targeted by one of the campaigns' posts. */
async function loadPostedAccountRows(
  campaignIds: string[],
): Promise<UsedAccountRow[]> {
  const posted = await prisma.postTarget.findMany({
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
  });
  return posted.map((t) => ({
    campaignId: t.scheduledPost.campaignId,
    userId: t.connectedAccount.userId,
    platform: t.connectedAccount.platform,
    username: t.connectedAccount.username,
  }));
}

/**
 * Pure combiner for both legs. Disconnected accounts are already filtered by
 * the loaders; placeholder/invalid usernames are excluded here and usernames
 * are normalized to lowercase.
 *
 * `allowedOwnerIds` is the owner set of the candidate campaigns — accounts
 * owned by anyone else are rejected. A stale/corrupt PostTarget (or
 * attachment) pointing at another brand's account must never sync a foreign
 * account into this campaign set.
 */
function combineUsedAccounts(
  attached: readonly UsedAccountRow[],
  posted: readonly UsedAccountRow[],
  allowedOwnerIds: ReadonlySet<string>,
): Map<string, ScopedAccount[]> {
  const byCampaign = new Map<string, ScopedAccount[]>();
  const seenPerCampaign = new Map<string, Set<string>>();
  const push = (row: UsedAccountRow) => {
    const { campaignId } = row;
    if (!campaignId) return;
    // Cross-brand safety: only accounts owned by one of this campaign set's
    // owners qualify — corrupt/stale references to foreign accounts are junk.
    if (!allowedOwnerIds.has(row.userId)) return;
    if (!isSyncableInspirationUsername(row.username)) return;
    const username = normalizeInspirationUsername(row.username);
    const key = `${row.userId}|${accountKey(row.platform, username)}`;
    let seen = seenPerCampaign.get(campaignId);
    if (!seen) {
      seen = new Set();
      seenPerCampaign.set(campaignId, seen);
    }
    if (seen.has(key)) return;
    seen.add(key);
    const list = byCampaign.get(campaignId) ?? [];
    list.push({ userId: row.userId, platform: row.platform, username });
    byCampaign.set(campaignId, list);
  };

  for (const row of attached) push(row);
  for (const row of posted) push(row);

  return byCampaign;
}

/**
 * Accounts actually USED by each of the given campaigns: attached
 * (ConnectedAccount.campaignId) or targeted by one of the campaign's posts
 * (PostTarget → ScheduledPost.campaignId). Also returns the raw posting-leg
 * rows so the caller can re-verify attachments freshly without re-reading
 * posts (posts can't "move" campaigns the way attachments can).
 */
async function loadAccountsUsedByCampaigns(
  campaignIds: string[],
  allowedOwnerIds: ReadonlySet<string>,
): Promise<{ byCampaign: Map<string, ScopedAccount[]>; postedRows: UsedAccountRow[] }> {
  if (campaignIds.length === 0) {
    return { byCampaign: new Map(), postedRows: [] };
  }
  const [attached, posted] = await Promise.all([
    loadAttachedAccountRows(campaignIds),
    loadPostedAccountRows(campaignIds),
  ]);
  return {
    byCampaign: combineUsedAccounts(attached, posted, allowedOwnerIds),
    postedRows: posted,
  };
}

/**
 * The accounts campaign C should see as inspiration: its PEER campaigns'
 * used accounts, minus C's own creator's accounts and excluded owners,
 * deduped by platform+username.
 */
function collectExpectedAccounts(
  campaign: CampaignGroupInfo,
  campaigns: readonly CampaignGroupInfo[],
  accountsByCampaign: ReadonlyMap<string, ScopedAccount[]>,
  excludeOwners: ReadonlySet<string>,
): ScopedAccount[] {
  const seen = new Set<string>();
  const expected: ScopedAccount[] = [];
  for (const peerId of peerCampaignIdsFor(campaign, campaigns)) {
    for (const acc of accountsByCampaign.get(peerId) ?? []) {
      if (acc.userId === campaign.userId) continue; // own accounts aren't inspiration
      if (excludeOwners.has(acc.userId)) continue;
      const key = accountKey(acc.platform, acc.username);
      if (seen.has(key)) continue;
      seen.add(key);
      expected.push(acc);
    }
  }
  return expected;
}

type AdminAssignedRow = {
  platform: Platform;
  username: string;
  popularCampaignId: string;
};

/**
 * Popular creators an admin assigned to one of `campaignIds` via the
 * Popular Creators "Assign to campaign…" control. These are the second leg of
 * Same-Campaign Creators (alongside live attachment/posting membership).
 */
async function loadAdminAssignedPopularCreators(
  campaignIds: string[],
): Promise<AdminAssignedRow[]> {
  if (campaignIds.length === 0) return [];
  const rows = await prisma.publicCreator.findMany({
    where: {
      isPopular: true,
      popularCampaignId: { in: campaignIds },
      platform: { in: SYNCABLE_INSPIRATION_PLATFORMS },
      handleDeadAt: null,
    },
    select: {
      platform: true,
      username: true,
      popularCampaignId: true,
    },
  });
  const out: AdminAssignedRow[] = [];
  for (const r of rows) {
    if (!r.popularCampaignId) continue;
    if (!isSyncableInspirationUsername(r.username)) continue;
    out.push({
      platform: r.platform,
      username: normalizeInspirationUsername(r.username),
      popularCampaignId: r.popularCampaignId,
    });
  }
  return out;
}

/**
 * The handles each of `ownerIds` OWNS, as `accountKey` sets.
 *
 * Only needed for the admin-assign leg's own-account exclusion (see
 * mergeAdminAssignedIntoExpected), so the read is skipped entirely when there
 * are no admin assignments to filter. Deliberately NOT filtered on
 * `disconnectedAt`: an account the member disconnected is still THEIRS, and
 * showing it back to them as "inspiration" is the same defect.
 */
async function loadOwnedHandleKeys(
  ownerIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const byOwner = new Map<string, Set<string>>();
  const ids = [...new Set(ownerIds)];
  if (ids.length === 0) return byOwner;
  const rows = await prisma.connectedAccount.findMany({
    where: {
      userId: { in: ids },
      platform: { in: SYNCABLE_INSPIRATION_PLATFORMS },
    },
    select: { userId: true, platform: true, username: true },
  });
  for (const row of rows) {
    if (!isSyncableInspirationUsername(row.username)) continue;
    const key = accountKey(row.platform, normalizeInspirationUsername(row.username));
    let set = byOwner.get(row.userId);
    if (!set) {
      set = new Set();
      byOwner.set(row.userId, set);
    }
    set.add(key);
  }
  return byOwner;
}

/**
 * Union admin-assigned popular creators into each receiving campaign's
 * expected set when their popularCampaignId is a peer of that campaign.
 *
 * `ownHandleKeysByOwner` (owner userId → owned `accountKey`s) applies
 * collectExpectedAccounts' own-account rule to this leg as well: the synthetic
 * owner ids are invisible to that function's `acc.userId === campaign.userId`
 * guard, so without this a member's OWN handle re-entered their OWN campaign as
 * inspiration whenever it was admin-assigned to the group — which
 * persistDerivedBrandCampaignAssignments does automatically for a creator's own
 * PLATFORM-sourced handle. Scoped per receiving campaign exactly like the guard
 * it mirrors: peers still see the handle, only its owner does not.
 *
 * The brand-owner exclusion (`excludeOwnerIds`) is deliberately NOT applied
 * here — bypassing it is the documented purpose of the synthetic owner, and an
 * admin assignment is an explicit curation act ("it should be both of them").
 */
function mergeAdminAssignedIntoExpected(
  receivingCampaigns: readonly CampaignGroupInfo[],
  campaigns: readonly CampaignGroupInfo[],
  expectedByCampaign: Map<string, ScopedAccount[]>,
  adminAssigned: readonly AdminAssignedRow[],
  ownHandleKeysByOwner: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  if (adminAssigned.length === 0) return;
  for (const c of receivingCampaigns) {
    const peerIds = new Set(peerCampaignIdsFor(c, campaigns));
    const ownHandleKeys = ownHandleKeysByOwner.get(c.userId);
    const list = expectedByCampaign.get(c.id) ?? [];
    const seen = new Set(
      list.map((a) => accountKey(a.platform, a.username)),
    );
    for (const pc of adminAssigned) {
      if (!peerIds.has(pc.popularCampaignId)) continue;
      const key = accountKey(pc.platform, pc.username);
      if (seen.has(key)) continue;
      if (ownHandleKeys?.has(key)) continue; // own accounts aren't inspiration
      seen.add(key);
      list.push({
        userId: adminAssignedOwnerId(pc.platform, pc.username),
        platform: pc.platform,
        username: pc.username,
      });
    }
    expectedByCampaign.set(c.id, list);
  }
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
  // set's campaign owners can qualify (see combineUsedAccounts).
  const campaignOwnerIds: ReadonlySet<string> = new Set(campaigns.map((c) => c.userId));
  const { byCampaign: accountsByCampaign, postedRows } =
    await loadAccountsUsedByCampaigns(campaignIds, campaignOwnerIds);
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

  // Expected accounts per campaign (deduped by platform+username): live
  // peer membership UNION admin Popular Creators assignments.
  const expectedByCampaign = new Map<string, ScopedAccount[]>();
  for (const c of receivingCampaigns) {
    expectedByCampaign.set(
      c.id,
      collectExpectedAccounts(c, campaigns, accountsByCampaign, excludeOwners),
    );
  }
  const adminAssigned = await loadAdminAssignedPopularCreators(campaignIds);
  // Handle ownership for the receiving campaigns' owners — the admin-assign
  // leg's own-account exclusion (see mergeAdminAssignedIntoExpected). One
  // indexed read, and only when there is an admin-assign leg at all.
  const ownHandleKeysByOwner =
    adminAssigned.length > 0
      ? await loadOwnedHandleKeys(receivingCampaigns.map((c) => c.userId))
      : new Map<string, Set<string>>();
  mergeAdminAssignedIntoExpected(
    receivingCampaigns,
    campaigns,
    expectedByCampaign,
    adminAssigned,
    ownHandleKeysByOwner,
  );
  const allExpected: AccountKey[] = [];
  for (const expected of expectedByCampaign.values()) {
    for (const acc of expected) {
      allExpected.push({ platform: acc.platform, username: acc.username });
    }
  }

  const { resolved: publicCreatorMap, failed: resolutionFailures } =
    await resolvePublicCreators(dedupeAccounts(allExpected));

  // Most-viral-account-per-creator selection (owner ruling 2026-07-23): when
  // one real creator contributes more than one qualifying account to the
  // SAME campaign's expected set (e.g. an active IG + a private/empty
  // TikTok), keep only the most viral one instead of syncing every account —
  // see lib/inspiration/campaign-scope.ts's AccountViewSignal /
  // pickMostViralAccountPerCreator doc comments for the ranking + the
  // maxVideoViews choice. Runs AFTER resolution (needs each candidate's real
  // scrape stats) but only narrows `expectedByCampaign` — every raw
  // candidate was already resolved/created above, so this does not change
  // resolutionFailures or the delete-blocking guard below.
  const viewSignals = await fetchAccountViewSignals(
    [...publicCreatorMap.values()].map((pc) => pc.id),
  );
  for (const c of receivingCampaigns) {
    const raw = expectedByCampaign.get(c.id) ?? [];
    const selected = pickMostViralAccountPerCreator(raw, (acc) => {
      const pc = publicCreatorMap.get(accountKey(acc.platform, acc.username));
      return pc ? (viewSignals.get(pc.id) ?? NO_ACCOUNT_VIEW_SIGNAL) : NO_ACCOUNT_VIEW_SIGNAL;
    });
    expectedByCampaign.set(c.id, selected);
  }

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

  // STALE-SNAPSHOT guard (reconcile-vs-move race): an account can be moved to
  // another campaign while this sync runs — the initial snapshot would then
  // re-add a link that the move's own reconcile just cleaned. Re-verify the
  // attachment leg with ONE fresh read just before the add writes, and skip
  // adds whose account no longer qualifies. Posting-derived expectations
  // can't go stale this way (posts don't move), so the posted snapshot is
  // reused. On failure, fall back to the snapshot (pre-guard behavior) —
  // never fail the whole sync over the refinement.
  let freshExpectedKeys: Map<string, Set<string>> | null = null;
  if (allExpected.length > 0) {
    try {
      const freshAttached = await loadAttachedAccountRows(campaignIds);
      const freshByCampaign = combineUsedAccounts(freshAttached, postedRows, campaignOwnerIds);
      const freshExpectedByCampaign = new Map<string, ScopedAccount[]>();
      for (const c of receivingCampaigns) {
        freshExpectedByCampaign.set(
          c.id,
          collectExpectedAccounts(c, campaigns, freshByCampaign, excludeOwners),
        );
      }
      // Admin assignments aren't attachment-leg; keep them in the fresh set
      // so the stale-snapshot guard does not skip their adds.
      mergeAdminAssignedIntoExpected(
        receivingCampaigns,
        campaigns,
        freshExpectedByCampaign,
        adminAssigned,
        ownHandleKeysByOwner,
      );
      freshExpectedKeys = new Map(
        [...freshExpectedByCampaign.entries()].map(([id, list]) => [
          id,
          new Set(list.map((acc) => accountKey(acc.platform, acc.username))),
        ]),
      );
    } catch (err) {
      console.error(
        "[brand-inspiration] fresh attachment re-verify failed — falling back to snapshot:",
        err,
      );
    }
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
      // pc.id is the ADOPTED identity row — the shared target's CURRENT row
      // when a target exists (mixed-case legacy rows included). Every
      // existing link for the handle resolves through that one target, so
      // keep-set and already-linked checks stay aligned with what links
      // actually render.
      expectedPcIds.add(pc.id);
      if (!existingMap.has(pc.id)) {
        // Skip adds that failed the fresh re-verify (account moved away
        // mid-run). Deliberately NOT removed from the keep-set: removal of
        // its now-stale links converges on the next reconcile.
        if (freshExpectedKeys && !freshExpectedKeys.get(c.id)?.has(key)) continue;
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

  return syncCampaignSetInspiration(await withFullMasterGroups(brandCampaigns), {
    excludeOwnerIds: [brandId],
    removeStale: true,
  });
}

/**
 * Expand a campaign set so every master-replica group it touches is present
 * IN FULL. 43 active campaigns are both branded AND replicas; when the
 * master (or a sibling) is brandless, `WHERE brandId = B` gives the branded
 * replica no peers at all, so this pass deletes exactly the links the group
 * pass adds — and the two run in the same nightly `Promise.all`. Loading the
 * whole group makes both passes reconcile the same unit instead.
 */
async function withFullMasterGroups(
  campaigns: CampaignGroupInfo[],
): Promise<CampaignGroupInfo[]> {
  const masterIds = new Set<string>();
  for (const c of campaigns) {
    const m = c.masterCampaignId ?? (c.isMaster ? c.id : null);
    if (m) masterIds.add(m);
  }
  if (masterIds.size === 0) return campaigns;
  const ids = [...masterIds];
  const group = await prisma.campaign.findMany({
    where: {
      archivedAt: null,
      OR: [{ id: { in: ids } }, { masterCampaignId: { in: ids } }],
    },
    select: CAMPAIGN_GROUP_SELECT,
  });
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  for (const c of group) if (!byId.has(c.id)) byId.set(c.id, c);
  return [...byId.values()];
}

/**
 * Reconcile a single brand immediately (e.g. after an account is detached
 * from a campaign) instead of waiting for the daily cron. Error-safe.
 */
export async function reconcileBrandInspiration(
  brandId: string,
): Promise<{ added: number; removed: number; ok: boolean }> {
  try {
    const result = await reconcileOneBrand(brandId);
    return { ...result, ok: true };
  } catch (err) {
    console.error(
      `[brand-inspiration] reconcileBrandInspiration failed for ${brandId}:`,
      err,
    );
    // Swallowed for resilience (lifecycle callers must not fail on cleanup),
    // but flagged — routes surface `ok: false` as a non-fatal warning instead
    // of silently reporting success while stale links remain.
    return { added: 0, removed: 0, ok: false };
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
 * `resolved` holds ONE identity row per account key: the shared
 * RefreshTarget's CURRENT PublicCreator row when a target exists (mixed-case
 * legacy rows included), else the exact-lowercase row (created on demand).
 *
 * `failed` counts accounts whose resolution threw: a non-zero value means the
 * map is INCOMPLETE, so the caller must NOT run the diff-based delete (an
 * incomplete keep-set would mass-delete legitimate CAMPAIGN rows). Successful
 * resolutions in `resolved` may still be upserted.
 */
type PublicCreatorResolution = { resolved: PublicCreatorMap; failed: number };

/**
 * Mirror of lib/refresh/targets.ts `publicCreatorDedupKey` — kept local so
 * test mocks of that module don't have to re-export it. The format is a DB
 * key (RefreshTarget.dedupKey) and cannot change without a data migration.
 */
function publicCreatorDedupKeyFor(platform: Platform, username: string): string {
  return `pc:${platform}:${username.toLowerCase()}`;
}

async function resolvePublicCreators(
  accounts: AccountKey[],
): Promise<PublicCreatorResolution> {
  const resolved: PublicCreatorMap = new Map();
  if (accounts.length === 0) return { resolved, failed: 0 };

  // Identity resolution goes through RefreshTarget.dedupKey — the lowercased,
  // UNIQUELY-INDEXED handle identity of the refresh system. A target's
  // current PublicCreator row is ADOPTED as the identity: every existing link
  // for the handle renders through that ONE target, so adopting keeps the
  // keep-set exactly aligned with what links resolve to (legacy mixed-case
  // rows included) — and the lookup is an indexed `IN`, not a
  // case-insensitive scan (PublicCreator.username has no lower() index).
  const accountByDedupKey = new Map<string, AccountKey>(
    accounts.map((a) => [publicCreatorDedupKeyFor(a.platform, a.username), a]),
  );
  try {
    const targets = await prisma.refreshTarget.findMany({
      where: { dedupKey: { in: [...accountByDedupKey.keys()] } },
      select: { dedupKey: true, publicCreatorId: true },
    });
    for (const t of targets) {
      const acc = accountByDedupKey.get(t.dedupKey);
      // A target without a row is anomalous — fall through to the upsert
      // path below (the link step's repair-only write re-adopts the row).
      if (!acc || !t.publicCreatorId) continue;
      resolved.set(accountKey(acc.platform, acc.username), {
        id: t.publicCreatorId,
        platform: acc.platform,
        username: acc.username,
      });
    }
  } catch (err) {
    // Lookup outage — every account counts as failed so the caller's
    // delete-blocking guard kicks in (an unknown identity set is an unsafe
    // keep-set).
    console.error("[brand-inspiration] refresh target lookup failed:", err);
    return { resolved, failed: accounts.length };
  }

  let failed = 0;
  for (const a of accounts) {
    const key = accountKey(a.platform, a.username);
    if (resolved.has(key)) continue;
    try {
      // No target yet → no links exist for this handle, so nothing can be
      // orphaned. ADOPT an existing row for the handle CASE-INSENSITIVELY
      // (a legacy target-less mixed-case PublicCreator shares the
      // lower(username) identity of this lowercase-normalized handle) instead
      // of forking a parallel lowercase row that shadows it — the lookup is
      // backed by the lower(username) index. Only a genuinely-new handle
      // creates the exact-lowercase row, atomically (race-safe on the
      // lowercase key) via the @@unique([platform, username]) index, same as
      // the manual-add route. Non-repointing invariant preserved: no existing
      // row's identity is moved — the link step just anchors a NEW target on
      // whichever row already represents the handle.
      const existingPc = await prisma.publicCreator.findFirst({
        where: {
          platform: a.platform,
          username: { equals: a.username, mode: "insensitive" as const },
        },
        select: { id: true, username: true },
      });
      const pc =
        existingPc ??
        (await prisma.publicCreator.upsert({
          where: {
            platform_username: { platform: a.platform, username: a.username },
          },
          create: { platform: a.platform, username: a.username },
          update: {},
        }));
      resolved.set(key, { id: pc.id, platform: a.platform, username: a.username });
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
  return { resolved, failed };
}

/**
 * View-signal lookup for the given PublicCreator ids (see AccountViewSignal
 * in lib/inspiration/campaign-scope.ts). Two indexed IN queries regardless of
 * candidate-set size — `maxVideoViews` and `scrapeError` are plain scalars
 * already maintained by the popular-creator sync, and "has any video" is a
 * grouped count over THESE creators' videos only.
 *
 * Not `_count: { select: { videos: true } }`: Prisma compiles a relation count
 * to a GROUP BY over the whole child table, so that read counted all 61,031
 * PublicCreatorVideo rows to answer for 2 to 17 creators (192 to 1,016 ms mean
 * and 11,098 to 18,085 buffers a call in production; 2026-11-16 audit, R2).
 */
async function fetchAccountViewSignals(
  publicCreatorIds: readonly string[],
): Promise<Map<string, AccountViewSignal>> {
  const map = new Map<string, AccountViewSignal>();
  const ids = [...new Set(publicCreatorIds)];
  if (ids.length === 0) return map;
  const [rows, videoGroups] = await Promise.all([
    prisma.publicCreator.findMany({
      where: { id: { in: ids } },
      select: { id: true, maxVideoViews: true, scrapeError: true },
    }),
    prisma.publicCreatorVideo.groupBy({
      by: ["creatorId"],
      where: { creatorId: { in: ids } },
      _count: { _all: true },
    }),
  ]);
  // A creator with no videos has no group.
  const withVideos = new Set(videoGroups.map((g) => g.creatorId));
  for (const row of rows) {
    map.set(row.id, {
      hasVideos: withVideos.has(row.id),
      hasError: row.scrapeError !== null,
      viewSignal: row.maxVideoViews,
    });
  }
  return map;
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


/**
 * Re-sync Same-Campaign Creators for the peer group of `campaignId` after an
 * admin Popular Creators campaign assignment (or clear). Uses removeStale so
 * a creator whose popularCampaignId moved away drops out of the old group.
 * Never throws — assignment writes must not fail on inspiration sync.
 */
export async function syncInspirationForAssignedCampaign(
  campaignId: string,
): Promise<void> {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        ...CAMPAIGN_GROUP_SELECT,
        brandId: true,
        archivedAt: true,
      },
    });
    if (!campaign || campaign.archivedAt) return;

    const masterId =
      campaign.masterCampaignId ?? (campaign.isMaster ? campaign.id : null);
    let group: CampaignGroupInfo[];
    if (masterId) {
      group = await prisma.campaign.findMany({
        where: {
          archivedAt: null,
          OR: [{ id: masterId }, { masterCampaignId: masterId }],
        },
        select: CAMPAIGN_GROUP_SELECT,
      });
    } else if (campaign.brandId) {
      group = await prisma.campaign.findMany({
        where: { brandId: campaign.brandId, archivedAt: null },
        select: CAMPAIGN_GROUP_SELECT,
      });
    } else {
      group = [campaign];
    }

    await syncCampaignSetInspiration(group, {
      excludeOwnerIds: campaign.brandId ? [campaign.brandId] : [],
      removeStale: true,
    });
  } catch (err) {
    console.error(
      "[brand-inspiration] syncInspirationForAssignedCampaign failed:",
      err,
    );
  }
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
): Promise<{
  syncsRun: number;
  sourcesAdded: number;
  sourcesRemoved: number;
  ok: boolean;
}> {
  try {
    // THE MASTER IS PART OF ITS OWN GROUP. A master's masterCampaignId is
    // NULL, so `WHERE masterCampaignId = M` excluded it — which made
    // peerCampaignIdsFor(replica, members) contain replicas only, and
    // mergeAdminAssignedIntoExpected's `peerIds.has(pc.popularCampaignId)`
    // false for every popular creator an admin assigned TO THE MASTER (21 of
    // the 23 campaigns holding an assignment are brandless masters). With
    // removeStale: true this nightly pass then DELETED the replica links that
    // syncInspirationForAssignedCampaign correctly created at assign time.
    // Same group shape as syncInspirationForAssignedCampaign — the two must
    // agree on what "the group" is, or they undo each other.
    // NOTE: this also makes the master a link RECIPIENT for the first time,
    // so its own genuinely-stale origin=CAMPAIGN rows are finally removed.
    const members = await prisma.campaign.findMany({
      where: {
        archivedAt: null,
        OR: [{ id: masterCampaignId }, { masterCampaignId }],
      },
      select: CAMPAIGN_GROUP_SELECT,
    });
    if (members.length === 0) {
      return { syncsRun: 0, sourcesAdded: 0, sourcesRemoved: 0, ok: true };
    }
    const memberIds = [...new Set(members.map((m) => m.userId))];
    const result = await syncCampaignSetInspiration(members, { removeStale: true });
    return {
      syncsRun: memberIds.length,
      sourcesAdded: result.added,
      sourcesRemoved: result.removed,
      ok: true,
    };
  } catch (err) {
    console.error(
      `[brand-inspiration] reconcileGroupInspiration failed for ${masterCampaignId}:`,
      err,
    );
    // Swallowed for resilience (cron/lifecycle callers), but flagged — routes
    // surface `ok: false` as a non-fatal warning instead of silent success.
    return { syncsRun: 0, sourcesAdded: 0, sourcesRemoved: 0, ok: false };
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
