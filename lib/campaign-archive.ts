/**
 * Campaign soft-archive + downgrade reconcile service.
 *
 * When a creator's EFFECTIVE plan drops below their ACTIVE campaign count
 * (trial-end downgrade, or a Stripe downgrade webhook), they must pick which
 * campaigns to KEEP — up to the new plan cap. The rest are ARCHIVED: a soft,
 * REVERSIBLE state. An archived campaign:
 *   - keeps ALL its data (posts, accounts, payments, documents) — nothing is
 *     deleted;
 *   - is EXCLUDED from the plan campaign-count and every plan gate;
 *   - is HIDDEN from the normal campaign lists; and
 *   - CANNOT accept new posts (the posts route rejects archived campaigns).
 *
 * On re-upgrade, the campaigns archived BY A DOWNGRADE are auto-restored,
 * most-recently-active first, up to the headroom the higher plan grants.
 *
 * ⚠️⚠️ LIVE FOR PAYING TIERS AGAIN (2026-09-02), AFTER THREE WEEKS ASLEEP.
 * Between 2026-08-08 and this date `PLAN_LIMITS[*].campaigns` was `Infinity` on
 * LITE, PRO and MAX, so `getReconcileStatus` short-circuited and only FREE
 * (cap 1) could ever reach the chooser. The owner re-capped LITE at 3 and PRO
 * at 5 (*"limit the pro UGC deals to Just Five total, boosted or normal. Also
 * for the light plan, limited to three"*), so a real subscriber moving Max to
 * Pro, or Pro to Lite, now lands here.
 *
 * ⛔ NOTHING HERE HAD TO CHANGE FOR THAT, AND NOTHING SHOULD. This module reads
 * the cap out of `PLAN_LIMITS` ({@link resolvePlanLimit}); pointing that table
 * at the new numbers is the whole integration. Do not add a second cap lookup,
 * a second archive state, or a boosted-specific counter — a BOOSTED deal is one
 * of these same rows and is already inside the count `ownActiveCampaignWhere`
 * produces.
 *
 * ⛔ A WEBHOOK-DRIVEN DOWNGRADE (a failed payment, a cancellation at period
 * end) ARCHIVES NOTHING. The Stripe handler only writes the new plan; a webhook
 * cannot show a screen and must never pick a creator's deals for them. The
 * over-cap state is discovered lazily on the creator's next `/api/user/plan`
 * fetch (`getPlanStatus`, lib/plan.ts) and `ReconcileGate` holds them on
 * `/reconcile` until THEY choose. Until they do, every deal stays active.
 *
 * This module is the single source of truth for "is a campaign active?" and
 * "does this user need to reconcile a downgrade?". It is pure-ish: it takes a
 * Prisma client (the real one by default) so the logic is unit-testable with a
 * mock.
 */
import { Prisma, type PrismaClient } from "@prisma/client";

import { prisma as defaultPrisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE,
  CAMPAIGN_FULFILMENT,
} from "@/lib/plan/boosted-campaigns";
import {
  effectivePlan,
  effectiveCreatorPlan,
  EFFECTIVE_PLAN_SELECT,
  needsDealReconcile,
  planLimitsFor,
  type EffectivePlanUser,
  type Plan,
} from "@/lib/plan";
import { acquireDealCapLock, ownActiveCampaignWhere } from "@/lib/campaign/deal-cap-scope";

/** Reason an archive was created. */
export const ARCHIVE_REASON = {
  /** Forced by a plan downgrade (trial-end or Stripe). Auto-restorable. */
  DOWNGRADE: "DOWNGRADE",
  /** User-initiated archive. NOT auto-restored on upgrade. */
  MANUAL: "MANUAL",
} as const;

export type ArchiveReason = (typeof ARCHIVE_REASON)[keyof typeof ARCHIVE_REASON];

/**
 * Minimal Prisma surface this module needs — lets tests inject a mock.
 * `$transaction` / `$executeRaw` are optional so the simpler unit mocks (which
 * only stub `user` + `campaign`) keep working for the non-transactional
 * functions; the concurrency-safe restore path requires them and is exercised
 * with a mock that provides both.
 */
