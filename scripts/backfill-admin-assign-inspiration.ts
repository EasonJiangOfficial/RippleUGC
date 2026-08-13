/**
 * Restore the "Same-Campaign Creators" links that the admin-assign collapse
 * destroyed (F2, fixed in lib/brand-inspiration.ts on 2026-07-29).
 *
 * ─── DRY RUN IS THE DEFAULT ─────────────────────────────────────────────────
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx -r dotenv/config \
 *     scripts/backfill-admin-assign-inspiration.ts             # report only
 *   ... scripts/backfill-admin-assign-inspiration.ts --apply   # writes
 *
 * Nothing is written without `--apply`. It ships un-run — the owner decides.
 *
 * ─── Why a script at all: the daily reconciler CANNOT do this ───────────────
 *
 * Every admin Popular Creators assignment was stamped with the SAME synthetic
 * owner id, so pickMostViralAccountPerCreator (which keeps one account per
 * userId) collapsed a campaign's whole assigned set to one survivor, and the
 * post-narrowing keep-set then deleted the rest. The fix restores the correct
 * expected set — but only for campaigns something actually re-syncs.
 *
 * Measured read-only on 2026-07-29: 21 of the 23 campaigns holding an
 * assignment are BRANDLESS MASTER campaigns (`brandId: null`, `isMaster`), and
 * NEITHER daily reconciler reaches their assign leg:
 *
 *   - reconcileAllBrandInspirations only walks campaigns with `brandId != null`.
 *   - reconcileGroupInspiration loads `members = campaigns WHERE
 *     masterCampaignId = <master>` — the MASTER ITSELF IS NOT IN THAT SET. So
 *     for every replica, peerCampaignIdsFor(replica, members) contains only
 *     replica ids, and mergeAdminAssignedIntoExpected's
 *     `peerIds.has(pc.popularCampaignId)` is false for an assignment made to
 *     the master. The admin-assign leg is structurally invisible to it.
 *
 * So the fix alone self-heals only the brand-linked campaigns (1 of 23). The
 * remaining ones need the ASSIGN-time entry point, which builds the group
 * INCLUDING the master: syncInspirationForAssignedCampaign. That is exactly
 * what `--apply` calls, once per distinct `popularCampaignId` — the real
 * production path, idempotent, no bespoke write logic here.
 *
 * (Making the group reconciler include its own master would fix this
 * permanently, but it would also turn the master into a link RECIPIENT for the
 * first time — a separate behaviour change with its own blast radius, so it is
 * deliberately NOT bundled into the data restore.)
 *
 * ─── What --apply will also REMOVE ─────────────────────────────────────────
 *
 * syncInspirationForAssignedCampaign passes `removeStale: true`, so it is a
 * full reconcile of the affected campaign sets, not an add-only pass:
 *
 *   - It deletes the own-account links the same fix made stale (F4): an
 *     origin=CAMPAIGN link from a campaign to a handle its OWN owner owns.
 *     10 such links measured on 2026-07-29 — enumerated by the dry run.
 *   - It also deletes any OTHER genuinely-stale origin=CAMPAIGN row in those
 *     campaign sets (an account detached, a member who left) that no reconcile
 *     has cleaned yet. Those are correct deletions, but this dry run does NOT
 *     enumerate them: predicting them would mean re-implementing
 *     syncCampaignSetInspiration's whole keep-set here, and a second
 *     implementation that drifts from the real one is worse than an honest
 *     unknown. The dry run prints the total origin=CAMPAIGN link count in the
 *     affected campaigns as blast-radius context.
 *   - MANUAL rows are never added to, converted, or removed.
 */
import { prisma } from "@/lib/prisma";
import { syncInspirationForAssignedCampaign } from "@/lib/brand-inspiration";
import {
  isSyncableInspirationUsername,
  normalizeInspirationUsername,
  peerCampaignIdsFor,
  SYNCABLE_INSPIRATION_PLATFORMS,
  type CampaignGroupInfo,
} from "@/lib/inspiration/campaign-scope";
import type { Platform } from "@prisma/client";

type Camp = CampaignGroupInfo & {
  name: string | null;
  brandId: string | null;
  archivedAt: Date | null;
};

const accountKey = (platform: Platform | string, username: string) =>
  `${platform}:${username.toLowerCase()}`;
const dedupKeyFor = (platform: Platform | string, username: string) =>
  `pc:${platform}:${username.toLowerCase()}`;

/**
 * The EXACT string syncInspirationForAssignedCampaign's catch block logs
 * (lib/brand-inspiration.ts) whenever it swallows an exception. Kept as a
 * named constant so the detector below and this comment can never drift
 * apart from each other, even though they can still drift from the callee if
 * its wording ever changes (see callSyncDetectingFailure's doc comment).
 */
export const SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER =
  "[brand-inspiration] syncInspirationForAssignedCampaign failed:";

