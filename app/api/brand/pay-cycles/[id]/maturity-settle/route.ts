/**
 * Cycle payout maturity window (pay stack 3) — POST
 * /api/brand/pay-cycles/[id]/maturity-settle
 *
 * The brand-confirm fallback for a maturity settlement wave: recomputes the
 * post-close delta and, on success, materialises PayCycleMaturityPayment rows
 * (PENDING, deferred dispatch — see settleCycleMaturity's doc comment). All
 * gating lives in the service now (rolling settlement): PENDING/PARTIAL with the
 * window still OPEN confirm a PARTIAL top-up wave, READY/HELD confirm the final
 * SETTLED wave, an already-SETTLED row is an idempotent no-op, a terminal
 * SKIPPED row is rejected (400 via MaturitySettlementNotReadyError), and a
 * PENDING/PARTIAL row whose window has ENDED is refused (409 via
 * MaturityFinalWaveNotConsentedError) — that wave would be FINAL against a
 * settlement the nightly sweep has not yet published as READY, so there is no
 * figure the brand was shown and consented to. No UI reaches that state (the
 * payments page only renders a button for READY/HELD); it is closed here so a
 * hand-rolled POST cannot route around the consent step either.
 * The primary settlement path is now the automatic close-triggered driver
 * (settleMaturityOnClose) + the nightly sweep; this route remains the manual
 * fallback. Mirrors the close route's auth/ownership/error-shape pattern exactly
 * (requireSession + guardAdminImpersonation + blockIfCommunityOrg + manual
 * brandId ownership check) since this is the same "money-adjacent pay-cycle
 * action" family. `settled` is true only for a terminal SETTLED outcome; a
 * PARTIAL wave returns settled:false with its freshly-paid `payments`.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import {
  settleCycleMaturity,
  sumMaturityPaidCentsBySettlement,
  MaturityFinalWaveNotConsentedError,
  MaturitySettlementNotFoundError,
  MaturitySettlementNotReadyError,
} from "@/lib/pay-cycle-service";
import { blockIfCommunityOrg } from "@/lib/community";
import { toNum } from "@/lib/money";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Same money-adjacent guard as the close/cancel routes: an admin act-as
  // must never confirm a real (or escrow-reserved) settlement on a brand's
  // behalf, and COMMUNITY orgs never run pay cycles at all.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const communityBlocked = await blockIfCommunityOrg(userId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: { brandId: true },
  });

  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }
  if (payCycle.brandId !== userId!) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  try {
    const result = await settleCycleMaturity(id);
    // Round 6 — the confirm toast used to read "Maturity window closed — nothing
    // additional owed" whenever this wave's delta was 0, which is exactly what a
    // settlement whose earlier payouts ALL FAILED looks like: the failures were
    // reversed back into the reservation and re-entered the baseline, so the
    // delta is 0 while creators are still unpaid. Hand the client the
    // disbursement split so it can tell "nothing owed" from "owed, unpaid".
    const totals = (await sumMaturityPaidCentsBySettlement([result.settlement.id])).get(
      result.settlement.id,
    ) ?? {
      paidOutCents: 0,
      reconcilingCents: 0,
      awaitingPayoutCents: 0,
      failedCents: 0,
    };
    // Serialize Decimal money columns to plain numbers, same convention as
    // the close route's response.
    return NextResponse.json({
      settled: result.settlement.status === "SETTLED",
      status: result.settlement.status,
      totalDeltaCents: result.settlement.totalDeltaCents ?? 0,
      held: result.held,
      ...totals,
      payments: result.payments.map((p) => ({
        ...p,
        amount: toNum(p.amount),
      })),
    });
  } catch (err) {
    // Round 6 — the window has ended, so this would be a FINAL wave, but the
    // settlement is still PENDING/PARTIAL: the nightly sweep has not published
    // it as READY, so there is no figure the brand has been shown and consented
    // to. 409 (not 400/500): the request is well-formed and will become valid
    // once the sweep resolves the row, which is a state conflict, not a
    // client error and not a server fault.
    if (err instanceof MaturityFinalWaveNotConsentedError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (
      err instanceof MaturitySettlementNotFoundError ||
      err instanceof MaturitySettlementNotReadyError
    ) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const message =
      err instanceof Error ? err.message : "Failed to settle maturity top-up";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
