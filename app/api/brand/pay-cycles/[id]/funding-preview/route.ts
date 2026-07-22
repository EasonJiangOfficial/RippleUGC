/**
 * GET /api/brand/pay-cycles/[id]/funding-preview — a READ-ONLY preview of what
 * closing THIS cycle actually does, keyed on the SAME `resolvePayoutRoute` the
 * close path uses (Codex F1). Feeds the close-confirm modal so its copy tracks the
 * RESOLVED route — not the brand's chosen `brandPayoutMethod` alone. Performs NO
 * write, funds nothing, locks nothing.
 *
 * Response is discriminated by `route`:
 *  - { route: "CONNECT", breakdown, totalDebitCents } — the brand-borne Stripe fee
 *    breakdown + ACH total (byte-identical to the prior payload plus the `route`
 *    tag).
 *  - { route: "WISE_BATCH", wiseEligibleTotalCents, eligibleCount, ineligibleCount,
 *    eligibleCreatorIds, digest, availableBalanceCents, balanceState } — the
 *    Wise-eligible subtotal + how many creators fall to the manual lane (F8), PLUS
 *    (Phase C, gap G3) a balance observation: the brand's currently observed Wise
 *    USD balance in cents (`null` on any fetch failure) and whether it covers the
 *    eligible total (`"sufficient" | "insufficient" | "unknown"`). Previously the
 *    ONLY balance check ran AFTER the cycle closed (wise-batch.ts's pre-flight), so
 *    a successful close could pay nobody — this surfaces the same observation
 *    BEFORE the brand confirms.
 *  - { route: "LEGACY_MANUAL", chosenMethod, ... } — the brand CHOSE a rail whose
 *    prerequisites lapsed (kill switch off / integration disconnected / no Connect
 *    funding), so this close pays NOBODY automatically. The modal shows a warning
 *    instead of the auto-pay promise.
 *
 * Auth:
 *  - requireBrandSession — the caller's brand;
 *  - guardAdminImpersonation — an admin acting-AS a brand must never preview (or
 *    initiate) that brand's real debit, mirroring the close route's guard;
 *  - ownership/existence — the cycle must belong to the caller's brand (404, no
 *    existence leak on a foreign cycle id) on EVERY route (F9).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { previewCycleFundingBreakdown } from "@/lib/stripe/connect-payouts-worker";
import {
  resolvePayoutRoute,
  computePreviewPayCycleEntries,
} from "@/lib/pay-cycle-service";
import {
  previewWiseEligibilitySplit,
  computeWiseBalanceState,
} from "@/lib/payout/wise-eligibility";
import { getWiseAvailableBalance } from "@/lib/payout/wise-payouts";
import type { Prisma } from "@prisma/client";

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
    select: { brandId: true, status: true },
  });
  // 404 on both "doesn't exist" and "not mine" — no existence leak on foreign ids.
  if (!cycle || cycle.brandId !== brandId!) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  // Fix-round I (I-1): an OPEN cycle carries NO materialised PayCycleEntry rows, so the
  // CONNECT/Wise preview would read empty rows and report a phantom $0 debit while the
  // actual close (which recomputes) debits the full amount. Round-H fixed the phantom by
  // MATERIALISING the entries here — but that made this GET a WRITE that could clobber a
  // cycle a concurrent close had just CLOSED, and let a non-OWNER GET mutate payout data.
  // Now the preview is a PURE calculator: compute the would-be entries IN MEMORY (no
  // PayCycleEntry writes, no cycle-total rewrite, no boundary lock) and thread them to the
  // route calculators below. A CLOSED/PAID cycle's entries are already frozen, so we read
  // them (override left undefined). The ONLY code that MATERIALISES entries is
  // closePayCycle, under the lock, on an OPEN cycle.
  let entriesOverride:
    | Array<{ creatorId: string; totalPay: Prisma.Decimal }>
    | undefined;
  if (cycle.status === "OPEN") {
    try {
      entriesOverride = await computePreviewPayCycleEntries(payCycleId);
    } catch (err) {
      // A mid-request delete surfaces as "Pay cycle not found" → 404 parity. Any other
      // failure to compute must NOT fabricate a $0 preview the brand could close against —
      // propagate to the 500 path so the modal blocks the auto-debit close.
      if (err instanceof Error && err.message === "Pay cycle not found") {
        return NextResponse.json(
          { error: "Pay cycle not found" },
          { status: 404 },
        );
      }
      throw err;
    }
  }

  // The SINGLE source of truth: resolve the route the actual close will take —
  // re-checks the kill switch FRESH + the integration status live. This is what
  // makes the WISE-chosen-but-unavailable case surface as LEGACY_MANUAL here.
  const [route, brand] = await Promise.all([
    resolvePayoutRoute(brandId!),
    prisma.user.findUnique({
      where: { id: brandId! },
      select: { brandPayoutMethod: true },
    }),
  ]);
  const chosenMethod = brand?.brandPayoutMethod ?? "STRIPE_CONNECT";

  try {
    if (route === "CONNECT") {
      const preview = await previewCycleFundingBreakdown(
        payCycleId,
        entriesOverride,
      );
      if (!preview) {
        // Connect route but nothing fundable (no eligible creators). Fix-round H (F1):
        // return 200 WITH the resolved route + a zero debit instead of a 404 — the modal
        // must always learn the route so it never mistakes an unresolved 404 for "safe".
        // No creator is fundable, so this close fires NO ACH debit (breakdown null).
        return NextResponse.json({
          route: "CONNECT",
          breakdown: null,
          totalDebitCents: 0,
        });
      }
      return NextResponse.json({ route: "CONNECT", ...preview });
    }

    // WISE_BATCH or LEGACY_MANUAL: compute the Wise-eligible split from the cycle's
    // entries. For an OPEN cycle we pass the in-memory entries (I-1 pure preview); for a
    // CLOSED cycle (override undefined) it re-reads the frozen entries and throws "Pay
    // cycle not found" if it was deleted mid-request → mapped to 404 below (F9 parity).
    const split = await previewWiseEligibilitySplit(
      brandId!,
      payCycleId,
      prisma,
      entriesOverride,
    );

    if (route === "WISE_BATCH") {
      // Phase C (gap G3): the ONLY balance check used to run AFTER the cycle closed
      // (wise-batch.ts's own pre-flight) — a successful close could pay nobody. Fetch
      // the SAME observed balance the batch's pre-flight would see (reuses its
      // credential-loading + wiseGetBalances/sumAvailableBalance under the hood) so
      // the brand can see, BEFORE confirming, whether the close is actually fundable.
      // getWiseAvailableBalance never throws — { ok: false } on ANY failure (no
      // integration, corrupted creds, network, unexpected shape), which this maps to
      // availableBalanceCents: null → balanceState: "unknown" (never a guess).
      const balance = await getWiseAvailableBalance(brandId!, "USD");
      const availableBalanceCents = balance.ok
        ? Math.round(balance.availableUsd * 100)
        : null;
      const balanceState = computeWiseBalanceState(
        availableBalanceCents,
        split.wiseEligibleTotalCents,
      );
      return NextResponse.json({
        route: "WISE_BATCH",
        ...split,
        availableBalanceCents,
        balanceState,
      });
    }

    // LEGACY_MANUAL — the chosen rail's prerequisites are unmet. Carry the chosen
    // method so the modal names the right unavailability, plus the split so a
    // WISE-chosen brand still sees who WOULD have been Wise-payable.
    return NextResponse.json({
      route: "LEGACY_MANUAL",
      chosenMethod,
      ...split,
    });
  } catch (err) {
    // C4/F9: the cycle can be deleted between the ownership read above and the
    // compute call. Treat a mid-request delete as 404 on EVERY route, never a 500.
    if (err instanceof Error && err.message === "Pay cycle not found") {
      return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
    }
    throw err;
  }
}