/**
 * Call syncInspirationForAssignedCampaign while making its swallowed failure
 * OBSERVABLE to this script, without changing the callee's swallow-everything
 * behaviour — lib/inspiration/popular-creators.ts fires it with `void` (no
 * caller ever awaits or inspects its outcome) and depends on it never
 * throwing; lib/brand-inspiration.ts is not an owned path for this fix either
 * way.
 *
 * The bug this closes: the function catches every exception internally and
 * resolves successfully regardless, so `await syncInspirationForAssignedCampaign(id)`
 * alone cannot tell a real repair from a swallowed Prisma error — a transient
 * failure left the script printing an unchanged link count, continuing,
 * printing "done.", and exiting 0 with links still missing.
 *
 * The callee's catch block DOES log a single, exact, deterministic line
 * (SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER above) before swallowing — the one
 * signal it already emits. This wraps the call with a `console.error` spy
 * scoped to just this invocation (sequential awaits in the caller's loop, so
 * there is no cross-call interleaving risk) that watches for that exact line,
 * forwards every call to the real console.error unchanged (so the operator
 * still sees it), and reports back whether it fired. Best-effort by
 * construction: if lib/brand-inspiration.ts's message wording ever changes,
 * this detector goes blind rather than throwing — see
 * scripts/__tests__/backfill-admin-assign-inspiration.test.ts for the
 * regression coverage that would need updating alongside such a change.
 */
export async function callSyncDetectingFailure(
  campaignId: string,
): Promise<boolean> {
  let sawFailure = false;
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (
      args.some(
        (a) => typeof a === "string" && a.includes(SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER),
      )
    ) {
      sawFailure = true;
    }
    originalError(...args);
  };
  try {
    await syncInspirationForAssignedCampaign(campaignId);
  } finally {
    console.error = originalError;
  }
  return !sawFailure;
}

/**
 * The campaign set syncInspirationForAssignedCampaign builds for `campaign` —
 * mirrored here for the REPORT only (the apply path calls the real function).
 */