type ArchiveDb = Pick<PrismaClient, "user" | "campaign"> &
  Partial<Pick<PrismaClient, "$transaction" | "$executeRaw" | "driveWatchFolder">>;

/**
 * The WHERE clause that defines a DISPLAY-active campaign for a user: not
 * archived, but INCLUDING campaigns the creator merely JOINED (brand/admin/
 * community "program" replicas, `masterCampaignId != null`). Use this for
 * normal lists where a joined campaign must still show up + be postable.
 */
export function activeCampaignWhere(userId: string): Prisma.CampaignWhereInput {
  return { userId, archivedAt: null };
}

/**
 * The WHERE clause for campaigns that COUNT TOWARD THE PERSONAL PLAN CAP. It
 * lives in lib/campaign/deal-cap-scope.ts beside `countsTowardDealCap`, its JS
 * twin that every create path asks before running the cap, so the count and
 * the gate cannot drift apart again. Re-exported here, where its readers
 * import it from.
 */
export { ownActiveCampaignWhere };

/**
 * Pause every Drive-watch folder belonging to the given campaigns. Archiving a
 * campaign blocks the posts API, but the drive-watch poller picks folders by
 * `isActive` alone — so an active folder on an archived campaign would keep
 * auto-importing videos and creating scheduledPosts that bypass the plan cap.
 * Setting `isActive = false` here (in the SAME transaction/db handle as the
 * archive write) is the primary guard; the poller's `campaign.archivedAt` filter
 * is the backstop. On RESTORE we deliberately do NOT reactivate — the user
 * re-enables the folder themselves.
 *
 * No-op when the db handle has no `driveWatchFolder` surface (legacy/unit mocks
 * that only stub user+campaign) or when `campaignIds` is empty.
 */
async function pauseDriveWatchFolders(
  userId: string,
  campaignIds: string[],
  db: ArchiveDb,
): Promise<void> {
  if (campaignIds.length === 0 || !db.driveWatchFolder) return;
  await db.driveWatchFolder.updateMany({
    where: { userId, campaignId: { in: campaignIds }, isActive: true },
    data: { isActive: false },
  });
}

/**
 * ═══ TELL SOMEBODY A BOOSTED UGC DEAL WAS ARCHIVED ═════════════════════════
 * Owner, 2026-09-06: *"yeah raise alert for partner"*, and then the correction
 * that matters: *"I mean yeah it should notify the partner if the boosted
 * campaign was archived"*.
 *
 * ⛔ THIS FUNCTION IS ONLY HALF OF THAT, AND THE SMALLER HALF. A `SystemAlert`
 * reaches ADMINS. The partner works from the staff handoff Sheet — that is where
 * the deal's queued rows sit, and until they are gone the partner keeps posting
 * for a deal that has been torn down. Taking those rows out is
 * `retractArchivedCampaignHandoffs` (lib/sheets/handoff-recovery.ts), a SWEEP
 * driven off `Campaign.archivedAt`, deliberately NOT a call from here:
 *
 *   · a Google round-trip has no business inside (or immediately after) this
 *     module's archive transaction — it would join the request's latency and
 *     its failure surface, and a crash between the two writes would leave the
 *     deal archived with live rows and nothing to re-drive them;
 *   · the sweep re-derives its work from database state every tick, so a crash
 *     ANYWHERE (before the alert, after the archive, mid-retraction) is
 *     recovered by the next tick rather than lost.
 *
 * ⛳ WHY THIS IS STILL SAFE TO CALL AFTER THE COMMIT, NOT INSIDE IT.
 * `recordAlert` writes its own row through the module-level Prisma client and
 * takes no transaction handle, so it CANNOT join the archive transaction. It is
 * also contractually non-throwing and self-timeboxed, so it cannot fail the
 * archive either. The consequences are named rather than hidden:
 *
 *   · TWO ARCHIVES AT ONCE — the archive write is
 *     `updateMany({ …, archivedAt: null })`, so exactly one caller flips the row
 *     and only that caller reaches this function with a non-empty id list. Even
 *     if both did, the alert fingerprint is entity-scoped per campaign
 *     (`computeFingerprint(source, code, "Campaign", id)`), so the second call
 *     folds into the SAME SystemAlert row rather than making a second one.
 *   · DEATH BETWEEN THE ARCHIVE WRITE AND THIS CALL — the admin alert is lost.
 *     Two things still hold: the Sheet retraction is a sweep and is unaffected
 *     (it is what actually protects the partner), and the deal is no longer
 *     invisible to staff — `/api/admin/campaigns/boosted` lists archived boosted
 *     deals as of the same ruling. Losing this row costs a notification, never a
 *     torn-down deal nobody can find.
 *   · A RETRY — re-archiving an already-archived campaign updates 0 rows, so no
 *     id reaches here and nothing is re-alerted.
 *
 * ⚠️ IT MUST NEVER THROW OR BLOCK THE ARCHIVE. The `fulfilment` read below can
 * fail outright (P2022 — the column is a written-but-unapplied migration in
 * every environment today), so the whole body is wrapped: no alert is strictly
 * better than a failed archive.
 */
