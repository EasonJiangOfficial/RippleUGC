/**
 * Campaign deletion — graceful dissolution (audit cross P1-6).
 *
 * Plain `prisma.campaign.delete()` previously orphaned data: it set every
 * ConnectedAccount.campaignId to null (schema onDelete: SetNull) but left all
 * PlatformPost rows, their pay-rate *Snapshot fields, and every UnifiedVideo /
 * UnifiedVideoLink intact. Consequences:
 *   - earnings for those posts silently vanished (the finances route builds
 *     its account set from accounts of *existing* campaigns), and
 *   - if the account was later attached to a *different* campaign, the stale
 *     posts followed it and were mis-attributed.
 *
 * `dissolveCampaign` deletes a campaign cleanly, inside one transaction:
 *   1. Delete the campaign's PlatformPosts (synced videos) — this cascades
 *      away their UnifiedVideoLinks and PlatformPostHashes, which is what
 *      removes their earnings (earnings are derived from PlatformPost rows).
 *   2. Detach the campaign's ConnectedAccounts (campaignId → null). The
 *      accounts SURVIVE and stay reconnectable — only their campaign link
 *      is cleared.
 *   3. Dissolve UnifiedVideo groups gracefully — any group that drops below
 *      2 links after step 1 is deleted (a 1-link "group" groups nothing and
 *      would otherwise wedge the matcher); groups still holding ≥2 links
 *      stay intact.
 *   4. Delete the campaign row itself.
 *
 * Steps 1-4 run in a single interactive transaction so a failure can never
 * leave the campaign half-dissolved.
 */
import { prisma } from "@/lib/prisma";

/**
 * Thrown when dissolveCampaign() detects a publish that is in-flight at the
 * moment of dissolution — a PostTarget in PUBLISHING. This is the delete-side
 * half of the campaign-delete TOCTOU defence: the route's pre-flight count can
 * pass and then a worker/retry publish can claim a target before this
 * transaction runs. Aborting here (and the connectedAccount write-lock that
 * forces this transaction to serialize behind any concurrent retry claim)
 * guarantees a campaign is never dissolved while one of its videos is being
 * published. The DELETE route maps this to a 409.
 */
export class CampaignDeleteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CampaignDeleteBlockedError";
  }
}

export interface DissolveCampaignResult {
  /** PlatformPost rows deleted (their earnings + UnifiedVideoLinks removed). */
  platformPostsDeleted: number;
  /** ConnectedAccounts detached from the campaign (campaignId → null). */
  accountsDetached: number;
  /** UnifiedVideo groups deleted because they fell below 2 links. */
  unifiedVideosDissolved: number;
}

/**
 * Delete a campaign and gracefully dissolve everything anchored to it.
 * The caller is responsible for authorization and any pre-flight guards
 * (e.g. blocking deletion while posts are actively publishing).
 */
