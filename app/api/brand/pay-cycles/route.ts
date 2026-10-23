import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { WISE_PAYMENT_PROVIDER } from "@/lib/payout/wise-batch-queue";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { requireBrandManager } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import {
  calculateLivePayCycleOwedEntries,
  computeMaturitySettlementDelta,
  createPayCycle,
  ensureBrandPayCycles,
  payCycleEarningsCampaignSelect,
  sumMaturityPaidCentsBySettlement,
  type LivePayCycleOwedEntry,
  type MaturitySettlementPaidTotals,
} from "@/lib/pay-cycle-service";
import {
  CUSTOM_CYCLE_MAX_DAYS,
  customCycleTooLong,
} from "@/lib/pay-cycle-dates";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { MATURITY_ACCRUAL_FANOUT_CONCURRENCY } from "@/lib/pay-cycle-maturity";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";

/** In-tx signal that an OPEN cycle overlapping the requested window already
 *  exists (re-checked under the boundary lock). Thrown inside the create
 *  transaction so the whole thing rolls back, then mapped to a 409 outside. */
class OverlapError extends Error {
  constructor() {
    super("An overlapping open pay cycle exists");
    this.name = "OverlapError";
  }
}
// Status mapping shared with GET /api/brand/pay-cycles/[id]/roster — the
// cycle list and the payments-page creator roster must agree on "paid".
import { toPayoutStatus } from "@/lib/payout-status";

/**
 * Serialize a PayCycle (optionally with entries) — Decimal money columns
 * become plain numbers so the JSON response is client-safe (audit P1-8).
 *
 * `paymentStatusByCreator` maps `${payCycleId}:${creatorId}` → Payment.status
 * so each entry can carry its payout status, and so we can compute `totalOwed`
 * (the sum of entry.totalPay whose creator has NO settled payout yet).
 * `providerStatusByCreator` carries the same key → the row's
 * PaymentTransaction.providerStatus, so a transfer that was created but never
 * funded reads as PROCESSING (still owed) instead of PAID.
 */
function serializePayCycle<
  T extends {
    id: string;
    status: string;
    totalAmount: unknown;
    entries?: {
      // Nullable for a detached entry (creator deleted → creatorId SET NULL);
      // it still serializes (with creatorId: null) so the cycle stays complete.
      creatorId: string | null;
      basePay: unknown;
      bonusPay: unknown;
      cpmPay?: unknown;
      totalPay: unknown;
    }[];
    viewSnapshots?: {
      id: string;
      capturedAt: Date;
      totalViews: number;
      totalOwed: unknown;
    }[];
    maturitySettlement?: { id: string } | null;
  },