async function alertArchivedBoostedDeals(
  campaignIds: readonly string[],
  db: ArchiveDb,
): Promise<void> {
  if (campaignIds.length === 0) return;
  try {
    const boosted = await db.campaign.findMany({
      // `BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE`, NOT the money predicate: these rows
      // were JUST archived, so the money one (`archivedAt: null`) would select
      // none of them. This asks the only question that matters here — is this
      // deal on the partner rail at all?
      where: { id: { in: [...campaignIds] }, ...BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE },
      select: { id: true, name: true, userId: true, fulfilment: true },
    });
    // ⛳ THE PREDICATE IS RE-ASKED IN JS ON PURPOSE, AND IT IS NOT BELT-AND-BRACES
    // FOR ITS OWN SAKE. `db` here is an INJECTED client — several of this
    // module's callers hand it a mock or a fake that ignores `where` entirely —
    // and an alert that fires for a NORMAL deal tells staff to tear down a
    // partner engagement that never existed. The row must SAY it is boosted.
    for (const campaign of boosted.filter(
      (c) => c.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
    )) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.INTERNAL_CAMPAIGN_ARCHIVE,
        code: ALERT_CODES.CAMPAIGN_BOOSTED_ARCHIVED,
        message:
          `Boosted UGC deal "${campaign.name}" was archived. It is no longer charged ` +
          `and no longer counts toward the plan's included boosted UGC deals. Tear the ` +
          `deal down at the partner and detach its partner-run accounts from /admin ` +
          `(Boosted campaigns) — the deal is still listed there, marked Archived. Its ` +
          `queued staff-Sheet rows are deleted by the archived-retraction sweep.`,
        entityType: "Campaign",
        entityId: campaign.id,
        context: { campaignId: campaign.id, userId: campaign.userId },
      });
    }
  } catch (err) {
    // Never fatal to an archive that already committed.
    console.error("[campaign-archive] boosted-archive alert failed (non-fatal):", err);
  }
}

/**
 * Count a user's OWN active (non-archived, non-joined) campaigns — the number
 * that gates the plan cap. Joined brand/community program replicas are excluded
 * (see {@link ownActiveCampaignWhere}) so they can never trigger a downgrade.
 */
export async function getActiveCampaignCount(
  userId: string,
  db: ArchiveDb = defaultPrisma,
): Promise<number> {
  return db.campaign.count({ where: ownActiveCampaignWhere(userId) });
}

/**
 * Heal campaigns wrongly archived by the pre-fix downgrade bug: any JOINED
 * replica (`masterCampaignId != null`) that was DOWNGRADE-archived should never
 * have been touched (joined programs don't count toward the personal cap), so
 * un-archive them. Idempotent (updates 0 rows once healed), best-effort — a
 * failure here must never break the caller's load path, so it swallows errors.
 * Returns the number of rows restored.
 */