export async function dissolveCampaign(
  campaignId: string,
): Promise<DissolveCampaignResult> {
  return prisma.$transaction(async (tx) => {
    // 1. Find the campaign's connected accounts.
    const accounts = await tx.connectedAccount.findMany({
      where: { campaignId },
      select: { id: true },
    });
    const accountIds = accounts.map((a) => a.id);

    // 2. Find every PlatformPost on those accounts, and the distinct
    //    UnifiedVideo groups they belong to — captured BEFORE deletion so we
    //    know which groups to re-evaluate afterwards.
    const platformPosts = accountIds.length
      ? await tx.platformPost.findMany({
          where: { connectedAccountId: { in: accountIds } },
          select: {
            id: true,
            unifiedVideoLink: { select: { unifiedVideoId: true } },
          },
        })
      : [];

    const platformPostIds = platformPosts.map((p) => p.id);
    const touchedUnifiedVideoIds = Array.from(
      new Set(
        platformPosts
          .map((p) => p.unifiedVideoLink?.unifiedVideoId)
          .filter((uvId): uvId is string => !!uvId),
      ),
    );

    // 3. Delete the PlatformPosts. onDelete: Cascade removes each post's
    //    UnifiedVideoLink and PlatformPostHash — this is what strips their
    //    earnings (earnings are derived purely from PlatformPost rows).
    let platformPostsDeleted = 0;
    if (platformPostIds.length) {
      const res = await tx.platformPost.deleteMany({
        where: { id: { in: platformPostIds } },
      });
      platformPostsDeleted = res.count;
    }

    // 4. Dissolve UnifiedVideo groups gracefully. After the deletion above,
    //    re-count the links of every touched group; a group left with fewer
    //    than 2 links is no longer grouping anything cross-platform and is
    //    deleted. Groups that still hold ≥2 valid links stay intact.
    let unifiedVideosDissolved = 0;
    if (touchedUnifiedVideoIds.length) {
      const survivors = await tx.unifiedVideoLink.groupBy({
        by: ["unifiedVideoId"],
        where: { unifiedVideoId: { in: touchedUnifiedVideoIds } },
        _count: { _all: true },
      });
      const stillValid = new Set(
        survivors
          .filter((g) => g._count._all >= 2)
          .map((g) => g.unifiedVideoId),
      );
      const toDissolve = touchedUnifiedVideoIds.filter(
        (uvId) => !stillValid.has(uvId),
      );
      if (toDissolve.length) {
        const res = await tx.unifiedVideo.deleteMany({
          where: { id: { in: toDissolve } },
        });
        unifiedVideosDissolved = res.count;
      }
    }

    // 5. Detach the connected accounts — they survive and remain
    //    reattachable. (The schema's onDelete: SetNull would do this too on
    //    campaign.delete(), but doing it explicitly keeps the whole
    //    dissolution observable inside this one transaction.)
    //
    //    This updateMany also acquires row-level write locks on every one of
    //    the campaign's accounts. The retry-target route write-touches the
    //    SAME account row inside its own claim transaction — so this statement
    //    blocks until any concurrent retry claim commits, which is what makes
    //    the in-flight re-check in step 6 reliable.
    let accountsDetached = 0;
    if (accountIds.length) {
      const res = await tx.connectedAccount.updateMany({
        where: { id: { in: accountIds } },
        data: { campaignId: null },
      });
      accountsDetached = res.count;
    }

    // 6. In-flight publish guard (campaign-delete TOCTOU defence). The DELETE
    //    route's pre-flight count can pass and then a worker/retry publish can
    //    claim a target (status → PUBLISHING) before this transaction runs.
    //    Step 5's updateMany serialized us behind any concurrent retry claim,
    //    so by now every committed in-flight claim is visible. If any of the
    //    campaign's PostTargets is PUBLISHING, abort the whole dissolution —
    //    a video must never have its campaign deleted out from under it
    //    mid-publish.
    const inFlight = await tx.postTarget.count({
      where: {
        status: "PUBLISHING",
        scheduledPost: { campaignId },
      },
    });
    if (inFlight > 0) {
      throw new CampaignDeleteBlockedError(
        `Cannot dissolve campaign ${campaignId}: ${inFlight} target(s) are publishing right now.`,
      );
    }

    // 6b. Escrow epic (U3 round 2, M13/M20/L3) — the campaign's PayCycles
    //     cascade on the delete below, which would cascade away any OPEN
    //     EscrowReservation with it (schema.prisma). A reservation is a real
    //     hold against the brand's escrow availableCents; silently deleting
    //     it here would strand that money in `reservedCents` forever with no
    //     compensating release. Block the same way step 6 blocks an
    //     in-flight publish (CampaignDeleteBlockedError → 409) — the owner
    //     must resolve/release the reservation (close/pay or cancel the
    //     cycle) before the campaign can be dissolved. Aligns with U1's FK
    //     on EscrowReservation.payCycle, the DB-level backstop for the same
    //     invariant.
    const openReservations = await tx.escrowReservation.count({
      where: { status: "OPEN", payCycle: { campaignId } },
    });
    if (openReservations > 0) {
      throw new CampaignDeleteBlockedError(
        `Cannot dissolve campaign ${campaignId}: ${openReservations} pay cycle(s) have an OPEN escrow reservation. Resolve (close/pay or cancel) those cycles first.`,
      );
    }

    // 7. Delete the campaign itself. Its remaining children (ScheduledPosts,
    //    PayCycles, Payments, InspirationSources, documents, …) cascade or
    //    SetNull per the schema's onDelete rules.
    await tx.campaign.delete({ where: { id: campaignId } });

    return { platformPostsDeleted, accountsDetached, unifiedVideosDissolved };
  });
}
