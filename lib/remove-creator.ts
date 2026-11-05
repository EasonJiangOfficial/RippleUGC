/**
 * Shared "remove a creator from an org's roster" logic for BOTH the brand and
 * the community sides. A community is itself a BRAND-role user (orgType=
 * "COMMUNITY") that owns the same `BrandMembership(brandId, creatorId)` rows, so
 * one keyed-on-org helper serves both — the route layer differs only in its
 * authorization gate (`requireBrandSession` vs `requireCommunityLeader`).
 *
 * REMOVE semantics (reversible, non-destructive) — the exact inverse of the
 * invite-accept flow (app/api/invites/[token]/accept), scoped to THIS org:
 *   1. Delete the `BrandMembership(brandId=orgId, creatorId)` row so the creator
 *      drops off the roster and out of every cross-brand member rollup
 *      (`getCommunityMemberIds`, the brand creators list, leaderboards).
 *   2. Detach the creator's `ConnectedAccount`s that are attached to one of THIS
 *      org's own campaigns (`campaign.brandId === orgId`): set `disconnectedAt`
 *      (soft-delete, mirrors a user-initiated disconnect) AND null the
 *      `campaignId`. Either alone stops the account counting toward this org's
 *      brand-scoped view/earnings aggregates (which filter on
 *      `disconnectedAt: null` AND `campaign.brandId === orgId`); doing both
 *      mirrors the existing campaign-dissolution detach in lib/campaign-delete.ts
 *      and leaves the account cleanly reattachable on re-invite.
 *   3. Unlink the creator's brand-linked `Campaign` rows from this org — clear
 *      `brandId` (back to a creator-only campaign), the inverse of invite-accept
 *      setting `brandId` on the replicated campaign. Without this the campaign
 *      stays counted in the brand's rollups (`syncBrandInspirationForCreator`,
 *      `reconcileAllBrandInspirations`, the finances account set) even though the
 *      creator is gone.
 *   4. Remove the creator's `CreatorPayoutInfo` FOR THIS ORG — the per-(creator,
 *      brand) payout method/details only exist for the brand relationship; once
 *      the creator leaves it is orphaned (and would leak across a re-invite to a
 *      different payout setup). Cascade-scoped to `(creatorId, orgId)` so a
 *      payout config the creator holds with ANOTHER brand is never touched.
 *   5. Bidirectional INSPIRATION cleanup, scoped to this org's campaigns:
 *      (a) remove this creator's accounts (as PublicCreators) from every OTHER
 *          brand creator's campaign in this org, and
 *      (b) remove every other brand creator's accounts from THIS creator's
 *          (now-unlinked) brand campaigns.
 *      This is the inverse of invite-accept's `autoAddBrandCreatorsAsInspiration`
 *      and prevents orphaned cross-creator inspiration links pointing at a
 *      creator who is no longer in the brand.
 *
 * NEVER deletes: the creator `User`, their `Video`s, their `PlatformPost`
 * metrics, or the `ConnectedAccount` rows themselves. Removal is fully
 * reversible by re-inviting (the accept flow re-creates the membership,
 * re-links the campaign via `brandId`, re-attaches the account, and re-runs the
 * inspiration sync).
 *
 * SECURITY (IDOR): the caller MUST pass an `orgId` it has already proven the
 * live session controls (brand route: `requireBrandSession().brandId`; community
 * route: `requireCommunityLeader().communityId`) — NEVER a value from the
 * request body/params. EVERY write below is keyed on that session-derived
 * `orgId` (membership delete on `brandId=orgId`; account/campaign/inspiration on
 * `campaign.brandId === orgId`; payout on `brandId=orgId`), so an actor can only
 * ever affect rows belonging to THEIR OWN org. A creatorId that isn't a member
 * of `orgId` returns `{ removed: false }` (treated as 404 by the routes) — it
 * never touches another org's data.
 *
 * IDEMPOTENT + CONCURRENCY-SAFE: the membership delete uses `deleteMany` and
 * branches on `count`, so a second (or concurrent) call for an already-removed
 * creator finds `count === 0` and returns `{ removed: false, ... }` with zeroed
 * counts instead of throwing a Prisma "record not found" (which a `delete()`
 * after a separate lookup would do under a double-remove race → 500). The routes
 * surface `removed: false` as a 404 "not found" without erroring.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { acquireCreatorLifecycleLock } from "@/lib/creator-lifecycle-lock";
import { RemoveCreatorConflictError } from "@/lib/remove-creator-errors";
import { notifyApplicationDecision } from "@/lib/community/opportunities/notifications";
import {
  lockCommunityRow,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import {
  forceDeclineMemberApplications,
  type ForcedDeclineDescriptor,
} from "@/lib/community/opportunities/forced-decline";

type Tx = Prisma.TransactionClient;

export interface RemoveCreatorResult {
  /** True when a membership row existed and was deleted on this call. */
  removed: boolean;
  /** Number of the creator's ConnectedAccounts detached from this org. */
  detachedAccounts: number;
  /** Number of the creator's Campaign rows unlinked from this org (brandId cleared). */
  unlinkedCampaigns: number;
  /** Number of CreatorPayoutInfo rows removed for this org. */
  removedPayoutInfo: number;
  /** Number of InspirationSource rows removed across both cleanup directions. */
  removedInspirationSources: number;
}