>(
  pc: T,
  paymentStatusByCreator: Map<string, string>,
  providerStatusByCreator: Map<string, string | null>,
  liveEntries?: LivePayCycleOwedEntry[],
  maturityAccrual?: MaturityAccrual,
  maturityPaidCentsBySettlement?: Map<string, MaturitySettlementPaidTotals>,
) {
  const entries = pc.entries
    ? pc.entries.map((e) => {
        const rawStatus = paymentStatusByCreator.get(`${pc.id}:${e.creatorId}`);
        const totalPay = toNum(e.totalPay as Parameters<typeof toNum>[0]);
        return {
          ...e,
          basePay: toNum(e.basePay as Parameters<typeof toNum>[0]),
          bonusPay: toNum(e.bonusPay as Parameters<typeof toNum>[0]),
          // CPM earnings line (0 for pre-CPM entries; `?? 0` keeps old
          // fixtures/rows without the column serializing cleanly).
          cpmPay: toNum((e.cpmPay ?? 0) as Parameters<typeof toNum>[0]),
          totalPay,
          payoutStatus: toPayoutStatus(
            rawStatus,
            providerStatusByCreator.get(`${pc.id}:${e.creatorId}`),
          ),
        };
      })
    : undefined;

  // "Total owed" for this cycle = sum of each creator's totalPay where their
  // payout has NOT settled (no funded SENT/CONFIRMED Payment). A transfer that
  // was created but never funded is PROCESSING, so it stays owed. OPEN cycles use
  // the live owed helper, so the payments page never presents a stale "$0 paid"
  // frame before close.
  const owedRows =
    liveEntries?.map((e) => ({
      creatorId: e.creatorId,
      totalPay: e.totalPay,
      payoutStatus: toPayoutStatus(
        paymentStatusByCreator.get(`${pc.id}:${e.creatorId}`),
        providerStatusByCreator.get(`${pc.id}:${e.creatorId}`),
      ),
    })) ??
    entries ??
    [];
  const totalOwed = owedRows.reduce(
    (sum, e) => (e.payoutStatus === "PAID" ? sum : sum + e.totalPay),
    0,
  );
  const displayTotal =
    liveEntries !== undefined
      ? liveEntries.reduce((sum, e) => sum + e.totalPay, 0)
      : toNum(pc.totalAmount as Parameters<typeof toNum>[0]);

  // Surface only the latest snapshot (Decimal → number) as a flat field the
  // card can read directly; drop the raw relation array from the payload.
  const latest = pc.viewSnapshots?.[0];
  const latestViewSnapshot = latest
    ? {
        id: latest.id,
        capturedAt: latest.capturedAt,
        totalViews: latest.totalViews,
        totalOwed: toNum(latest.totalOwed as Parameters<typeof toNum>[0]),
      }
    : null;
  const { viewSnapshots: _drop, ...rest } = pc;
  void _drop;

  return {
    ...rest,
    totalAmount: displayTotal,
    totalOwed,
    latestViewSnapshot,
    ...(entries ? { entries } : {}),
    // Rolling settlement — the settlement row plus the CUMULATIVE cents it has
    // moved across every wave (round 5, FIX 2). `totalDeltaCents` on the row is
    // only the LAST wave's incremental remainder — 0 on a settlement that
    // terminalised with nothing left — so a "settled: $X" summary that read it
    // announced $0.00 for windows that paid real money. `totalDeltaCents` stays
    // correct for the READY ("confirm this much") and HELD ("this much could not
    // be funded") prompts, which are about the OUTSTANDING wave, not the total.
    //
    // Round 6 — the cumulative figure is now SPLIT by disbursement state instead
    // of being one "not FAILED" number. Every maturity payment row is born
    // PENDING (dispatch is a separate brand action), so the old single figure
    // labelled "settled" counted money that had not been paid to anyone, and its
    // being 0 could equally mean "nothing was owed" or "every payout failed".
    // The UI needs all three to say something true.
    ...(pc.maturitySettlement
      ? {
          maturitySettlement: {
            ...pc.maturitySettlement,
            ...(maturityPaidCentsBySettlement?.get(pc.maturitySettlement.id) ?? {
              paidOutCents: 0,
              reconcilingCents: 0,
              awaitingPayoutCents: 0,
              failedCents: 0,
            }),
          },
        }
      : {}),
    // Rolling settlement — live top-up accrued on this ALREADY-CLOSED cycle
    // since close, computed on read (same math a wave would pay right now).
    // Present only while the window is still open with a positive delta.
    ...(maturityAccrual ? { maturityAccrual } : {}),
  };
}

/**
 * Rolling settlement — live extra earnings accrued on a closed cycle's posts
 * since close, attributed to the ORIGIN cycle's window so the UI can label it
 * ("extra from Jun 1 – Jun 14") and render it visually distinct from normal
 * current-cycle earnings.
 */
interface MaturityAccrual {
  totalDeltaCents: number;
  entries: { creatorId: string; name: string | null; deltaCents: number }[];
  originCycle: { periodStart: Date; periodEnd: Date };
}

// Reject strings that don't parse to a real date — an Invalid Date sneaking
// past zod used to surface as a Prisma 500 instead of a clean 400.
const dateString = z
  .string()
  .transform((s) => new Date(s))
  .refine((d) => !Number.isNaN(d.getTime()), { message: "Invalid date" });

const createSchema = z.object({
  campaignId: z.string().min(1),
  // CUSTOM = a one-off cycle with an explicit brand-picked window. It never
  // auto-rolls over (Campaign.payCycleFrequency stays preset-only); when it
  // closes, the brand creates the next cycle by hand.
  frequency: z.enum(["WEEKLY", "BIWEEKLY", "MONTHLY", "CUSTOM"]),
  periodStart: dateString,
  periodEnd: dateString,
});

