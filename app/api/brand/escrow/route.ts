/**
 * GET /api/brand/escrow
 *
 * Balance summary (spec §4.1) — the Balance page's (U5, feat/escrow-balance-ui)
 * gate check + tri-bucket header. Contract built against
 * components/brand/EscrowTypes.ts's `EscrowSummary` (that branch's own
 * source of truth, since U2's API hadn't landed at U5's build time) plus two
 * additive fields the coordinator's gap assignment asked for beyond it
 * (`escrowEnabled`, `outstandingDebtCents`) — both extra, so they can never
 * break the page's existing `EscrowSummary` parsing.
 *
 * Gate contract (matches app/brand/balance/page.tsx's `fetchSummary` exactly,
 * which treats BOTH as "not enabled" and bounces to /brand/payments without
 * ever rendering the tri-bucket UI): 404 when `!User.escrowEnabled`.
 *
 * No lazy EscrowAccount creation here — that's `createEscrowDeposit`'s job
 * (spec §2.6, "create an empty EscrowAccount lazily on first deposit"). A
 * read must never have that side effect; an escrow-enabled brand who hasn't
 * deposited yet gets a synthesized all-zero summary instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { getEscrowAccountByBrandId } from "@/lib/escrow/account";
import { deriveEscrowPendingCentsFromDeposits } from "@/lib/escrow/deposits";
import { serializeEscrowAccountForJson } from "@/lib/escrow/serialize";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/**
 * The HELD-cycle alert (lib/pay-cycle-service.ts, U3) carries `shortfallCents`
 * in its `context` JSON but PayCycle itself stores no such column (only
 * `status: "HELD"` — see lib/escrow/cycle-close.ts's `EscrowCloseGateResult`,
 * whose HELD branch is computed transiently at each close ATTEMPT, never
 * persisted). The alert row IS the durable record — one per (payCycle,
 * ESCROW_CYCLE_HELD) via the registry's entity-scoped fingerprint dedup, its
 * `context` overwritten with the LATEST retry's numbers on every re-hold. A
 * missing alert (defensive fallback — recordAlert failures are swallowed by
 * design) reads as 0 rather than throwing.
 */
function extractShortfallCents(context: unknown): number {
  if (context && typeof context === "object" && "shortfallCents" in context) {
    const value = (context as Record<string, unknown>).shortfallCents;
    if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  }
  return 0;
}

export async function GET(_req: NextRequest) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const communityBlocked = await blockIfCommunityOrg(brandId);
  if (communityBlocked) return communityBlocked;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { escrowEnabled: true },
  });
  if (!brand?.escrowEnabled) {
    return NextResponse.json({ error: "Escrow is not enabled for this brand yet." }, { status: 404 });
  }

  const [account, heldPayCycles] = await Promise.all([
    getEscrowAccountByBrandId(brandId),
    prisma.payCycle.findMany({
      where: { brandId, status: "HELD" },
      select: { id: true, periodEnd: true, campaign: { select: { name: true } } },
      orderBy: { periodEnd: "asc" },
    }),
  ]);

  const heldCycles = await Promise.all(
    heldPayCycles.map(async (cycle) => {
      const alert = await prisma.systemAlert.findFirst({
        where: {
          source: ALERT_SOURCES.ESCROW_CYCLE_CLOSE,
          code: ALERT_CODES.ESCROW_CYCLE_HELD,
          entityType: "payCycle",
          entityId: cycle.id,
        },
        orderBy: { lastSeenAt: "desc" },
        select: { context: true },
      });
      return {
        payCycleId: cycle.id,
        campaignName: cycle.campaign.name,
        shortfallCents: extractShortfallCents(alert?.context),
        periodEnd: cycle.periodEnd.toISOString(),
      };
    }),
  );

  if (!account) {
    // escrowEnabled but never deposited — a true, all-zero summary, not a 404
    // (404 means "escrow isn't enabled for this brand", a different fact).
    return NextResponse.json({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 0,
      currency: "USD",
      status: "ACTIVE",
      lifetimeDepositedCents: 0,
      lifetimePaidOutCents: 0,
      heldCycles,
      escrowEnabled: true,
      outstandingDebtCents: 0,
    });
  }

  // pendingCents: derived live from EscrowDeposit rows (this unit's own
  // primitive — deriveEscrowPendingCentsFromDeposits), not the raw cached
  // column, for a customer-facing balance read. availableCents/reservedCents
  // are U1's invariant-checked cached buckets — safe to read directly.
  const [pendingCents, serialized] = await Promise.all([
    deriveEscrowPendingCentsFromDeposits(account.id),
    Promise.resolve(serializeEscrowAccountForJson(account)),
  ]);

  return NextResponse.json({
    availableCents: account.availableCents,
    pendingCents,
    reservedCents: account.reservedCents,
    currency: account.currency,
    status: account.status,
    lifetimeDepositedCents: serialized.lifetimeDepositedCents,
    lifetimePaidOutCents: serialized.lifetimePaidOutCents,
    heldCycles,
    escrowEnabled: true,
    outstandingDebtCents: account.outstandingDebtCents,
  });
}