const EMPTY_RESULT: RemoveCreatorResult = {
  removed: false,
  detachedAccounts: 0,
  unlinkedCampaigns: 0,
  removedPayoutInfo: 0,
  removedInspirationSources: 0,
};

/**
 * Remove `creatorId` from the roster of the org identified by `orgId`.
 *
 * Runs membership delete + account detach + campaign unlink + payout removal +
 * bidirectional inspiration cleanup inside a SINGLE transaction so the whole
 * teardown is observable as one atomic operation (no window where the creator is
 * half-removed). Returns counts; never throws for the "not a member" /
 * concurrent-double-remove case — that path returns `removed: false` so callers
 * can map it to a 404.
 */
export async function removeCreatorFromOrg(
  orgId: string,
  creatorId: string,
  removedByUserId?: string,
): Promise<RemoveCreatorResult> {
  // J2-4: the forced-decline descriptors are RETURNED from the transaction (never
  // pushed onto an outer array) so a rolled-back withOpportunityTxRetry attempt
  // cannot leak its descriptors into the post-commit dispatch — only the COMMITTED
  // attempt's list is notified.
  let result: RemoveCreatorResult;
  let forcedDeclines: ForcedDeclineDescriptor[];
  try {
    ({ result, forcedDeclines } = await withOpportunityTxRetry(() =>
    prisma.$transaction(async (tx): Promise<{
      result: RemoveCreatorResult;
      forcedDeclines: ForcedDeclineDescriptor[];
    }> => {
    // (J9-d) Lifecycle lock FIRST — the SAME per-creator advisory key the ultra
    // brand-reassign and account-delete txs take first, acquired BEFORE the
    // community row lock below. This removal deletes the creator's
    // BrandMembership(orgId) row, so without serializing on the creator-lifecycle
    // lock it can interleave with a concurrent reassign or delete of the same
    // creator and leave a stale cross-org membership (the J8-1 class). The advisory
    // lock is a DIFFERENT lock space than the row locks (community FOR SHARE →
    // membership → opportunity) taken below, and is the only advisory lock in the
    // tx — matching lib/user-delete.ts's {advisory(creator) → row locks} order, so
    // no new deadlock is introduced (one-advisory-lock-per-tx invariant preserved).
    await acquireCreatorLifecycleLock(tx, creatorId);

    // Lock-order step 1 (CJ-1): take the org `User` row FOR SHARE first so this
    // removal follows THE ONE LOCK ORDER (community → membership → opportunity)
    // and is deadlock-free by construction against the leader accept/decision
    // paths. Result unused — this is a lock acquisition, not a gate (the
    // deleteMany below is the authoritative membership claim). Harmless on the
    // brand-org path (no opportunities), which shares this helper.
    await lockCommunityRow(tx, orgId);

    // Lock-order step 2: the creator's campaigns this removal unlinks, BEFORE
    // the membership row and any ConnectedAccount row. Campaign before
    // ConnectedAccount is the codebase convention (lib/org/member-account-edit.ts
    // moveStudentAccount, lib/swello/drive-settings.ts, the analytics link and
    // the Swello paths), and campaign before membership is the join / absorb /
    // group / invite-accept order. FOR NO KEY UPDATE, the lock the unlink UPDATE
    // below takes anyway: it still lets an account bind's foreign-key check
    // (KEY SHARE) through, as before.
    await tx.$queryRaw`
      SELECT id FROM "Campaign"
      WHERE "brandId" = ${orgId} AND "userId" = ${creatorId}
      ORDER BY id
      FOR NO KEY UPDATE`;

    // Membership is the trust boundary AND the atomic claim: only a CURRENT
    // member of THIS org can be removed. `deleteMany` keyed on (orgId,
    // creatorId) is concurrency-safe — a second/concurrent remove sees
    // count===0 (the other call already deleted it, or it was never a member)
    // and returns an idempotent / IDOR-safe no-op without a Prisma not-found
    // throw. This replaces the prior findUnique-then-delete which 500'd under a
    // double-remove race.
    const claim = await tx.brandMembership.deleteMany({
      where: { brandId: orgId, creatorId },
    });

    if (claim.count === 0) {
      return { result: EMPTY_RESULT, forcedDeclines: [] };
    }

    // Capture this creator's brand-linked campaigns for THIS org BEFORE we clear
    // their brandId — we need the ids to scope the inspiration cleanup (the rows
    // hang off these campaigns) and the brandId is about to be nulled.
    const creatorCampaigns = await tx.campaign.findMany({
      where: { brandId: orgId, userId: creatorId },
      select: { id: true },
    });
    const creatorCampaignIds = creatorCampaigns.map((c) => c.id);

    // 2. Detach the creator's accounts attached to one of THIS org's own
    //    campaigns. Scoped via the campaign relation (`campaign.brandId ===
    //    orgId`) so we never touch the creator's accounts on ANOTHER brand's
    //    campaign or their campaign-less personal accounts. Already-detached
    //    accounts are excluded so the count reflects real work and a re-run
    //    stays a no-op.
    const detach = await tx.connectedAccount.updateMany({
      where: {
        userId: creatorId,
        disconnectedAt: null,
        campaign: { brandId: orgId },
      },
      data: {
        disconnectedAt: new Date(),
        campaignId: null,
      },
    });

    // 3. Unlink the creator's brand campaigns from this org (clear brandId) —
    //    the inverse of invite-accept setting brandId on the replicated
    //    campaign. The campaign + its posts SURVIVE as a creator-only campaign;
    //    only the brand link is cleared, so it stops counting in this brand's
    //    rollups and is cleanly re-linkable on re-invite.
    const unlink = creatorCampaignIds.length
      ? await tx.campaign.updateMany({
          where: { id: { in: creatorCampaignIds } },
          data: { brandId: null },
        })
      : { count: 0 };

    // 4. Remove the creator's payout config FOR THIS ORG only. The unique
    //    (creatorId, brandId) means this is at most one row; scoping on brandId
    //    leaves any payout setup the creator holds with another brand intact.
    const payout = await tx.creatorPayoutInfo.deleteMany({
      where: { creatorId, brandId: orgId },
    });

    // 4b. (A2/G1) Tear down the creator's Ultra pool + warmup work FOR THIS ORG.
    //     Without this a full removal leaves the creator's AVAILABLE/CLAIMED
    //     EditTasks claimable by this org's editors and their per-post/daily
    //     warmup tasks stamped with a VA who no longer manages them.
    //
    //     The warmup teardown MUST be ORG-SCOPED: a creator's
    //     VA link is 1:1, but that does NOT make their warmup single-brand — a
    //     creator who belongs to brands A and B has pending warmup for posts in
    //     BOTH, and removing them from A must not delete B's (they remain a B
    //     member, VaAssignment is untouched here, and dispatch does not re-mint
    //     already-scheduled posts). So scope the warmup to THIS org's campaigns
    //     (per-post) and accounts (daily). Side-effect teardown — not part of the
    //     reported counts.
    // 4c. Drop THIS org's editor<->creator links. Without this the removal
    //     leaves stale EditorAssignment rows, and the consumers split in two.
    //     The ones that RE-SCOPE by org membership survive it: `requireEditor`
    //     (lib/editor/auth.ts) double-scopes on brandId AND
    //     `creator.creatorMemberships.some({ brandId })`, so the /editor
    //     workspace itself never leaks. The ones that query by `creatorUserId`
    //     ALONE do not: `resolveSendClipsAccess`
    //     (lib/editor/editing-access.ts) would hold a FREE ex-member's paid
    //     send-clips gate open forever; `notifyEditorsVideoHandedOff` /
    //     `notifyEditorsRevisionRequested` (lib/notification-service.ts) would
    //     keep mailing the departed org's editor the creator's name, video
    //     label and revision notes; and `resolveFootageNotifyTargets`
    //     (lib/editor/raw-footage-signal.ts) would both ping the wrong editor
    //     AND short-circuit its platform-pool fallback, so nobody entitled gets
    //     told. Deleting the row fixes all of them at the source.
    //     SCOPED to `brandId: orgId` — a creator who is also a member of
    //     another org keeps that org's editor link (contrast the admin Ultra
    //     brand-MOVE, which is a full re-staffing and clears every org's rows).
    await tx.editorAssignment.deleteMany({
      where: { brandId: orgId, creatorUserId: creatorId },
    });
    //     TOMBSTONE (2026-08-08, re-applied in the V2 merge): a second,
    //     ORG-SCOPED teardown used to run here — `transferOrCancelVaWarmup`,
    //     which cancelled the creator's per-post `VaWarmupTask` and daily
    //     `WarmupTask` rows for this org. The in-app warmup product was deleted
    //     (see lib/posts/warmup-gate.ts), so there is no warmup work left to
    //     strand. The merge with production briefly restored the call; do not
    //     restore it again.

    // 5. Bidirectional inspiration cleanup, scoped to this org.
    const removedInspirationSources = await cleanupBrandInspiration(
      tx,
      orgId,
      creatorId,
      creatorCampaignIds,
    );

    // 6. Opportunities forced-decline (plan §2.5/§8), SERIALIZED against a
    //    concurrent leader accept/decision. The membership row lock is ALREADY
    //    held (the deleteMany above took + released it as the delete), and the
    //    ACCEPT path now locks the applicant membership FOR UPDATE (J2-1), so a
    //    concurrent accept blocks on the membership and — when it resumes — finds
    //    it gone → 409 applicant_not_member, instead of re-accepting a removed
    //    member or letting a SET-NULL tombstone consume a slot. The shared helper
    //    locks each affected opportunity FOR UPDATE (step 3), re-reads each bound
    //    app under the lock, and declines ONLY still-open rows (J2-5). Descriptors
    //    are returned (never pushed to an outer array) so a retried attempt cannot
    //    leak into the committed dispatch (J2-4).
    const forcedDeclines = await forceDeclineMemberApplications(tx, {
      communityId: orgId,
      applicantId: creatorId,
      decidedByUserId: removedByUserId ?? null,
    });

      return {
        result: {
          removed: true,
          detachedAccounts: detach.count,
          unlinkedCampaigns: unlink.count,
          removedPayoutInfo: payout.count,
          removedInspirationSources,
        },
        forcedDeclines,
      };
    },
    // (J10-2) Explicit tx budget: the tx's FIRST statement is the creator-
    // lifecycle advisory lock, which can BLOCK behind a concurrent account-delete
    // of the same creator holding the SAME key up to its 60s budget
    // (lib/user-delete.ts). On Prisma's default 5s interactive timeout that wait
    // dies P2028 → withJsonErrorBoundary maps it to a 500 at both caller routes.
    // Match the delete's window so the removal can wait the lock out; a genuine
    // overrun is translated to a typed conflict below (→ retryable 409), never 500.
    //
    // (J11-F2) ACCEPTED POLICY — waiter budget == holder budget (both 60s). A
    // near-maximal wait on the advisory lock is INTENTIONALLY allowed to exhaust
    // the budget and translate to a retryable 409 (via RemoveCreatorConflictError,
    // below) rather than enlarging the budget to leave teardown headroom: a 60s
    // request already brushes platform request limits, so we do NOT grow it. The
    // caller re-issues; the deleteMany claim keeps the retry idempotent.
    { timeout: 60_000, maxWait: 10_000 },
    ),
    ));
  } catch (err) {
    // (J10-2) The tx exceeded its budget — in practice blocking on the lifecycle
    // advisory lock behind a long-running account-delete of the same creator.
    // Prisma surfaces the interactive-transaction timeout as P2028; the
    // withOpportunityTxRetry wrap already exhausted the retryable 40001/40P01
    // conflicts, so a P2028 here is terminal. Translate it to a typed conflict that
    // BOTH caller routes map to a retryable 409 (never a 500).
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2028"
    ) {
      throw new RemoveCreatorConflictError(orgId, creatorId);
    }
    throw err;
  }

  // Post-commit: best-effort forced-decline notifications (applicant is the
  // removed creator, always non-null; each notify catches its own errors).
  for (const fd of forcedDeclines) {
    await notifyApplicationDecision({
      applicantId: creatorId,
      communityId: orgId,
      opportunityTitle: fd.opportunityTitle,
      status: "DECLINED",
      appId: fd.appId,
      decisionVersion: fd.newDecisionVersion,
    });
  }

  return result;
}