export async function GET(req: NextRequest) {
  // READ: a TRUE owner or manager of the brand may list pay cycles (C1 —
  // requireBrandManager re-reads the acting user's BrandTeamMember.role, so a
  // staff-only EDITOR/HEAD_EDITOR/VA seat never sees the payout roster). All
  // queries scope on the resolved brandId — NOT the caller's userId (a team
  // member's own id matches zero PayCycle rows).
  const brand = await requireBrandManager();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const campaignId = req.nextUrl.searchParams.get("campaignId");

  // Pay cycles are AUTOMATIC by default (owner directive): lazily default
  // the brand's program campaign to MONTHLY anchored on the 1st and mint
  // the cycle covering "now" before listing, so the payments page (and the
  // per-creator video gallery the roster scopes to a cycle) always has one.
  // Only on UNFILTERED GETs (the payments page's primary load): the mint
  // targets the PROGRAM campaign, so running it under a ?campaignId filter
  // for a different campaign could write defaults yet still return an empty
  // filtered list (Bugbot, PR #342 round 2).
  // COMMUNITY orgs are metrics-only: the same guard the POST applies must
  // gate the mint here, or a community's GET would write cadence defaults
  // and create cycles. They still get the (empty) list.
  // Fail-soft: a minting hiccup must not blank the whole payments page.
  if (!campaignId) {
    // Keyed on the resolved BRAND org id (merge fix: #344 made this route
    // team-aware after #342 added the mint, so a team member's GET must
    // mint for the BRAND, never their own user id).
    const communityBlocked = await blockIfCommunityOrg(brandId);
    if (!communityBlocked) {
      try {
        await ensureBrandPayCycles(brandId);
      } catch (err) {
        console.error(
          `[pay-cycles] ensureBrandPayCycles failed for brand ${brandId}:`,
          err,
        );
      }
    }
  }

  const payCycles = await prisma.payCycle.findMany({
    where: {
      brandId,
      ...(campaignId ? { campaignId } : {}),
    },
    include: {
      campaign: {
        select: {
          name: true,
          color: true,
          ...payCycleEarningsCampaignSelect,
        },
      },
      entries: {
        include: { creator: { select: { name: true, image: true } } },
      },
      // Most-recent "Snapshot views now" freeze — the card shows "Views last
      // counted <ts>" without a second round-trip. Full history lives at
      // GET /api/brand/pay-cycles/[id]/snapshot.
      viewSnapshots: {
        orderBy: { capturedAt: "desc" },
        take: 1,
        select: {
          id: true,
          capturedAt: true,
          totalViews: true,
          totalOwed: true,
        },
      },
      // Pay stack 3 — only ever present on a CLOSED cycle whose campaign was
      // on MATURITY_WINDOW mode at close time (closePayCycle). Surfaced so
      // the payments page can show a "Confirm maturity top-up" prompt once
      // it's READY (or a retry prompt if HELD).
      maturitySettlement: true,
    },
    orderBy: { periodEnd: "desc" },
  });

  // Pull the Payment rows for these cycles in ONE query so each entry can carry
  // its payout status (and so the per-cycle "total owed" excludes already-paid
  // creators). closePayCycle creates a Payment keyed on (payCycleId, creatorId);
  // we join on that pair. Only cycles with an id are queryable.
  const cycleIds = payCycles.map((c) => c.id);
  const payments = cycleIds.length === 0
    ? []
    : await prisma.payment.findMany({
        where: { brandId, payCycleId: { in: cycleIds } },
        select: {
          payCycleId: true,
          creatorId: true,
          status: true,
          wiseEligibleAtClose: true,
          provider: true,
          // The provider transaction's funding marker. A Wise row left SENT with
          // its funding NEVER confirmed (emergency stop between create and fund,
          // or an AMBIGUOUS fund outcome) must not read as "Paid" and must stay in
          // totalOwed — see lib/payout-status.ts.
          transaction: { select: { providerStatus: true } },
        },
      });

  // Map `${payCycleId}:${creatorId}` → status. A (payCycleId, creatorId) pair
  // is unique among non-null-payCycle rows (partial unique index), so the last
  // write here is deterministic.
  // Projection only: the retry POST still rechecks owner, tenant, route and rows.
  const dispatches = cycleIds.length === 0 ? [] : await prisma.payoutDispatch.findMany({
    where: { payCycleId: { in: cycleIds } },
    select: { payCycleId: true, state: true },
  });
  const pendingDispatchCycles = new Set(dispatches.filter((d) => d.state !== "DONE").map((d) => d.payCycleId));
  const retryableWiseCycles = new Set(payments.filter((p) =>
    p.provider === WISE_PAYMENT_PROVIDER && p.wiseEligibleAtClose === true && (p.status === "PENDING" || p.status === "APPROVED")
  ).map((p) => p.payCycleId));
  const ownerCanRetry = cycleIds.length > 0 && brand.teamRole === "OWNER"
    && !(await guardAdminImpersonation()) && !(await blockIfCommunityOrg(brandId));
  const paymentStatusByCreator = new Map<string, string>();
  // Same key → the row's PaymentTransaction.providerStatus (null when the row has
  // no provider transaction yet, which never demotes a status).
  const providerStatusByCreator = new Map<string, string | null>();
  for (const p of payments) {
    if (p.payCycleId) {
      paymentStatusByCreator.set(`${p.payCycleId}:${p.creatorId}`, p.status);
      providerStatusByCreator.set(
        `${p.payCycleId}:${p.creatorId}`,
        p.transaction?.providerStatus ?? null,
      );
    }
  }

  const liveEntriesByCycle = new Map<string, LivePayCycleOwedEntry[]>();
  await Promise.all(
    payCycles
      .filter((c) => c.status === "OPEN")
      .map(async (cycle) => {
        const liveEntries = await calculateLivePayCycleOwedEntries({
          brandId,
          periodStart: cycle.periodStart,
          periodEnd: cycle.periodEnd,
          campaign: cycle.campaign,
          campaignId: cycle.campaignId,
          payCycleId: cycle.id,
        });
        liveEntriesByCycle.set(cycle.id, Array.from(liveEntries.values()));
      }),
  );

  // Rolling settlement — for every CLOSED cycle whose maturity window is still
  // OPEN (settlement PENDING or PARTIAL), compute the live top-up accrued since
  // close so the card can SHOW the extra earnings owner ruling 1 requires,
  // attributed to this origin cycle's window. Terminal/READY/HELD settlements
  // carry their own persisted snapshot and are skipped here.
  const maturityAccrualByCycle = new Map<string, MaturityAccrual>();
  const cyclesNeedingAccrual = payCycles.filter(
    (c) =>
      c.maturitySettlement != null &&
      (c.maturitySettlement.status === "PENDING" ||
        c.maturitySettlement.status === "PARTIAL"),
  );

  // Bounded-concurrency worker pool (see MATURITY_ACCRUAL_FANOUT_CONCURRENCY
  // above) instead of an unbounded Promise.all over every open settlement —
  // same shared-cursor pattern as mirrorThumbnails/resolveUserVideoLinks.
  // Each worker pulls the next unclaimed index until the queue is drained,
  // capping in-flight computeMaturitySettlementDelta calls without a library.
  let nextAccrualIndex = 0;
  async function maturityAccrualWorker(): Promise<void> {
    for (;;) {
      const i = nextAccrualIndex++;
      if (i >= cyclesNeedingAccrual.length) return;
      const cycle = cyclesNeedingAccrual[i];
      try {
        const delta = await computeMaturitySettlementDelta(cycle.id);
        if (delta.totalDeltaCents <= 0) continue;
        const nameByCreator = new Map<string, string | null>();
        for (const e of cycle.entries) {
          if (e.creatorId) nameByCreator.set(e.creatorId, e.creator?.name ?? null);
        }
        maturityAccrualByCycle.set(cycle.id, {
          totalDeltaCents: delta.totalDeltaCents,
          entries: delta.entries.map((d) => ({
            creatorId: d.creatorId,
            name: nameByCreator.get(d.creatorId) ?? null,
            deltaCents: d.deltaCents,
          })),
          originCycle: {
            periodStart: cycle.periodStart,
            periodEnd: cycle.periodEnd,
          },
        });
      } catch (err) {
        // Fail-soft: a compute hiccup on one cycle must not blank the list.
        console.error(
          `[pay-cycles] maturity accrual compute failed for cycle ${cycle.id}:`,
          err,
        );
      }
    }
  }

  const maturityAccrualConcurrency = Math.min(
    MATURITY_ACCRUAL_FANOUT_CONCURRENCY,
    cyclesNeedingAccrual.length,
  );
  await Promise.all(
    Array.from({ length: maturityAccrualConcurrency }, () =>
      maturityAccrualWorker(),
    ),
  );

  // Rolling settlement — ONE batched query for the cumulative cents every
  // returned settlement has actually paid across all its waves (round 5, FIX 2),
  // mirroring the single batched `payment.findMany` above rather than fanning
  // out per cycle. Skipped entirely when no cycle carries a settlement, which is
  // the common case (CYCLE_ONLY campaigns never open one).
  const settlementIds = payCycles
    .map((c) => c.maturitySettlement?.id)
    .filter((id): id is string => typeof id === "string");
  const maturityPaidCentsBySettlement =
    await sumMaturityPaidCentsBySettlement(settlementIds);

  return NextResponse.json(
    payCycles.map((c) => ({
      dispatchPending: pendingDispatchCycles.has(c.id),
      canRetryWiseBatch: ownerCanRetry && c.status === "CLOSED"
        && (c.payoutRoute === "WISE_BATCH" || c.payoutRoute === "MIXED")
        && retryableWiseCycles.has(c.id),
      ...serializePayCycle(
        c,
        paymentStatusByCreator,
        providerStatusByCreator,
        liveEntriesByCycle.get(c.id),
        maturityAccrualByCycle.get(c.id),
        maturityPaidCentsBySettlement,
      ),
    })),
  );
}