export async function healMisarchivedJoinedCampaigns(
  userId: string,
  db: ArchiveDb = defaultPrisma,
): Promise<number> {
  try {
    const { count } = await db.campaign.updateMany({
      where: {
        userId,
        archivedAt: { not: null },
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
        OR: [
          { masterCampaignId: { not: null } },
          { brand: { orgType: "COMMUNITY" } },
          { isMaster: true, isJoinable: true },
        ],
      },
      data: { archivedAt: null, archiveReason: null },
    });
    return count;
  } catch (err) {
    console.error(
      "[healMisarchivedJoinedCampaigns] non-fatal heal failure:",
      err,
    );
    return 0;
  }
}

/** Resolve a user's effective plan + its campaign cap (Infinity for ADMIN). */
async function resolvePlanLimit(
  userId: string,
  db: ArchiveDb,
): Promise<{ plan: Plan; campaignLimit: number } | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true, liteLegacyLimits: true },
  });
  if (!user) return null;
  const plan = effectiveCreatorPlan(user);
  // A full admin resolves to MAX, whose deal cap is finite again (10) since the
  // 2026-10-21 restore. Same rule as campaignCapFor in lib/plan.ts: ADMIN is
  // never capped, so /reconcile never asks an admin to archive. A legacy Lite
  // subscriber keeps 3 (planLimitsFor), so /reconcile never asks them either.
  const campaignLimit =
    user.adminRole === "ADMIN"
      ? Infinity
      : planLimitsFor(plan, user.liteLegacyLimits).campaigns;
  return { plan, campaignLimit };
}

export interface ReconcileStatus {
  /** True when activeCount > campaignLimit and the chooser must be shown. */
  needsReconcile: boolean;
  plan: Plan;
  /** The new plan's campaign cap (Infinity for ADMIN). */
  campaignLimit: number;
  /** How many ACTIVE campaigns the user currently has. */
  activeCount: number;
  /** How many the user must archive to get back under the cap (>= 0). */
  mustArchive: number;
}

/**
 * Does this user need to resolve a downgrade right now? True only when their
 * ACTIVE campaign count exceeds their effective plan's cap. ADMIN/unlimited
 * never needs reconcile. This is the choke point the blocking gate keys off.
 */
export async function getReconcileStatus(
  userId: string,
  db: ArchiveDb = defaultPrisma,
): Promise<ReconcileStatus | null> {
  const resolved = await resolvePlanLimit(userId, db);
  if (!resolved) return null;
  const { plan, campaignLimit } = resolved;
  // Self-heal any joined programs the old downgrade bug wrongly archived before
  // computing status, so the owner's communities come back on load and aren't
  // re-counted. Best-effort — never blocks status.
  await healMisarchivedJoinedCampaigns(userId, db);
  const activeCount = await getActiveCampaignCount(userId, db);

  if (campaignLimit === Infinity) {
    return {
      needsReconcile: false,
      plan,
      campaignLimit,
      activeCount,
      mustArchive: 0,
    };
  }

  // ⛔ PRO / MAX keep every existing deal (owner 2026-10-21): the same
  // predicate the ReconcileGate reads through getPlanStatus.
  const needsReconcile = needsDealReconcile(plan, activeCount, campaignLimit);
  return {
    needsReconcile,
    plan,
    campaignLimit,
    activeCount,
    mustArchive: needsReconcile ? activeCount - campaignLimit : 0,
  };
}

/** Convenience boolean wrapper around {@link getReconcileStatus}. */
export async function needsDowngradeReconcile(
  userId: string,
  db: ArchiveDb = defaultPrisma,
): Promise<boolean> {
  const status = await getReconcileStatus(userId, db);
  return status?.needsReconcile ?? false;
}

export type ReconcileResult =
  | { ok: true; archivedCount: number; keptCount: number }
  | { ok: false; error: string };

