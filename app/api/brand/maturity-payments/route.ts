/**
 * GET /api/brand/maturity-payments — list a brand's PayCycleMaturityPayment
 * rows (the maturity-window top-up payouts generated when a MATURITY_WINDOW pay
 * cycle settles). A NEW, dedicated read route — kept SEPARATE from the hardened
 * `/api/brand/payments` GET so that route (and its money-path tests) stay
 * untouched. The brand Payments page fetches BOTH and renders their union in the
 * "All Payments" table.
 *
 * READ-only, any team member (owner OR manager) of the brand, scoped to the
 * resolved brandId — exactly like the per-Payment list endpoint.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";

export async function GET(_req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const rows = await prisma.payCycleMaturityPayment.findMany({
    where: { brandId: brand.brandId },
    orderBy: { createdAt: "desc" },
    include: {
      // creator is null for a row whose creator was deleted (FK SET NULL); the
      // deleted*Snapshot columns carry the identity fallback for that case.
      creator: { select: { id: true, name: true, email: true } },
      // The originating cycle's campaign, reached through the settlement — a
      // maturity payment has no direct campaign FK (originPayCycleId is a plain,
      // non-unique reference). Two-level include, read-only.
      settlement: {
        select: {
          payCycle: {
            select: {
              periodStart: true,
              periodEnd: true,
              campaign: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  });

  const maturityPayments = rows.map((r) => ({
    id: r.id,
    brandId: r.brandId,
    creatorId: r.creatorId,
    amount: toNum(r.amount),
    currency: r.currency,
    method: r.method,
    provider: r.provider,
    status: r.status,
    referenceId: r.referenceId,
    providerPayoutId: r.providerPayoutId,
    note: r.note,
    createdAt: r.createdAt,
    creator: r.creator,
    campaign: r.settlement?.payCycle?.campaign ?? null,
    // Rolling settlement — the ORIGIN cycle window this top-up was earned in,
    // so the payments table can attribute it ("extra from Jun 1 – Jun 14") and
    // render it visually distinct from a normal current-cycle payout.
    originCycle: r.settlement?.payCycle
      ? {
          periodStart: r.settlement.payCycle.periodStart,
          periodEnd: r.settlement.payCycle.periodEnd,
        }
      : null,
    deletedCreatorName: r.deletedCreatorName,
    deletedCreatorEmail: r.deletedCreatorEmail,
    deletedBrandName: r.deletedBrandName,
    deletedBrandEmail: r.deletedBrandEmail,
  }));

  return NextResponse.json({ maturityPayments });
}
