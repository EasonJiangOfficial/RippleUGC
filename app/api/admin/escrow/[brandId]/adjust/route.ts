/**
 * POST /api/admin/escrow/[brandId]/adjust — the AUDITED manual adjustment
 * tool (spec §4.4). `{ amountCents (signed, non-zero), reason (required) }`
 * → appends an ADJUSTMENT ledger entry with `createdById` set to the acting
 * admin. Never a raw balance edit — always through `lib/escrow/adjust.ts`
 * (U1's `postLedgerEntry` underneath).
 *
 * Admin-only (break-glass — no bulk mode, no batch body shape by design).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import {
  postManualEscrowAdjustment,
  ManualAdjustmentAmountInvalidError,
  ManualAdjustmentReasonRequiredError,
} from "@/lib/escrow/adjust";
import {
  EscrowAccountFrozenError,
  InsufficientEscrowError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";

type Params = { params: Promise<{ brandId: string }> };

// Coordinator finding H12 (abuse-control hardening): a single break-glass
// adjustment through this form must be capped well below "move a brand's
// entire balance" territory. Configurable (ops can raise it for a
// known-large one-off correction) but fails closed to a conservative
// default — $5,000.00 — so a fat-fingered admin can't post a five/six-figure
// adjustment through a single confirm click. A correction above the cap
// needs a distinct-second-admin approval step (H12's "propose→approve"
// two-step) — NOT YET BUILT here: it depends on primitives (freeze/reopen,
// a persisted pending-approval concept) from U1's round-2 hardening pass,
// which per the coordinator was still landing on feat/escrow-ledger-core at
// the time this unit shipped. Tracked as a fast-follow once that lands
// rather than improvised blind in this PR (see PR description).
const DEFAULT_MAX_ADJUSTMENT_ABS_CENTS = 500_000; // $5,000.00

/** Read fresh per-request (not cached at module load) so an env change takes
 * effect without a redeploy, and so this is directly unit-testable. */
function resolveMaxAdjustmentAbsCents(): number {
  const raw = process.env.ESCROW_MAX_ADJUSTMENT_CENTS;
  if (!raw) return DEFAULT_MAX_ADJUSTMENT_ABS_CENTS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.warn(
      `[admin/escrow/adjust] ESCROW_MAX_ADJUSTMENT_CENTS=${raw} is not a positive integer — falling back to the ${DEFAULT_MAX_ADJUSTMENT_ABS_CENTS}c default.`,
    );
    return DEFAULT_MAX_ADJUSTMENT_ABS_CENTS;
  }
  return parsed;
}

function buildAdjustSchema(maxAbsCents: number) {
  return z.object({
    amountCents: z
      .number()
      .int()
      .refine((n) => n !== 0, "amountCents must be non-zero")
      .refine(
        (n) => Math.abs(n) <= maxAbsCents,
        `amountCents magnitude must be <= ${maxAbsCents}`,
      ),
    reason: z.string().trim().min(1, "reason is required").max(2000),
  });
}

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
  const parsed = buildAdjustSchema(resolveMaxAdjustmentAbsCents()).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request body." },
      { status: 400 },
    );
  }

  try {
    const { entry, account } = await postManualEscrowAdjustment({
      brandId,
      amountCents: parsed.data.amountCents,
      reason: parsed.data.reason,
      adminUserId,
    });
    return NextResponse.json({ entry, account }, { status: 201 });
  } catch (err) {
    if (
      err instanceof ManualAdjustmentReasonRequiredError ||
      err instanceof ManualAdjustmentAmountInvalidError
    ) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof InsufficientEscrowError) {
      return NextResponse.json(
        {
          error: `This adjustment would drive the ${err.bucket} balance negative (have ${err.haveCents}c, requested ${err.requestedCents}c). Refusing.`,
        },
        { status: 409 },
      );
    }
    if (err instanceof EscrowAccountFrozenError) {
      // Note: ADJUSTMENT entries are actually the ONE type allowed on a
      // FROZEN account (lib/escrow/ledger.ts) — this branch is defense in
      // depth in case that contract ever changes underneath this route.
      return NextResponse.json(
        { error: "This brand's escrow account is frozen." },
        { status: 409 },
      );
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

export const POST = withJsonErrorBoundary("admin/escrow/[brandId]/adjust POST", postHandler);
