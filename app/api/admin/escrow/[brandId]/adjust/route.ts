/**
 * POST /api/admin/escrow/[brandId]/adjust — the AUDITED manual adjustment
 * tool (spec §4.4). `{ amountCents (signed, non-zero), reason (required) }`.
 *
 * U6 fast-follow (H12, second half) — this is now a ROUTER, not a single
 * path:
 *   - |amountCents| <= ESCROW_MAX_ADJUSTMENT_CENTS AND (amountCents < 0 OR
 *     the account isn't FROZEN) -> posts DIRECTLY (201), exactly as before,
 *     through `lib/escrow/adjust.ts`'s audited `postManualEscrowAdjustment`
 *     (U1's `postLedgerEntry` underneath).
 *   - otherwise (over the cap, OR a positive credit on a FROZEN account of
 *     ANY size) -> refuses to post and creates an
 *     `EscrowAdjustmentProposal` instead (202) via `lib/escrow/proposal.ts` —
 *     a DIFFERENT admin must approve it via
 *     POST /api/admin/escrow/proposals/[proposalId]/approve before the
 *     ledger entry is ever written. See lib/escrow/proposal.ts's file header
 *     for the full rationale (this is the "propose→approve" two-step the
 *     original H12 note in this file deferred pending U1's freeze/reopen
 *     primitives, which have since landed on feat/escrow-ledger-core).
 *
 * Never a raw balance edit either way — always through the ledger core.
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
  createAdjustmentProposal,
  ProposalAmountInvalidError,
  ProposalReasonRequiredError,
} from "@/lib/escrow/proposal";
import { getEscrowAccountByBrandId } from "@/lib/escrow/account";
import {
  EscrowAccountFrozenError,
  InsufficientEscrowError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import { serializeEscrowAccountForJson } from "@/lib/escrow/serialize";

type Params = { params: Promise<{ brandId: string }> };

// Coordinator finding H12 (abuse-control hardening): a single break-glass
// adjustment through this form must be capped well below "move a brand's
// entire balance" territory. Configurable (ops can raise it for a
// known-large one-off correction) but fails closed to a conservative
// default — $5,000.00 — so a fat-fingered admin can't post a five/six-figure
// adjustment through a single confirm click without a second admin's
// sign-off (see the file-header note — that second step is now built).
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

// Hard technical ceiling, NOT the business cap above: EscrowLedgerEntry /
// EscrowAccount cent columns are Postgres 4-byte `Int`s. This bound exists
// purely so a fat-fingered extra digit (or a client bug) can never even
// reach the proposal queue with a value the ledger schema can't store —
// every value under it, however large relative to the business cap, is
// still routed to a second-admin proposal rather than rejected outright.
const INT32_ABS_CEILING = 2_147_483_647;

const adjustSchema = z.object({
  amountCents: z
    .number()
    .int()
    .refine((n) => n !== 0, "amountCents must be non-zero")
    .refine(
      (n) => Math.abs(n) <= INT32_ABS_CEILING,
      "amountCents exceeds the ledger's storage range",
    ),
  reason: z.string().trim().min(1, "reason is required").max(2000),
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
  const parsed = adjustSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request body." },
      { status: 400 },
    );
  }
  const { amountCents, reason } = parsed.data;

  // Routing decision (H12, second half). Read-only lookup — never creates
  // the account (a not-yet-existing account behaves as a fresh ACTIVE one
  // for this decision, matching `getOrCreateEscrowAccountInTx`'s own default).
  const existingAccount = await getEscrowAccountByBrandId(brandId);
  const isFrozen = existingAccount?.status === "FROZEN";
  const overCap = Math.abs(amountCents) > resolveMaxAdjustmentAbsCents();
  const needsProposal = overCap || (amountCents > 0 && isFrozen);

  if (needsProposal) {
    try {
      const proposal = await createAdjustmentProposal({
        brandId,
        amountCents,
        reason,
        proposedByUserId: adminUserId,
      });
      return NextResponse.json(
        {
          proposal,
          routedToProposal: true,
          routingReason: overCap
            ? "over_cap"
            : "positive_adjustment_on_frozen_account",
        },
        { status: 202 },
      );
    } catch (err) {
      if (
        err instanceof ProposalReasonRequiredError ||
        err instanceof ProposalAmountInvalidError
      ) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  try {
    const { entry, account } = await postManualEscrowAdjustment({
      brandId,
      amountCents,
      reason,
      adminUserId,
    });
    return NextResponse.json(
      { entry, account: serializeEscrowAccountForJson(account), routedToProposal: false },
      { status: 201 },
    );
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
      // depth in case that contract ever changes underneath this route
      // (the routing decision above should already have diverted every
      // positive-adjustment-on-FROZEN case to a proposal before this point).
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