/**
 * Resolve a downgrade: KEEP the given campaign ids, ARCHIVE the rest.
 *
 * GATED on the user ACTUALLY being over their effective plan cap. Reconcile is
 * a *downgrade* operation — archiving active campaigns + stamping `DOWNGRADE`
 * is only legitimate when `activeCount > campaignLimit`. A user who is at/under
 * the cap has nothing to reconcile; running it anyway would let them archive
 * (and falsely DOWNGRADE-stamp) their own active campaigns with no real
 * downgrade event, so we reject that as a no-op (audit: reconcile-not-gated).
 *
 * Validates that:
 *   - the user is over their effective cap (else `notNeeded`, no archiving);
 *   - every id in `keepIds` is one of the user's OWN ACTIVE campaigns
 *     (no archiving someone else's, no double-counting an already-archived id);
 *   - the kept count does NOT exceed the new plan cap (can't keep 5 on Pro);
 *   - the kept count is NOT *below* the cap either — a downgrade archives only
 *     the overflow, so the user must keep exactly the plan-allowed count. An
 *     empty (or short) `keepIds` would over-archive past what the downgrade
 *     requires, so we reject it.
 *
 * then archives every active campaign NOT in `keepIds`, stamping
 * `archiveReason = DOWNGRADE` so re-upgrade can auto-restore them.
 */
export async function reconcileDowngrade(
  userId: string,
  keepIds: string[],
  db: ArchiveDb = defaultPrisma,
): Promise<ReconcileResult> {
  const resolved = await resolvePlanLimit(userId, db);
  if (!resolved) return { ok: false, error: "User not found" };
  const { plan, campaignLimit } = resolved;

  // Dedup defensively — a client could send the same id twice.
  const uniqueKeep = Array.from(new Set(keepIds));

  // Load the user's OWN active campaigns — the only ones eligible to
  // keep/archive. Joined brand/community program replicas (masterCampaignId
  // set) must NEVER be archived by a personal downgrade, so they're excluded
  // from both the count and the archive set (owner bug 2026-07-02).
  const active = await db.campaign.findMany({
    where: ownActiveCampaignWhere(userId),
    select: { id: true },
  });
  const activeIds = new Set(active.map((c) => c.id));
  const activeCount = active.length;

  // GATE: only over-cap users may reconcile. ADMIN/unlimited and any user
  // at/under the cap have no downgrade to resolve — reject without archiving so
  // a signed-in user can't archive (+ DOWNGRADE-stamp) their campaigns at will.
  // PRO / MAX over the cap keep their deals too (needsDealReconcile).
  if (!needsDealReconcile(plan, activeCount, campaignLimit)) {
    return {
      ok: false,
      error:
        "You're within your plan's UGC Deal limit, so there's nothing to reconcile.",
    };
  }

  if (uniqueKeep.length > campaignLimit) {
    return {
      ok: false,
      error: `You can keep at most ${campaignLimit} UGC Deal${
        campaignLimit === 1 ? "" : "s"
      } on this plan. You selected ${uniqueKeep.length}.`,
    };
  }

  // A downgrade archives ONLY the overflow above the cap — never more. The user
  // must keep the full plan-allowed count; keeping fewer (e.g. an empty keepIds)
  // would archive campaigns the downgrade doesn't require dropped. Reject it.
  if (uniqueKeep.length < campaignLimit) {
    return {
      ok: false,
      error: `You must keep ${campaignLimit} UGC Deal${
        campaignLimit === 1 ? "" : "s"
      } on this plan. You selected ${uniqueKeep.length}.`,
    };
  }

  // Every keep id must be a real active campaign of THIS user.
  const invalid = uniqueKeep.filter((id) => !activeIds.has(id));
  if (invalid.length > 0) {
    return {
      ok: false,
      error: "One or more selected UGC Deals are invalid or already archived.",
    };
  }

  const keepSet = new Set(uniqueKeep);
  const toArchive = active.filter((c) => !keepSet.has(c.id)).map((c) => c.id);

  if (toArchive.length > 0) {
    // Archive the campaigns AND pause their drive-watch folders as one atomic
    // unit — otherwise a crash between the two writes could leave an archived
    // campaign with a live folder that keeps importing past the cap.
    const writeArchive = async (tx: ArchiveDb) => {
      await tx.campaign.updateMany({
        where: { id: { in: toArchive }, userId, archivedAt: null },
        data: { archivedAt: new Date(), archiveReason: ARCHIVE_REASON.DOWNGRADE },
      });
      await pauseDriveWatchFolders(userId, toArchive, tx);
    };
    if (db.$transaction) {
      await (db.$transaction as PrismaClient["$transaction"])((tx) =>
        writeArchive(tx as unknown as ArchiveDb),
      );
    } else {
      await writeArchive(db);
    }
    // AFTER the commit, never inside it — see alertArchivedBoostedDeals.
    await alertArchivedBoostedDeals(toArchive, db);
  }

  return { ok: true, archivedCount: toArchive.length, keptCount: uniqueKeep.length };
}