/**
 * Remove the cross-creator INSPIRATION links that tie this creator and the rest
 * of the org together, in BOTH directions, inside the caller's transaction.
 * Mirrors the union of `removeCreatorFromBrandInspiration` (all-accounts mode) +
 * `clearBrandInspirationForCreator`, but tx-scoped + atomic with the rest of the
 * removal.
 *
 *   (a) this creator's accounts (PublicCreators) → removed from every OTHER
 *       brand creator's campaign in this org;
 *   (b) every other brand creator's accounts (PublicCreators) → removed from
 *       THIS creator's brand campaigns.
 *
 * Resolves accounts via PublicCreator(platform, username) since CampaignRefreshLink
 * references the shared PublicCreator, not the ConnectedAccount directly.
 */
async function cleanupBrandInspiration(
  tx: Tx,
  orgId: string,
  creatorId: string,
  thisCreatorCampaignIds: string[],
): Promise<number> {
  // OTHER brand creators' campaigns in this org (everything brand-linked here
  // that this creator does not own). These are the campaigns whose inspiration
  // panels may reference THIS creator.
  const otherCampaigns = await tx.campaign.findMany({
    where: { brandId: orgId, userId: { not: creatorId } },
    select: { id: true, userId: true },
  });
  const otherCampaignIds = otherCampaigns.map((c) => c.id);
  const otherCreatorIds = Array.from(
    new Set(
      otherCampaigns
        .map((c) => c.userId)
        // The brand-owner entity is never cross-posted as inspiration.
        .filter((uid) => uid !== orgId),
    ),
  );

  let removed = 0;

  // (a) Remove THIS creator from other brand creators' inspiration panels.
  if (otherCampaignIds.length) {
    const thisPcIds = await publicCreatorIdsForUser(tx, creatorId);
    if (thisPcIds.length) {
      const res = await tx.campaignRefreshLink.deleteMany({
        where: {
          campaignId: { in: otherCampaignIds },
          target: { publicCreatorId: { in: thisPcIds } },
          // (#715/6) ONLY sync-managed CAMPAIGN-origin links are ours to remove.
          // A MANUAL link is an inspiration source that ANOTHER creator hand-added
          // and intentionally tracks; roster removal must never delete it. Mirrors
          // lib/brand-inspiration.ts, which only ever touches origin==="CAMPAIGN".
          origin: "CAMPAIGN",
        },
      });
      removed += res.count;
    }
  }

  // (b) Remove OTHER brand creators from THIS creator's (now-unlinked) brand
  //     campaigns' inspiration panels.
  if (thisCreatorCampaignIds.length && otherCreatorIds.length) {
    const otherPcIds = await publicCreatorIdsForUsers(tx, otherCreatorIds);
    if (otherPcIds.length) {
      const res = await tx.campaignRefreshLink.deleteMany({
        where: {
          campaignId: { in: thisCreatorCampaignIds },
          target: { publicCreatorId: { in: otherPcIds } },
          // (#715/6) Same guard on the reverse direction: never delete a MANUAL
          // inspiration link on this creator's campaigns — only the sync-managed
          // CAMPAIGN-origin links this removal is the inverse of.
          origin: "CAMPAIGN",
        },
      });
      removed += res.count;
    }
  }

  return removed;
}

