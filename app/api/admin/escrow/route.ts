/**
 * GET /api/admin/escrow — all-brands escrow overview (spec §4.4, U6).
 *
 * Admin-only. Returns, for every BRAND-role/BRAND-orgType user (COMMUNITY
 * orgs never run pay cycles or payouts — see schema.prisma OrgType doc
 * comment — so they're excluded here exactly like every other payout admin
 * surface):
 *   - `escrowEnabled` (the per-brand rollout flag, spec §6/D3) and whether
 *     the brand already has an `EscrowAccount` row (lazily created on first
 *     deposit/adjustment — spec §2.6 — so "flag on, no account yet" is a
 *     normal pre-first-deposit state, not an error).
 *   - the account's tri-bucket cached balances (available / pending /
 *     reserved) + status (ACTIVE | FROZEN) when an account exists.
 *
 * Also returns the most recent ledger activity across ALL escrow accounts
 * (global feed, newest first) so an operator can eyeball recent money
 * movement without drilling into a specific brand.
 *
 * `heldCycles` is always `[]` in this unit: HELD is a PayCycleStatus value
 * introduced by U3 (close-time reservation + HOLD gating), which is a
 * SIBLING unit (not a dependency of U6 — only U1/escrow-ledger-core is).
 * The shape is wired now so the admin page's "Held cycles" section renders
 * correctly the moment U3 lands and starts writing HELD cycles; until then
 * it is honestly empty rather than faked.
 *
 * `proposals` (U6 fast-follow, H12) — every PENDING EscrowAdjustmentProposal
 * across ALL brands (oldest first, so the stalest/most-urgent surfaces at
 * the top of the queue), each carrying a lazily-computed `expired` flag —
 * per lib/escrow/proposal.ts, expiry itself is only ever ACTUALLY applied
 * (PENDING -> EXPIRED) at resolution time (no cron), but the queue should
 * still visibly grey out an aged-out row rather than let an admin discover
 * "expired" only after clicking Approve.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { serializeEscrowAccountForJsonOrNull } from "@/lib/escrow/serialize";
import { isProposalExpired } from "@/lib/escrow/proposal";

const RECENT_ACTIVITY_LIMIT = 30;

async function getHandler(_req: NextRequest): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;

  const [brands, recentActivity, pendingProposals] = await Promise.all([
    prisma.user.findMany({
      where: { role: "BRAND", orgType: { not: COMMUNITY_ORG_TYPE } },
      select: {
        id: true,
        email: true,
        brandName: true,
        escrowEnabled: true,
        createdAt: true,
        escrowAccount: {
          select: {
            id: true,
            currency: true,
            availableCents: true,
            pendingCents: true,
            reservedCents: true,
            lifetimeDepositedCents: true,
            lifetimePaidOutCents: true,
            outstandingDebtCents: true,
            status: true,
            updatedAt: true,
          },
        },
      },
      orderBy: [{ escrowEnabled: "desc" }, { brandName: "asc" }],
    }),
    prisma.escrowLedgerEntry.findMany({
      take: RECENT_ACTIVITY_LIMIT,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        escrowAccountId: true,
        brandId: true,
        type: true,
        amountCents: true,
        balanceAfterCents: true,
        currency: true,
        refType: true,
        refId: true,
        memo: true,
        createdById: true,
        createdAt: true,
      },
    }),
    prisma.escrowAdjustmentProposal.findMany({
      where: { status: "PENDING" },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  // Resolve brand names for the recent-activity feed + proposal queue in one
  // extra query rather than N+1ing — both are cross-brand feeds that can't
  // reuse the `brands` select above (a brand with escrowEnabled=false could
  // still have historical ledger rows / a proposal from before an admin
  // flipped the flag back off).
  const proposerIds = pendingProposals.map((p) => p.proposedByUserId);
  const relatedUserIds = [
    ...new Set([...recentActivity.map((e) => e.brandId), ...pendingProposals.map((p) => p.brandId), ...proposerIds]),
  ];
  const relatedUsers = relatedUserIds.length
    ? await prisma.user.findMany({
        where: { id: { in: relatedUserIds } },
        select: { id: true, brandName: true, email: true },
      })
    : [];
  const nameById = new Map(relatedUsers.map((u) => [u.id, u.brandName ?? u.email]));

  return NextResponse.json({
    brands: brands.map((b) => ({
      id: b.id,
      email: b.email,
      brandName: b.brandName ?? b.email,
      escrowEnabled: b.escrowEnabled,
      createdAt: b.createdAt,
      account: serializeEscrowAccountForJsonOrNull(b.escrowAccount),
    })),
    recentActivity: recentActivity.map((e) => ({
      ...e,
      brandName: nameById.get(e.brandId) ?? e.brandId,
    })),
    proposals: pendingProposals.map((p) => ({
      ...p,
      brandName: nameById.get(p.brandId) ?? p.brandId,
      proposedByName: nameById.get(p.proposedByUserId) ?? p.proposedByUserId,
      expired: isProposalExpired(p),
    })),
    // See file-header note — populated once U3 (cycle-gating HOLD state) lands.
    heldCycles: [],
  });
}

export const GET = withJsonErrorBoundary("admin/escrow GET", getHandler);
