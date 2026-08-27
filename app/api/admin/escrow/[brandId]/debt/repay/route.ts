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
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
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
  /**
   * D-6 — OPTIONAL, and the escape hatch rather than the mechanism.
   *
   * Same idea as `POST /api/brand/escrow/deposit`, which has required a
   * client-generated key on its money-moving route since U2. It is OPTIONAL
   * here so the existing admin panel keeps working unchanged; supplying one is
   * how an admin says "this really IS a second, separate repayment of the same
   * amount" and deliberately opts out of the derived key below.
   */
  idempotencyKey: z.string().trim().min(8).max(200).optional(),
});

/**
 * ═══ D-6 — WHY THIS KEY IS DERIVED AND NOT `randomUUID()` ══════════════════
 * This route used to build `debt-repay:${randomUUID()}`. A fresh key on every
 * request means `postLedgerEntryInTx` can never recognise a replay, so
 * `repayBrandDebtInTx`'s `posted.duplicate` short-circuit — written
 * specifically to stop a second credit landing — was UNREACHABLE.
 *
 * The `status !== "OPEN"` → 409 gate above made a FULL repayment safe by
 * accident: the first call resolves the debt, so the second is refused. A
 * PARTIAL repayment leaves the debt OPEN, so a double-click or a client retry
 * sailed straight through and credited `availableCents` TWICE from ONE real
 * payment — real balance minted from money that arrived once.
 *
 * Deriving the key from (debt, amount, acting admin) makes the same repayment
 * the same key, which is exactly what the ledger's UNIQUE index and the
 * duplicate short-circuit need in order to work at all.
 *
 * ⚠️ IT DELIBERATELY DOES NOT INCLUDE THE DEBT'S CURRENT OUTSTANDING BALANCE.
 * That was the tempting version, and it is wrong: the first call CHANGES the
 * balance, so a retry issued after it commits would derive a DIFFERENT key and
 * double-credit anyway — the precise case this exists to stop.
 */
function repaymentIdempotencyKey(input: {
  debtId: string;
  amountCents: number;
  adminUserId: string;
  supplied?: string;
}): string {
  return input.supplied
    ? `debt-repay:${input.supplied}`
    : `debt-repay:${input.debtId}:${input.amountCents}:${input.adminUserId}`;
}

async function postHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin("escrow.adjust");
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

  const idempotencyKey = repaymentIdempotencyKey({
    debtId: parsed.data.debtId,
    amountCents: parsed.data.amountCents,
    adminUserId,
    supplied: parsed.data.idempotencyKey,
  });

  // ═══ D-6, SECOND LAYER — TELL THE ADMIN, DO NOT JUST NO-OP ════════════════
  // The deterministic key above is what makes a replay SAFE: the ledger's
  // UNIQUE index and `posted.duplicate` guarantee one credit even if two
  // requests race, and that race is handled correctly without this lookup.
  // This lookup is what makes the replay HONEST — without it a retry returns
  // 200 with silently unchanged numbers, which on a money screen reads as a
  // second successful repayment. Racy by nature (two truly concurrent calls
  // can both miss it), and that is fine: the transaction is the correctness
  // layer, this is the message layer.
  const alreadyApplied = await prisma.escrowLedgerEntry.findUnique({
    where: { idempotencyKey },
  });
  if (alreadyApplied) {
    return NextResponse.json(
      {
        error:
          "This repayment has already been applied (ledger entry " +
          `${alreadyApplied.id}). If this is a genuine SECOND repayment of the ` +
          "same amount, re-send it with a distinct idempotencyKey.",
      },
      { status: 409 },
    );
  }

  try {
    const { debt: updatedDebt, ledgerEntry, account } = await repayBrandDebt({
      debtId: parsed.data.debtId,
      amountCents: parsed.data.amountCents,
      idempotencyKey,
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
        { error: "The account changed concurrently. Please retry." },
        { status: 409 },
      );
    }
    throw err;
  }
}

export const POST = routeHandler("admin/escrow/[brandId]/debt/repay POST", postHandler);
