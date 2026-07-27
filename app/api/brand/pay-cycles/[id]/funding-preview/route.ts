/**
 * GET /api/brand/pay-cycles/[id]/funding-preview — a READ-ONLY preview of what
 * closing THIS cycle actually does, keyed on the SAME per-creator partition
 * (lib/payout/rail-resolution.ts) the close path uses. Feeds the close-confirm
 * modal so its copy tracks the RESOLVED route — rail + auto payout are set ONLY
 * per creator (owner ruling, 2026-07-23; there is no brand-level default).
 * Performs NO write, funds nothing, locks nothing.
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
 *  - { route: "LEGACY_MANUAL", ... } — no payable creator resolved to an active
 *    lane: unset rail, auto payout off, or a chosen rail's prerequisites lapsed
 *    (kill switch off / integration disconnected / no Connect funding), so this
 *    close pays NOBODY automatically. `railSummary` (below) carries the honest
 *    per-reason breakdown; the modal shows a warning instead of the auto-pay
 *    promise.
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
import { computePreviewPayCycleEntries } from "@/lib/pay-cycle-service";
import {
  resolveRailFacts,
  loadRailOverrides,
  partitionCreatorsByRail,
  deriveCycleRoute,
} from "@/lib/payout/rail-resolution";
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

  // Per-creator rails: the preview resolves the SAME per-creator partition the
  // close will — facts (kill switches, launch gate, prerequisites) + each
  // creator's OWN rail/auto-payout setting (BrandMembership; no brand-level
  // fallback) + the payable entries — so the modal's split summary and the
  // close-time freeze agree by construction.
  const facts = await resolveRailFacts(brandId!);

  // The payable universe (positive, attached, non-self) — the partition's input.
  // For an OPEN cycle these are the in-memory preview entries; for CLOSED/PAID
  // the frozen persisted entries.
  const sourceEntries: Array<{
    creatorId: string | null;
    totalPay: Prisma.Decimal;
  }> =
    entriesOverride ??
    (await prisma.payCycleEntry.findMany({
      where: { payCycleId },
      select: { creatorId: true, totalPay: true },
    }));
  const payableEntries = sourceEntries.filter(
    (e): e is { creatorId: string; totalPay: Prisma.Decimal } =>
      e.creatorId !== null && e.creatorId !== brandId! && e.totalPay.gt(0),
  );
  const payableCreatorIds = payableEntries.map((e) => e.creatorId);
  const prefs = await loadRailOverrides(brandId!, payableCreatorIds);
  const partition = partitionCreatorsByRail(payableCreatorIds, prefs, facts);
  const route = deriveCycleRoute(partition, facts);
  const connectLaneSet = new Set(partition.connect);
  const wiseLaneSet = new Set(partition.wise);

  try {
    // Lane calculators, each SCOPED to its own lane's entries (exactly the scope
    // the close freezes). For a no-override brand the active lane's scope is
    // every payable creator — byte-identical to the pre-partition preview.
    const connectLaneEntries = payableEntries.filter((e) =>
      connectLaneSet.has(e.creatorId),
    );
    const wiseLaneEntries = payableEntries.filter((e) =>
      wiseLaneSet.has(e.creatorId),
    );

    const connectPreview =
      route === "CONNECT" || route === "MIXED"
        ? await previewCycleFundingBreakdown(payCycleId, connectLaneEntries)
        : null;

    // The Wise split: the WISE_BATCH/MIXED lanes pay from it; LEGACY_MANUAL keeps
    // it as the informational "who WOULD have been Wise-payable" (scoped to all
    // payable entries — the pre-partition behaviour for a WISE-chosen brand whose
    // lane lapsed). A pure-CONNECT route never computes it (no Wise work on the
    // Connect path — unchanged).
    const split =
      route === "CONNECT"
        ? null
        : await previewWiseEligibilitySplit(
            brandId!,
            payCycleId,
            prisma,
            route === "LEGACY_MANUAL" ? payableEntries : wiseLaneEntries,
          );

    // Balance observation — fetched whenever the Wise lane moves money (pure
    // WISE_BATCH and MIXED). getWiseAvailableBalance never throws ({ ok: false }
    // on any failure → balanceState "unknown", never a guess).
    let availableBalanceCents: number | null = null;
    let balanceState: ReturnType<typeof computeWiseBalanceState> | undefined;
    if (route === "WISE_BATCH" || route === "MIXED") {
      const balance = await getWiseAvailableBalance(brandId!, "USD");
      availableBalanceCents = balance.ok
        ? Math.round(balance.availableUsd * 100)
        : null;
      balanceState = computeWiseBalanceState(
        availableBalanceCents,
        split?.wiseEligibleTotalCents ?? 0,
      );
    }

    // The per-rail SPLIT SUMMARY the close-confirm modal renders ("N via Wise,
    // N via Stripe, N manual (no payout method set)"). wise/stripe count creators
    // the lanes WILL actually pay; manualCount is everyone else with positive pay
    // (unset, auto-payout-off, or a chosen rail whose lane isn't ready);
    // unsetCount/autoOffCount are the honest, disjoint sub-reasons within
    // manualCount so the modal can name WHY instead of a generic "manual".
    const wisePaidCount =
      (route === "WISE_BATCH" || route === "MIXED") && split
        ? split.eligibleCount
        : 0;
    const stripePaidCount = connectPreview?.fundableCount ?? 0;
    const railSummary = {
      wiseCount: wisePaidCount,
      stripeCount: stripePaidCount,
      manualCount: Math.max(
        0,
        payableEntries.length - wisePaidCount - stripePaidCount,
      ),
      autoOffCount: partition.autoOff.length,
      unsetCount: partition.unset.length,
    };

    if (route === "CONNECT") {
      if (!connectPreview) {
        // Connect route but nothing fundable (no eligible creators). Fix-round H (F1):
        // return 200 WITH the resolved route + a zero debit instead of a 404 — the modal
        // must always learn the route so it never mistakes an unresolved 404 for "safe".
        // No creator is fundable, so this close fires NO ACH debit (breakdown null).
        return NextResponse.json({
          route: "CONNECT",
          breakdown: null,
          totalDebitCents: 0,
          railSummary,
        });
      }
      return NextResponse.json({
        route: "CONNECT",
        ...connectPreview,
        railSummary,
      });
    }

    if (route === "WISE_BATCH") {
      return NextResponse.json({
        route: "WISE_BATCH",
        ...split,
        availableBalanceCents,
        balanceState,
        railSummary,
      });
    }

    if (route === "MIXED") {
      // Per-creator rails: BOTH lanes in one close. The modal binds the Connect
      // debit + plan digest AND the Wise total + set digest, and renders the
      // split summary.
      return NextResponse.json({
        route: "MIXED",
        connect: connectPreview
          ? { ...connectPreview }
          : { breakdown: null, totalDebitCents: 0 },
        wise: {
          ...split,
          availableBalanceCents,
          balanceState,
        },
        railSummary,
      });
    }

    // LEGACY_MANUAL — no lane is active (unset rail, auto payout off, or a
    // chosen rail's prerequisites unmet for everyone). No single "chosen
    // method" names this anymore — each manual creator may be manual for a
    // DIFFERENT reason (per-creator rails, no brand-level default) — so
    // `railSummary` (unsetCount / autoOffCount / manualCount) carries the
    // honest breakdown instead. `split` rides along so a Wise-eligible-looking
    // brand still sees who WOULD have been Wise-payable.
    return NextResponse.json({
      route: "LEGACY_MANUAL",
      ...split,
      railSummary,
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