/**
 * Manually archive a single campaign (user-initiated). Marked MANUAL so it is
 * NOT swept up by re-upgrade auto-restore. No-op + success if it's already
 * archived or not the user's.
 */
export async function archiveCampaign(
  userId: string,
  campaignId: string,
  reason: ArchiveReason = ARCHIVE_REASON.MANUAL,
  db: ArchiveDb = defaultPrisma,
): Promise<{ ok: boolean }> {
  // Archive the campaign and pause its drive-watch folder atomically. The
  // folder pause only matters when the archive actually flipped a row (count>0)
  // — pausing on a no-op archive is harmless but we skip it to avoid touching
  // folders of a campaign that was already archived / not the user's.
  const runArchive = async (tx: ArchiveDb): Promise<number> => {
    const { count } = await tx.campaign.updateMany({
      where: { id: campaignId, userId, archivedAt: null },
      data: { archivedAt: new Date(), archiveReason: reason },
    });
    if (count > 0) {
      await pauseDriveWatchFolders(userId, [campaignId], tx);
    }
    return count;
  };

  let count: number;
  if (db.$transaction) {
    count = await (db.$transaction as PrismaClient["$transaction"])((tx) =>
      runArchive(tx as unknown as ArchiveDb),
    );
  } else {
    count = await runArchive(db);
  }
  // ⛳ GATED ON `count > 0`, WHICH IS THE TWO-ARCHIVES-AT-ONCE GUARD. The write
  // above is `updateMany({ …, archivedAt: null })`, so of two concurrent callers
  // exactly one gets a non-zero count and exactly one alert is filed. A repeat
  // archive of an already-archived deal counts 0 and alerts nothing.
  if (count > 0) await alertArchivedBoostedDeals([campaignId], db);
  return { ok: count > 0 };
}

/**
 * Take the creator's DEAL-CAP lock (`deal-create:<id>`) on this transaction.
 * It is the SAME lock createCreatorDeal and restoreMemberDeal take before they
 * count, so a coach create/restore and the student's own restore serialize and
 * cannot both pass a cap with room for one. A db without `$executeRaw`
 * (legacy mock) has no lock to take.
 */
async function lockDealCap(tx: ArchiveDb, userId: string): Promise<void> {
  if (!tx.$executeRaw) return;
  await acquireDealCapLock(tx as unknown as Prisma.TransactionClient, userId);
}

/**
 * Restore (un-archive) a single campaign — but only if doing so won't blow past
 * the user's current plan cap. Returns an error string when at the cap so the
 * caller can surface "upgrade or archive another first".
 */