export async function POST(req: NextRequest) {
  // MUTATE: a TRUE owner or manager may create a pay cycle (C1 — see the GET
  // above).
  const brand = await requireBrandManager();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // COMMUNITY orgs are metrics-only — no pay-cycle creation. Checked against
  // the resolved brand ORG id (a team member's own user row has no orgType).
  const communityBlocked = await blockIfCommunityOrg(brandId);
  if (communityBlocked) return communityBlocked;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { campaignId, frequency, periodStart, periodEnd } = parsed.data;

  if (periodEnd <= periodStart) {
    return NextResponse.json({ error: "Period end must be after period start" }, { status: 400 });
  }

  // Length cap applies to CUSTOM only — preset creation behavior is unchanged
  // (a preset cycle could always be created with any explicit window).
  if (frequency === "CUSTOM" && customCycleTooLong(periodStart, periodEnd)) {
    return NextResponse.json(
      {
        error: `Custom cycles can span at most ${CUSTOM_CYCLE_MAX_DAYS} days`,
      },
      { status: 400 },
    );
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true },
  });

  if (!campaign || campaign.brandId !== brandId) {
    return NextResponse.json({ error: "UGC Deal not found or access denied" }, { status: 404 });
  }

  // Existing invariant, applied to every frequency including CUSTOM: a new
  // cycle must not overlap an OPEN cycle of the same campaign. Overlap with
  // CLOSED/PAID cycles is (and stays) allowed.
  //
  // Fast-path pre-check (UNLOCKED, not authoritative): reject the common case
  // cheaply before opening a transaction. A concurrent capture-extend or
  // auto-create could move/mint an OPEN cycle into our window between here and
  // the write, so the real guard is the in-tx re-check under the boundary lock.
  const overlapping = await prisma.payCycle.findFirst({
    where: {
      campaignId,
      status: "OPEN",
      periodStart: { lte: periodEnd },
      periodEnd: { gte: periodStart },
    },
  });

  if (overlapping) {
    return NextResponse.json({ error: "An overlapping open pay cycle exists" }, { status: 409 });
  }

  // Authoritative create: take the SAME campaign boundary lock every other
  // boundary writer uses (capture-extend, auto-create, the payout settle
  // claim), RE-RUN the overlap check under it, and create in ONE atomic step.
  // Without this, two manual creates — or a manual create racing a
  // capture-extend that just moved a boundary into this window — both pass the
  // unlocked pre-check and mint overlapping OPEN cycles for the same campaign,
  // so a post in the overlap is counted (and paid) by both.
  try {
    const payCycle = await prisma.$transaction(async (tx) => {
      await acquirePayCycleBoundaryLock(tx, campaignId);

      const conflict = await tx.payCycle.findFirst({
        where: {
          campaignId,
          status: "OPEN",
          periodStart: { lte: periodEnd },
          periodEnd: { gte: periodStart },
        },
        select: { id: true },
      });
      if (conflict) throw new OverlapError();

      return createPayCycle(
        { campaignId, brandId, frequency, periodStart, periodEnd },
        tx,
      );
    });

    // A freshly created cycle has no entries and no payments yet — pass empty
    // status maps so totalOwed serializes to 0.
    return NextResponse.json(
      serializePayCycle(payCycle, new Map(), new Map()),
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof OverlapError) {
      return NextResponse.json(
        { error: "An overlapping open pay cycle exists" },
        { status: 409 },
      );
    }
    throw err;
  }
}
