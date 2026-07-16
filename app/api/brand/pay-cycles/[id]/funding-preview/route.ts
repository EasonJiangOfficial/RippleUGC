/**
 * GET /api/brand/pay-cycles/[id]/funding-preview — a READ-ONLY preview of the
 * brand-borne Stripe Connect fee breakdown that closing THIS cycle would debit.
 * Feeds the close-confirm modal so the brand sees the fee lines + total before it
 * triggers the ACH debit. Performs NO write, funds nothing, locks nothing.
 *
 * Auth:
 *  - requireBrandSession — the caller's brand;
 *  - guardAdminImpersonation — an admin acting-AS a brand must never preview (or
 *    initiate) that brand's real debit, mirroring the close route's guard;
 *  - ownership — the cycle must belong to the caller's brand (404, no existence
 *    leak on a foreign cycle id).
 *
 * Returns 404 when the cycle is not the caller's, when Connect is disabled, or
 * when the cycle has no fundable creators (nothing to debit) — the modal treats a
 * non-OK response as "no preview" and never blocks close on it.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { previewCycleFundingBreakdown } from "@/lib/stripe/connect-payouts-worker";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // Act-as must not preview a brand's debit (same posture as closing the cycle).
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { id: payCycleId } = await params;

  const cycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
    select: { brandId: true },
  });
  // 404 on both "doesn't exist" and "not mine" — no existence leak on foreign ids.
  if (!cycle || cycle.brandId !== brandId!) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  // WISE-routed brands: there is NO Stripe fee breakdown — creators are paid from the
  // brand's own Wise balance and Wise charges its own fees. Return a Wise-branch
  // payload the close-confirm modal renders as its Wise copy (no Stripe fee lines),
  // and never run the Connect preview (which would compute an irrelevant breakdown).
  const brand = await prisma.user.findUnique({
    where: { id: brandId! },
    select: { brandPayoutMethod: true },
  });
  if (brand?.brandPayoutMethod === "WISE") {
    return NextResponse.json({ method: "WISE" });
  }

  let preview: Awaited<ReturnType<typeof previewCycleFundingBreakdown>>;
  try {
    preview = await previewCycleFundingBreakdown(payCycleId);
  } catch (err) {
    // C4: the cycle can be deleted between the ownership read above and this call
    // (computeFundingPlan throws "Pay cycle not found"). Treat a mid-request delete
    // as 404, never a 500.
    if (err instanceof Error && err.message === "Pay cycle not found") {
      return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
    }
    throw err;
  }
  if (!preview) {
    return NextResponse.json(
      { error: "No funding preview available" },
      { status: 404 },
    );
  }

  // Amounts are already Int cents — pass through as plain numbers.
  return NextResponse.json(preview);
}