export async function restoreCampaign(
  userId: string,
  campaignId: string,
  db: ArchiveDb = defaultPrisma,
): Promise<{ ok: boolean; error?: string }> {
  const resolved = await resolvePlanLimit(userId, db);
  if (!resolved) return { ok: false, error: "User not found" };
  const { campaignLimit } = resolved;

  // The count and the un-archive run as ONE unit under the deal-cap lock (the
  // lock createCreatorDeal / restoreMemberDeal take), so a coach create or
  // restore racing this restore cannot both take the last slot. A db with no
  // $transaction (legacy mock) runs unlocked.
  const run = async (tx: ArchiveDb): Promise<{ ok: boolean; error?: string }> => {
    await lockDealCap(tx, userId);
    // Admin-retired campaigns (the admin archived the brand MASTER, cascading
    // to replicas) must not be resurrected by the creator's one-click restore —
    // the retirement was the brand/admin's decision, not the creator's.
    const target = await tx.campaign.findFirst({
      where: { id: campaignId, userId, archivedAt: { not: null } },
      select: {
        archiveReason: true,
        masterCampaignId: true,
        isMaster: true,
        isJoinable: true,
        brand: { select: { orgType: true } },
      },
    });
    if (target?.archiveReason === "ADMIN_RETIRED") {
      return {
        ok: false,
        error: "This UGC deal was retired by the brand and can't be reactivated.",
      };
    }

    // The plan cap only governs the creator's OWN campaigns. A joined
    // brand/community program replica (masterCampaignId set) doesn't consume a
    // plan slot, so restoring it is always allowed — never blocked by the cap.
    const targetIsOpenMaster =
      target != null &&
      target.isMaster === true &&
      target.isJoinable === true;
    const isCapExempt =
      target != null &&
      (target.masterCampaignId != null ||
        target.brand?.orgType === "COMMUNITY" ||
        targetIsOpenMaster);
    if (!isCapExempt && campaignLimit !== Infinity) {
      const activeCount = await getActiveCampaignCount(userId, tx);
      if (activeCount >= campaignLimit) {
        return {
          ok: false,
          error: `You're at your plan limit of ${campaignLimit} active UGC deal${
            campaignLimit === 1 ? "" : "s"
          }. Upgrade or archive another to restore this one.`,
        };
      }
    }

    const { count } = await tx.campaign.updateMany({
      where: { id: campaignId, userId, archivedAt: { not: null } },
      data: { archivedAt: null, archiveReason: null },
    });
    return { ok: count > 0 };
  };
  // Called WITH a transaction client (restoreMemberDeal passes its own, already
  // holding the lock): a Prisma tx client has no `$connect` (nor a real
  // `$transaction`), so run inline in the caller's transaction instead of
  // nesting one. The lock is re-taken above; Postgres advisory locks re-enter.
  if (db.$transaction && "$connect" in db) {
    try {
      return await (db.$transaction as PrismaClient["$transaction"])((tx) =>
        run(tx as unknown as ArchiveDb),
      );
    } catch (err) {
      // An ACTIVE deal already uses this name (a coach or the student made a
      // new deal with an archived one's name): the (userId, name) partial
      // unique index refuses the un-archive. Our own transaction already rolled
      // back, so this is a plain 409, not a 500. A caller's transaction (the
      // inline branch below) is aborted by the error, so it catches it itself.
      if ((err as { code?: string } | null)?.code === "P2002") {
        return { ok: false, error: RESTORE_NAME_TAKEN_MESSAGE };
      }
      throw err;
    }
  }
  return run(db);
}

/** The words of member-deal-edit.ts DEAL_NAME_TAKEN_MESSAGE (a test pins them equal). */
export const RESTORE_NAME_TAKEN_MESSAGE = "A UGC deal with this name already exists";

export interface RestoreOnUpgradeResult {
  restoredCount: number;
  restoredIds: string[];
}

/**
 * Auto-restore on re-upgrade. When a user moves UP to a plan with more campaign
 * headroom, un-archive the campaigns that a DOWNGRADE archived, most-recently
 * archived first (so the campaigns they were forced to drop most recently come
 * back first), up to the headroom the new plan grants.
 *
 * MANUAL archives are left alone — the user chose to archive those, so an
 * upgrade should not silently resurrect them.
 *
 * Safe to call on every plan-activation path (webhook activatePro, decision
 * routes): if there's no headroom or nothing was downgrade-archived, it's a
 * no-op.
 */