/** PublicCreator ids backing every (platform, username) the user has an account for. */
async function publicCreatorIdsForUser(
  tx: Tx,
  userId: string,
): Promise<string[]> {
  return publicCreatorIdsForUsers(tx, [userId]);
}

async function publicCreatorIdsForUsers(
  tx: Tx,
  userIds: string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];

  // Include disconnected accounts too: a left-behind inspiration link can point
  // at an account the creator disconnected while still in the brand, and we want
  // it gone as well.
  const accounts = await tx.connectedAccount.findMany({
    where: { userId: { in: userIds } },
    select: { platform: true, username: true },
  });
  if (accounts.length === 0) return [];

  // Case-insensitive on username: a ConnectedAccount.username and its backing
  // PublicCreator (or a legacy sync row) can differ in casing, and the
  // inspiration links render through the lowercased RefreshTarget dedupKey
  // identity. An exact-case match would miss a mixed-case PublicCreator and
  // leave its links stale until the daily reconcile. Matches the
  // case-insensitive resolution used by lib/brand-inspiration.ts. The
  // lower(username) index backs this lookup.
  const pcs = await tx.publicCreator.findMany({
    where: {
      OR: accounts.map((a) => ({
        platform: a.platform,
        username: { equals: a.username, mode: "insensitive" as const },
      })),
    },
    select: { id: true },
  });
  return pcs.map((p) => p.id);
}
