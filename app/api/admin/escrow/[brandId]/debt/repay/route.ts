/**
 * POST /api/admin/escrow/[brandId]/debt/repay — U6 fast-follow (H12, step
 * 4): apply a brand's repayment against an OPEN `EscrowBrandDebt` row.
 *
 * Deliberately NOT routed through `lib/escrow/adjust.ts` or the
 * second-approver proposal queue — a debt repayment is a DIFFERENT intent
 * from a break-glass balance correction, and `lib/escrow/debt.ts`'s
 * `repayBrandDebtInTx` is ALREADY its own audited, single-admin primitive:
 * bounded by the debt's own outstanding balance (can't inflate a balance
 * beyond what's actually owed back), `createdById`-required, and — per its
 * own contract — posts as an ADJUSTMENT internally and deliberately does
 * NOT touch freeze state (unfreezing stays a separate, deliberate call).
 * See lib/escrow/debt.ts's file header for the full rationale.
 *
 * `{ debtId, amountCents (positive), reason? }` — `debtId` must belong to
 * this route's `[brandId]` (checked below; the debt/repay primitive itself
 * is account-agnostic by design, so this route is where that scoping is
 * enforced). Admin-only.
 */
import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { repayBrandDebt } from "@/lib/escrow/debt";
import { InvalidLedgerEntryError, StaleEscrowVersionError } from "@/lib/escrow/errors";
import { serializeEscrowAccountForJson } from "@/lib/escrow/serialize";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

type Params = { params: Promise<{ brandId: string }> };

const repaySchema = z.object({
  debtId: z.string().min(1),
  amountCents: z.number().int().positive("amountCents must be a positive integer"),
  reason: z.string().trim().max(2000).optional(),
});

async function postHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  const adminUserId = guard.userId!;

  const { brandId } = await params;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, role: true },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found." }, { status: 404 });
  }

  const body = await parseJsonBody(req);
  const parsed = repaySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request body." },
      { status: 400 },
    );
  }

  const debt = await prisma.escrowBrandDebt.findUnique({ where: { id: parsed.data.debtId } });
  if (!debt || debt.brandId !== brandId) {
    return NextResponse.json({ error: "Debt not found for this brand." }, { status: 404 });
  }
  if (debt.status !== "OPEN") {
    return NextResponse.json({ error: "This debt is already resolved." }, { status: 409 });
  }

  try {
    const { debt: updatedDebt, ledgerEntry, account } = await repayBrandDebt({
      debtId: parsed.data.debtId,
      amountCents: parsed.data.amountCents,
      idempotencyKey: `debt-repay:${randomUUID()}`,
      createdById: adminUserId,
    });

    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.API_ADMIN_ESCROW_ADJUST,
      code: ALERT_CODES.ESCROW_MANUAL_ADJUSTMENT,
      message: `Brand debt repayment: brand ${brandId} +${parsed.data.amountCents}c against debt ${debt.id}`,
      context: {
        adminUserId,
        brandId,
        debtId: debt.id,
        amountCents: parsed.data.amountCents,
        reason: parsed.data.reason ?? null,
        ledgerEntryId: ledgerEntry.id,
      },
      entityType: "escrowAccount",
      entityId: account.id,
    });

    return NextResponse.json({
      debt: updatedDebt,
      ledgerEntry,
      account: serializeEscrowAccountForJson(account),
    });
  } catch (err) {
    if (err instanceof InvalidLedgerEntryError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof StaleEscrowVersionError) {
      return NextResponse.json(
        { error: "The account changed concurrently — please retry." },
        { status: 409 },
      );
    }
    throw err;
  }
}

export const POST = withJsonErrorBoundary("admin/escrow/[brandId]/debt/repay POST", postHandler);