export async function restoreCampaignsOnUpgrade(
  userId: string,
  db: ArchiveDb = defaultPrisma,
): Promise<RestoreOnUpgradeResult> {
  const resolved = await resolvePlanLimit(userId, db);
  if (!resolved) return { restoredCount: 0, restoredIds: [] };
  const { campaignLimit } = resolved;

  // Resolve the plan limit OUTSIDE the lock (it reads user, not campaigns).
  // The count → select → update below must run as one atomic unit, otherwise
  // two concurrent Stripe activations both read the same stale headroom and
  // each restore against it, over-restoring past the new cap. We serialize
  // per-user with a Postgres transaction-scoped advisory lock so concurrent
  // restores for the SAME user queue behind one another; the headroom is then
  // re-read INSIDE the lock so the second caller sees the first's restores.
  //
  // Best-effort: a restore hiccup (lock contention, raw-SQL unsupported in a
  // mock, tx failure) must never break plan activation. We catch and return a
  // no-op rather than throw.
  const restoreUnderLock = async (tx: ArchiveDb): Promise<RestoreOnUpgradeResult> => {
    // The creator's deal-cap lock, shared with createCreatorDeal,
    // restoreMemberDeal and restoreCampaign. Auto-released at COMMIT/ROLLBACK;
    // any concurrent cap-checking write for the same user blocks here.
    await lockDealCap(tx, userId);

    // Re-read the active count INSIDE the lock — this is the headroom the
    // restore is allowed to consume, accounting for any restore a concurrent
    // call already committed before we acquired the lock.
    const activeCount = await getActiveCampaignCount(userId, tx);
    const headroom =
      campaignLimit === Infinity
        ? Number.POSITIVE_INFINITY
        : Math.max(0, campaignLimit - activeCount);
    if (headroom <= 0) return { restoredCount: 0, restoredIds: [] };

    // Only DOWNGRADE-archived campaigns are auto-restorable. Newest archive
    // first = the campaigns the user was most recently forced to drop come
    // back first. `take` caps at the re-checked headroom so we never restore
    // more than the new plan allows.
    const candidates = await tx.campaign.findMany({
      where: {
        userId,
        archivedAt: { not: null },
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
        // Only OWN campaigns are restored against plan headroom. Joined
        // replicas never legitimately count toward the cap (and are healed
        // separately), so they must not consume upgrade headroom here.
        masterCampaignId: null,
      },
      orderBy: { archivedAt: "desc" },
      select: { id: true },
      ...(Number.isFinite(headroom) ? { take: headroom as number } : {}),
    });
    if (candidates.length === 0) return { restoredCount: 0, restoredIds: [] };

    const ids = candidates.map((c) => c.id);
    const { count } = await tx.campaign.updateMany({
      // archiveReason: DOWNGRADE in the WHERE makes the write idempotent: if a
      // concurrent call somehow restored these same rows first they're no
      // longer DOWNGRADE-archived, so this updates 0 and we report 0.
      where: {
        id: { in: ids },
        userId,
        archivedAt: { not: null },
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
      },
      data: { archivedAt: null, archiveReason: null },
    });
    // Trust the actual write count, not the candidate length, for the result.
    return {
      restoredCount: count,
      restoredIds: count === ids.length ? ids : ids.slice(0, count),
    };
  };

  try {
    if (db.$transaction) {
      // Cast: Prisma's interactive-transaction client is structurally the same
      // ArchiveDb surface we use (user/campaign/$executeRaw).
      return await (db.$transaction as PrismaClient["$transaction"])(
        (tx) => restoreUnderLock(tx as unknown as ArchiveDb),
      );
    }
    // No $transaction on the injected db (degraded/legacy mock): fall back to a
    // single-shot best-effort restore without the lock. Still safe in the
    // single-caller case; the concurrency guarantee only holds with $transaction.
    return await restoreUnderLock(db);
  } catch (err) {
    console.error("[restoreCampaignsOnUpgrade] restore failed (non-fatal):", err);
    return { restoredCount: 0, restoredIds: [] };
  }
}