function assignSyncGroup(campaign: Camp, all: Camp[]): Camp[] {
  const masterId = campaign.masterCampaignId ?? (campaign.isMaster ? campaign.id : null);
  if (masterId) {
    return all.filter(
      (c) => c.archivedAt === null && (c.id === masterId || c.masterCampaignId === masterId),
    );
  }
  if (campaign.brandId) {
    return all.filter((c) => c.brandId === campaign.brandId && c.archivedAt === null);
  }
  return [campaign];
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  console.log(
    `[backfill-admin-assign-inspiration] ${apply ? "APPLY (writes)" : "DRY RUN (no writes)"}`,
  );

  const assigned = await prisma.publicCreator.findMany({
    where: {
      isPopular: true,
      popularCampaignId: { not: null },
      platform: { in: SYNCABLE_INSPIRATION_PLATFORMS },
      handleDeadAt: null,
    },
    select: { platform: true, username: true, popularCampaignId: true },
  });
  const creators = assigned.filter(
    (c) => c.popularCampaignId && isSyncableInspirationUsername(c.username),
  );
  console.log(`assigned popular creators in scope: ${creators.length}`);
  if (creators.length === 0) return;

  const allCampaigns: Camp[] = await prisma.campaign.findMany({
    select: {
      id: true,
      name: true,
      userId: true,
      brandId: true,
      masterCampaignId: true,
      isMaster: true,
      archivedAt: true,
    },
  });
  const byId = new Map(allCampaigns.map((c) => [c.id, c]));

  // Handle identity → the shared RefreshTarget the links render through.
  const dedupKeys = [
    ...new Set(creators.map((c) => dedupKeyFor(c.platform, normalizeInspirationUsername(c.username)))),
  ];
  const targets = await prisma.refreshTarget.findMany({
    where: { dedupKey: { in: dedupKeys } },
    select: { id: true, dedupKey: true },
  });
  const targetIdByDedupKey = new Map(targets.map((t) => [t.dedupKey, t.id]));
  const existing = await prisma.campaignRefreshLink.findMany({
    where: { targetId: { in: targets.map((t) => t.id) } },
    select: { campaignId: true, targetId: true, origin: true },
  });
  const linkOrigin = new Map(existing.map((l) => [`${l.targetId}|${l.campaignId}`, l.origin]));

  // Handles owned by the receiving campaigns' owners — the own-account
  // exclusion the fix added to the admin-assign leg (F4).
  const ownerIds = new Set<string>();
  for (const cr of creators) {
    const campaign = byId.get(cr.popularCampaignId!);
    if (!campaign) continue;
    for (const c of assignSyncGroup(campaign, allCampaigns)) ownerIds.add(c.userId);
  }
  const ownerAccounts = await prisma.connectedAccount.findMany({
    where: { userId: { in: [...ownerIds] }, platform: { in: SYNCABLE_INSPIRATION_PLATFORMS } },
    select: { userId: true, platform: true, username: true },
  });
  const ownedByUser = new Map<string, Set<string>>();
  for (const a of ownerAccounts) {
    if (!isSyncableInspirationUsername(a.username)) continue;
    let set = ownedByUser.get(a.userId);
    if (!set) {
      set = new Set();
      ownedByUser.set(a.userId, set);
    }
    set.add(accountKey(a.platform, normalizeInspirationUsername(a.username)));
  }

  const campaignIds = [...new Set(creators.map((c) => c.popularCampaignId!))];
  let totalAdds = 0;
  const ownAccountRemovals: string[] = [];

  console.log(`\n=== PLAN — ${campaignIds.length} assigned campaigns ===`);
  for (const campaignId of campaignIds) {
    const campaign = byId.get(campaignId);
    if (!campaign) {
      console.log(`  (assigned campaign ${campaignId} no longer exists — skipped)`);
      continue;
    }
    if (campaign.archivedAt) {
      console.log(`  "${campaign.name ?? campaignId}" — ARCHIVED, sync returns early, skipped`);
      continue;
    }
    const group = assignSyncGroup(campaign, allCampaigns);
    const receiving = campaign.brandId
      ? group.filter((c) => c.userId !== campaign.brandId)
      : group;
    const mine = creators.filter((c) => c.popularCampaignId === campaignId);

    let adds = 0;
    let alreadyLinked = 0;
    let ownSkips = 0;
    for (const cr of mine) {
      const username = normalizeInspirationUsername(cr.username);
      const key = accountKey(cr.platform, username);
      const targetId = targetIdByDedupKey.get(dedupKeyFor(cr.platform, username));
      for (const rc of receiving) {
        if (!peerCampaignIdsFor(rc, group).includes(campaignId)) continue;
        if (ownedByUser.get(rc.userId)?.has(key)) {
          ownSkips += 1;
          const origin = targetId ? linkOrigin.get(`${targetId}|${rc.id}`) : undefined;
          if (origin === "CAMPAIGN") {
            ownAccountRemovals.push(
              `  ${cr.platform}:${username} -> "${campaign.name ?? campaignId}" campaign ${rc.id} (owner owns this handle)`,
            );
          }
          continue;
        }
        const origin = targetId ? linkOrigin.get(`${targetId}|${rc.id}`) : undefined;
        if (origin === undefined) adds += 1;
        else alreadyLinked += 1;
      }
    }
    totalAdds += adds;
    console.log(
      `  "${campaign.name ?? campaignId}" — assigned=${mine.length} receiving=${receiving.length} ` +
        `ADD=${adds} alreadyLinked=${alreadyLinked} ownAccountSkip=${ownSkips}`,
    );
  }

  const affectedCampaignIds = new Set<string>();
  for (const campaignId of campaignIds) {
    const campaign = byId.get(campaignId);
    if (!campaign || campaign.archivedAt) continue;
    for (const c of assignSyncGroup(campaign, allCampaigns)) affectedCampaignIds.add(c.id);
  }
  const campaignOriginLinks = await prisma.campaignRefreshLink.count({
    where: { campaignId: { in: [...affectedCampaignIds] }, origin: "CAMPAIGN" },
  });

  console.log(`\n=== TOTALS ===`);
  console.log(`links to ADD                            : ${totalAdds}`);
  console.log(`own-account links to REMOVE (F4)        : ${ownAccountRemovals.length}`);
  for (const line of ownAccountRemovals) console.log(line);
  console.log(`campaigns touched by the reconcile      : ${affectedCampaignIds.size}`);
  console.log(
    `existing origin=CAMPAIGN links in those  : ${campaignOriginLinks} ` +
      `(any genuinely-stale ones are also removed — see this file's header)`,
  );

  if (!apply) {
    console.log(`\nDRY RUN — nothing written. Re-run with --apply to execute.`);
    return;
  }

  console.log(`\n=== APPLY ===`);
  let failedCampaigns = 0;
  for (const campaignId of campaignIds) {
    const campaign = byId.get(campaignId);
    if (!campaign || campaign.archivedAt) continue;
    const group = assignSyncGroup(campaign, allCampaigns).map((c) => c.id);
    const before = await prisma.campaignRefreshLink.count({
      where: { campaignId: { in: group }, origin: "CAMPAIGN" },
    });
    // The real production path — never a bespoke write here. Detects (but
    // does not change) the callee's swallow-everything behaviour — see
    // callSyncDetectingFailure's doc comment for why a plain `await` here
    // cannot tell a real repair from a caught-and-swallowed exception.
    const ok = await callSyncDetectingFailure(campaignId);
    const after = await prisma.campaignRefreshLink.count({
      where: { campaignId: { in: group }, origin: "CAMPAIGN" },
    });
    console.log(
      `  "${campaign.name ?? campaignId}" origin=CAMPAIGN links ${before} -> ${after} (${after - before >= 0 ? "+" : ""}${after - before})` +
        (ok ? "" : "  <-- REPAIR FAILED (see error above)"),
    );
    if (!ok) failedCampaigns += 1;
  }
  if (failedCampaigns > 0) {
    console.error(
      `\n${failedCampaigns} of ${campaignIds.length} campaign(s) FAILED to repair — ` +
        `syncInspirationForAssignedCampaign caught and swallowed an exception for each ` +
        `(see the [brand-inspiration] error line(s) above). Links for those campaigns may ` +
        `still be missing. Re-run --apply after investigating.`,
    );
    process.exitCode = 1;
  }
  console.log(`done.`);
}

main()
  .catch((err) => {
    console.error("[backfill-admin-assign-inspiration] failed:", err);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
