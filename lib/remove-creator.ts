/**
 * Shared "remove a creator from an org's roster" logic for BOTH the brand and
 * the community sides. A community is itself a BRAND-role user (orgType=
 * "COMMUNITY") that owns the same `BrandMembership(brandId, creatorId)` rows, so
 * one keyed-on-org helper serves both — the route layer differs only in its
 * authorization gate (`requireBrandSession` vs `requireCommunityLeader`).
 *
 * REMOVE semantics (reversible, non-destructive):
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
 *
 * NEVER deletes: the creator `User`, their `Video`s, their `PlatformPost`
 * metrics, or the `ConnectedAccount` rows themselves. Removal is fully
 * reversible by re-inviting (the accept flow re-creates the membership and
 * re-attaches the campaign).
 *
 * SECURITY (IDOR): the caller MUST pass an `orgId` it has already proven the
 * live session controls (brand route: `requireBrandSession().brandId`; community
 * route: `requireCommunityLeader().communityId`) — NEVER a value from the
 * request body/params. Because the membership lookup and the account detach are
 * BOTH keyed on that session-derived `orgId`, an actor can only ever remove a
 * creator who is a member of THEIR OWN org. A creatorId that isn't a member of
 * `orgId` returns `{ removed: false }` (treated as 404 by the routes) — it never
 * touches another org's membership or accounts.
 *
 * IDEMPOTENT: a second call for an already-removed creator finds no membership
 * and returns `{ removed: false, ... }` with zeroed counts; the routes surface
 * that as a 404 "not found" without erroring.
 */
import { prisma } from "@/lib/prisma";

export interface RemoveCreatorResult {
  /** True when a membership row existed and was deleted on this call. */
  removed: boolean;
  /** Number of the creator's ConnectedAccounts detached from this org. */
  detachedAccounts: number;
}

/**
 * Remove `creatorId` from the roster of the org identified by `orgId`.
 *
 * Runs the membership delete + account detach inside a single transaction so the
 * roster drop and the metrics detach are observable as one atomic operation
 * (no window where the creator is off the roster but still counting, or vice
 * versa). Returns counts; never throws for the "not a member" case — that path
 * returns `removed: false` so callers can map it to a 404.
 */
export async function removeCreatorFromOrg(
  orgId: string,
  creatorId: string,
): Promise<RemoveCreatorResult> {
  return prisma.$transaction(async (tx) => {
    // Membership is the trust boundary: only a CURRENT member of THIS org can be
    // removed. Absent → idempotent / IDOR-safe no-op (another org's creator, or
    // an already-removed one) — we touch nothing.
    const membership = await tx.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: orgId, creatorId } },
      select: { id: true },
    });

    if (!membership) {
      return { removed: false, detachedAccounts: 0 };
    }

    // Detach the creator's accounts that are attached to one of THIS org's own
    // campaigns. Scoped via the campaign relation (`campaign.brandId === orgId`)
    // so we never touch the creator's accounts on ANOTHER brand's campaign or
    // their campaign-less personal accounts. Already-detached accounts
    // (`disconnectedAt` set) are excluded so the count reflects real work and a
    // re-run stays a no-op.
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

    await tx.brandMembership.delete({ where: { id: membership.id } });

    return { removed: true, detachedAccounts: detach.count };
  });
}
