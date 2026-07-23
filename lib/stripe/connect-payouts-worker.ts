import type Stripe from "stripe";
import { Prisma, type PayCycleFundingStatus } from "@prisma/client";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  createTransfer,
  cycleTransferGroup,
  fundingIdempotencyKey,
  transferIdempotencyKey,
} from "@/lib/stripe/connect";
import {
  deriveConnectedPayoutStatus,
  syncConnectedPayoutAccountFromStripe,
  type StripeAccountForPayout,
} from "@/lib/stripe/connect-account";
import { classifyStripeTransferCreateError } from "@/lib/stripe/transfer-error";
import { wiseEligibleSetDigest } from "@/lib/payout/wise-eligibility";
import { CONNECT_PAYMENT_PROVIDER } from "@/lib/stripe/connect-constants";
import { acquirePayCycleFundingLock } from "@/lib/pay-cycle-boundary-lock";

export const MIN_PAYOUT_AMOUNT_CENTS = 2_000;

// Re-export the sentinel `Payment.provider` from the leaf constants module so
// existing importers of `@/lib/stripe/connect-payouts-worker` keep working while
// light app code can import it from `@/lib/stripe/connect-constants` directly
// (no Stripe SDK / queue in that graph).
export { CONNECT_PAYMENT_PROVIDER };
// Shared failure reason for a transfer flipped INELIGIBLE because the creator's
// Connect account is not READY — matched by the account.updated re-arm (F5b).
const TRANSFER_NOT_READY_REASON =
  "Creator does not have a READY Stripe Connect payout account";
// F3: failure reason stamped on an UNSENT transfer HALTED because its funding ACH
// charge was refunded. Terminal FAILED — never re-armed (rearm filters funding
// FUNDS_AVAILABLE, and this reason is not TRANSFER_NOT_READY_REASON) so a creator
// becoming READY after a brand refund can never be paid from clawed-back funds.
const FUNDING_REFUNDED_TRANSFER_REASON =
  "Funding ACH charge refunded — transfer halted before send (platform funds clawed back)";
// N-2 [run-8 #4]: failure reason stamped on a transfer HELD (terminalized FAILED, never
// sent) at the execution boundary because its cycle's durable route/status is not
// CONNECT+CLOSED (a stale / mis-created / reopened / mis-routed cycle). Terminal FAILED —
// never re-armed (rearm filters TRANSFER_NOT_READY_REASON only), so a mis-routed row can
// never be paid over Stripe.
const TRANSFER_ROUTE_MISMATCH_REASON =
  "Transfer halted before send — cycle route/status is not CONNECT+CLOSED at the execution boundary (invariant violation; reconcile by hand)";
// O-7e: a transfer HELD at the pre-send funding re-read because its funding is DISPUTED
// (chargeback pending) — distinct from the REFUNDED reason so a disputed funding is never
// mislabeled "refunded" (the debit was disputed, not clawed back). Terminal FAILED; unlike a
// final refund a WON dispute could legitimately resume it, but that resume is a manual decision.
const FUNDING_DISPUTED_TRANSFER_REASON =
  "Funding ACH charge disputed (chargeback pending) — transfer halted before send; resumes only if the dispute is won (reconcile by hand)";
// O-4: a transfer PARTIALLY reversed at Stripe (reversed=false, amount_reversed<amount). We
// terminalize it OUT of clean settlement so a later payout.paid can never confirm the sentinel
// as "fully paid", and surface the ACTUAL reversed amount so the un-reversed remainder can be
// reconciled by hand (no schema column exists to track a precise partial remainder).
const TRANSFER_PARTIALLY_REVERSED_REASON =
  "Stripe transfer PARTIALLY reversed — held out of settlement; the un-reversed remainder may still be owed (reconcile by hand)";
// P-7: the reason stamped for a FULL reversal (reversed=true, or an ambiguous reversed
// snapshot). Hoisted to a named constant so the monotonic guard in handlePayoutTransferEvent
// (a delayed PARTIAL reversal must NEVER overwrite this stronger FULL reason) and the write
// that sets it can never drift apart.
const TRANSFER_FULLY_REVERSED_REASON = "Stripe transfer reversed";
// F5: how long a PAYMENT_PROCESSING funding may sit with a NULL PaymentIntent id
// (on the ON path, after a backfill attempt still can't rediscover the PI) before
// we ALERT/HOLD instead of silently continuing. Longer than Stripe search lag.
const AGED_ORPHAN_FUNDING_GRACE_MS = 15 * 60 * 1000;
// F6: how long a TRANSFERRED transfer may sit IN_TRANSIT before payout tracking
// polls Stripe for its connected-account payout status (missed payout webhook).
const STALE_IN_TRANSIT_GRACE_MS = 60 * 60 * 1000;
// I-6: payout-tracking scan window. Payouts that settle a stale transfer are created
// at/after that transfer, so the scan starts a buffer BEFORE the oldest stale transfer
// (clock skew) and is floored so we never page through more than the max lookback of a
// connected account's payout history. MAX_PAYOUTS_PER_ACCOUNT bounds pagination so a
// pathological account can't spin the tick forever (and, if hit, we do NOT claim a
// complete scan — no false "unmatched" alert).
const PAYOUT_SCAN_BUFFER_MS = 2 * 24 * 60 * 60 * 1000; // 2 days before oldest stale
const PAYOUT_SCAN_MAX_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000; // never scan >90 days back
const MAX_PAYOUTS_PER_ACCOUNT = 1_000;
const STRIPE_ACH_FEE_BPS = 80; // 0.8%
const STRIPE_ACH_FEE_CAP_CENTS = 500;

type PrismaTx = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export interface PrepareConnectPayoutsResult {
  payCycleFundingId: string;
  created: boolean;
  pendingTransferCount: number;
  ineligibleTransferCount: number;
  totalFundingAmountCents: number;
}

export interface StripeConnectJobResult {
  scanned: number;
  updated: number;
  skipped: number;
}

/**
 * Money-movement kill-switch, read FRESH (bypasses the 30 s cache). The worker
 * runs in its own process with its own cache, so a FRESH read is what makes an
 * admin OFF-toggle halt the funding / transfer / tracking ticks within ONE tick
 * instead of up to 30 s later.
 */
async function enabled(): Promise<boolean> {
  return getStripeConnectEnabled({ fresh: true });
}

function decimalToCents(value: Prisma.Decimal | number | string): number {
  return new Prisma.Decimal(value).mul(100).toDecimalPlaces(0).toNumber();
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

export function stripeAchFeeCents(totalAmountCents: number): number {
  if (totalAmountCents <= 0) return 0;
  return Math.min(
    Math.ceil((totalAmountCents * STRIPE_ACH_FEE_BPS) / 10_000),
    STRIPE_ACH_FEE_CAP_CENTS,
  );
}

/**
 * I-7: gross the ACH fee up to a FIXED POINT. Stripe assesses the 0.8% ACH fee against the
 * FINAL amount debited (base + fee), NOT the pre-fee base — so computing the fee once on the
 * base under-collects by up to a few cents before the $5 cap. Reapply
 * `stripeAchFeeCents(base + fee)` until the fee stops changing: at the fixed point the fee
 * we collect EQUALS the fee Stripe charges on the resulting debit. The sequence is monotone
 * non-decreasing (adding fee only grows the base) and bounded by the $5 cap, so it converges
 * in a handful of integer-cent steps; the iteration cap is a belt against a pathological loop.
 */
export function achFeeGrossedUpCents(baseCents: number): number {
  if (baseCents <= 0) return 0;
  let fee = stripeAchFeeCents(baseCents);
  for (let i = 0; i < 16; i += 1) {
    const next = stripeAchFeeCents(baseCents + fee);
    if (next === fee) return fee;
    fee = next;
  }
  return fee;
}

// Brand-borne Stripe Connect per-creator fees (Interpretation A, owner-confirmed
// 2026-07). Verified fee facts — do NOT re-derive:
//   payout fee      = 0.25% of the creator's amount + $0.25 per payout (one payout
//                     per eligible creator);
//   cross-border    = 0.25% of the creator's amount when the connected-account
//                     country is not "US";
//   FX estimate     = ~1% of the creator's amount when country is not "US" (an
//                     ESTIMATE — Stripe applies the real FX rate at payout time; we
//                     persist a best-effort line and do NOT reconcile it to actuals).
const STRIPE_PAYOUT_FEE_BPS = 25; // 0.25%
const STRIPE_PAYOUT_FEE_FIXED_CENTS = 25; // $0.25 per payout
const STRIPE_CROSS_BORDER_FEE_BPS = 25; // 0.25% (non-US connected account)
const STRIPE_FX_ESTIMATE_BPS = 100; // ~1% ESTIMATE (non-US; real rate applied at payout)

// Deterministic HALF-UP rounding to whole cents. Chosen (over bankers'/round-half-even)
// so the persisted fee lines are reproducible across re-closes and match a hand check:
// `Math.floor(n + 0.5)` rounds a `.5` boundary UP for the non-negative fee amounts here.
function roundHalfUpCents(n: number): number {
  return Math.floor(n + 0.5);
}

/** Stripe payout fee for ONE creator's payout: 0.25% (half-up) + $0.25 fixed. */
export function payoutFeeCents(amountCents: number): number {
  if (amountCents <= 0) return 0;
  return (
    roundHalfUpCents((amountCents * STRIPE_PAYOUT_FEE_BPS) / 10_000) +
    STRIPE_PAYOUT_FEE_FIXED_CENTS
  );
}

/** Cross-border fee: 0.25% (half-up) only when the connected account is non-US. */
export function crossBorderFeeCents(
  amountCents: number,
  country: string,
): number {
  if (amountCents <= 0 || country === "US") return 0;
  return roundHalfUpCents((amountCents * STRIPE_CROSS_BORDER_FEE_BPS) / 10_000);
}

/** FX ESTIMATE: ~1% (half-up) only when the connected account is non-US. */
export function fxEstimateCents(amountCents: number, country: string): number {
  if (amountCents <= 0 || country === "US") return 0;
  return roundHalfUpCents((amountCents * STRIPE_FX_ESTIMATE_BPS) / 10_000);
}

function allocateNetTransferAmounts(
  grossAmountsCents: Array<{ creatorId: string; grossAmountCents: number }>,
): Map<string, { grossAmountCents: number; feeAmountCents: number; netAmountCents: number }> {
  const totalGross = grossAmountsCents.reduce(
    (sum, row) => sum + row.grossAmountCents,
    0,
  );
  const totalFee = stripeAchFeeCents(totalGross);
  let remainingFee = totalFee;
  const result = new Map<
    string,
    { grossAmountCents: number; feeAmountCents: number; netAmountCents: number }
  >();

  grossAmountsCents.forEach((row, index) => {
    const fee =
      index === grossAmountsCents.length - 1
        ? remainingFee
        : Math.floor((totalFee * row.grossAmountCents) / totalGross);
    remainingFee -= fee;
    result.set(row.creatorId, {
      grossAmountCents: row.grossAmountCents,
      feeAmountCents: fee,
      netAmountCents: Math.max(0, row.grossAmountCents - fee),
    });
  });

  return result;
}

function ineligibleReason(params: {
  grossAmountCents: number;
  hasReadyAccount: boolean;
}): string | null {
  if (params.grossAmountCents < MIN_PAYOUT_AMOUNT_CENTS) {
    return "Below $20 minimum payout threshold";
  }
  if (!params.hasReadyAccount) {
    return TRANSFER_NOT_READY_REASON;
  }
  return null;
}

export async function prepareStripeConnectPayoutsForCycle(
  payCycleId: string,
  opts?: { skipEnabledCheck?: boolean },
): Promise<PrepareConnectPayoutsResult | null> {
  // The cycle-close path (lib/pay-cycle-service.closePayCycle) captures the
  // toggle ONCE and pre-stamps the Payment rows inside the close tx on that
  // decision. It then calls this with `skipEnabledCheck` so a millisecond-window
  // OFF-toggle between the pre-stamp and here can't early-return and strand the
  // pre-stamped rows (they'd be sentinel-locked with no PayoutTransfer + no
  // unlock). Every other caller re-gates FRESH.
  if (!opts?.skipEnabledCheck && !(await enabled())) return null;

  try {
    const result = await prisma.$transaction(async (tx) => {
      return prepareStripeConnectPayoutsForCycleTx(tx, payCycleId);
    });
    if (result?.totalFundingAmountCents && result.totalFundingAmountCents > 0) {
      await enqueueStripeConnectFundingJob(payCycleId);
    }
    return result;
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    const existing = await prisma.payCycleFunding.findUnique({
      where: { payCycleId },
      select: {
        id: true,
        totalAmountCents: true,
        transfers: { select: { transferStatus: true } },
      },
    });
    if (!existing) throw err;
    return {
      payCycleFundingId: existing.id,
      created: false,
      pendingTransferCount: existing.transfers.filter(
        (t) => t.transferStatus === "PENDING",
      ).length,
      ineligibleTransferCount: existing.transfers.filter(
        (t) => t.transferStatus === "INELIGIBLE",
      ).length,
      totalFundingAmountCents: existing.totalAmountCents,
    };
  }
}

interface FundingPlanEntry {
  creatorId: string;
  grossAmountCents: number;
  /**
   * What we actually pay this creator for a PENDING transfer, or null when
   * ineligible. NEW era = the FULL gross (creators are made whole; the brand
   * covers fees). OLD era = the net after the ACH fee (allocateNetTransferAmounts).
   */
  transferAmountCents: number | null;
  ineligibleReason: string | null;
}

/**
 * The persisted brand-borne fee breakdown for a NEW-era funding row. Every field is
 * integer cents; their sum plus `creatorAmountCents` equals the brand's ACH debit
 * (`totalFundingAmountCents`). OLD-era plans carry `breakdown = null`.
 */
export interface FundingBreakdown {
  creatorAmountCents: number;
  achFeeCents: number;
  payoutFeesCents: number;
  crossBorderFeesCents: number;
  fxEstimateCents: number;
}

interface FundingPlan {
  brandId: string;
  entries: FundingPlanEntry[];
  totalFundingAmountCents: number;
  fundableCount: number;
  /** NEW-era fee breakdown, or null for an OLD-era (net-transfer) plan. */
  breakdown: FundingBreakdown | null;
}

/**
 * Pure-ish compute of the desired funding plan for a cycle from its CURRENT
 * PayCycleEntry set + creators' READY accounts. Used both to CREATE a fresh
 * funding and, on re-close, to recompute the target totals so a PENDING
 * funding can be updated in place (M3) instead of paying the first close's
 * stale numbers.
 *
 * ERA-AWARE. `applyFees` selects the money model:
 *   - true  (NEW era): creators are paid their FULL gross; the brand's debit
 *     (totalFundingAmountCents) covers every per-creator Connect fee, and the
 *     plan carries a non-null `breakdown` of those fee lines.
 *   - false (OLD era): BYTE-IDENTICAL to the pre-fee behaviour — creators are
 *     paid net of the allocated ACH fee, the debit is Σ gross, `breakdown` is
 *     null. A re-close uses the existing row's achFeeCents = NULL as the era
 *     discriminator so an old funding is never silently re-priced.
 */
export async function computeFundingPlan(
  tx: PrismaTx,
  payCycleId: string,
  applyFees: boolean,
  // Fix-round I (I-1): the PURE funding preview passes the would-be entries computed
  // IN MEMORY (computePreviewPayCycleEntries) so the CONNECT preview never has to
  // MATERIALISE PayCycleEntry rows first. When omitted (the close/reconcile paths) the
  // persisted entries are read exactly as before. Everything else here is a READ, so with
  // an override the whole plan computation is side-effect-free.
  entriesOverride?: ReadonlyArray<{
    creatorId: string | null;
    totalPay: Prisma.Decimal;
  }>,
): Promise<FundingPlan> {
  const payCycle = await tx.payCycle.findUnique({
    where: { id: payCycleId },
    select: {
      id: true,
      brandId: true,
      entries: {
        select: { creatorId: true, totalPay: true },
      },
    },
  });
  if (!payCycle) throw new Error("Pay cycle not found");

  const sourceEntries = entriesOverride ?? payCycle.entries;
  const positiveEntries = sourceEntries
    // A detached entry (creator deleted → creatorId SET NULL) has no account to
    // fund — drop it before building the funding plan.
    .filter(
      (entry): entry is typeof entry & { creatorId: string } =>
        entry.creatorId !== null,
    )
    .map((entry) => ({
      creatorId: entry.creatorId,
      grossAmountCents: decimalToCents(entry.totalPay),
    }))
    .filter((entry) => entry.grossAmountCents > 0);

  const creatorIds = positiveEntries.map((entry) => entry.creatorId);
  const readyAccounts =
    creatorIds.length === 0
      ? []
      : await tx.connectedPayoutAccount.findMany({
          where: {
            userId: { in: creatorIds },
            status: "READY",
            payoutsEnabled: true,
            transfersActive: true,
          },
          // country drives the cross-border + FX fee lines (non-US only).
          select: { userId: true, country: true },
        });
  const readyCreatorIds = new Set(readyAccounts.map((row) => row.userId));
  // Connected-account country per fundable creator. Default "US" when a fundable
  // creator somehow lacks a country (schema default is "US"): a missing country
  // must never fabricate a cross-border/FX fee.
  const countryByCreator = new Map<string, string>(
    readyAccounts.map((row) => [row.userId, row.country ?? "US"]),
  );

  // Codex F2 (belt-and-braces vs. the manual-PATCH race): never build a PAYABLE
  // Connect transfer for a creator whose Payment for THIS cycle was already
  // advanced to SENT/CONFIRMED on the legacy lane (a manual/PayPal/Wise payout
  // that landed before, or in the window around, this close). Treat them as
  // INELIGIBLE so prep creates no PENDING transfer — the transfer job can never
  // pay a creator the brand already paid by hand. Independent of the atomic PATCH
  // guard: this defends even a row that was legitimately SENT via legacy earlier.
  const alreadyPaid =
    creatorIds.length === 0
      ? []
      : await tx.payment.findMany({
          where: {
            payCycleId,
            creatorId: { in: creatorIds },
            status: { in: ["SENT", "CONFIRMED"] },
          },
          select: { creatorId: true },
        });
  const alreadyPaidCreatorIds = new Set(
    alreadyPaid
      .map((p) => p.creatorId)
      .filter((id): id is string => id !== null),
  );

  const fundableGrossRows = positiveEntries
    .filter(
      (entry) =>
        entry.grossAmountCents >= MIN_PAYOUT_AMOUNT_CENTS &&
        readyCreatorIds.has(entry.creatorId) &&
        !alreadyPaidCreatorIds.has(entry.creatorId),
    )
    // #9: deterministic order so the fee-rounding remainder (allocated to the
    // last row) lands on a stable creator across re-closes / DB-ordering changes.
    .sort((a, b) => a.creatorId.localeCompare(b.creatorId));

  // The Σ-gross of every fundable creator — the creator-amount base for BOTH the
  // ACH fee (matching the existing base) and, in the OLD era, the net allocation.
  const creatorAmountCents = fundableGrossRows.reduce(
    (sum, row) => sum + row.grossAmountCents,
    0,
  );

  let breakdown: FundingBreakdown | null;
  let totalFundingAmountCents: number;
  // creatorId -> the amount we actually pay an ELIGIBLE creator (era-appropriate).
  let transferByCreator: Map<string, number>;

  if (applyFees) {
    // NEW era: creators receive FULL gross; the brand's debit covers every fee.
    const payoutFeesCents = fundableGrossRows.reduce(
      (sum, row) => sum + payoutFeeCents(row.grossAmountCents),
      0,
    );
    const crossBorderFeesCents = fundableGrossRows.reduce(
      (sum, row) =>
        sum +
        crossBorderFeeCents(
          row.grossAmountCents,
          countryByCreator.get(row.creatorId) ?? "US",
        ),
      0,
    );
    const fxEstimateTotalCents = fundableGrossRows.reduce(
      (sum, row) =>
        sum +
        fxEstimateCents(
          row.grossAmountCents,
          countryByCreator.get(row.creatorId) ?? "US",
        ),
      0,
    );
    // Codex G12: the us_bank_account ACH debit is the FULL brand debit — creator
    // gross + payout + cross-border + FX — not creator gross alone.
    // I-7: gross the ACH fee up to a FIXED POINT against that full base. Stripe assesses the
    // 0.8% against the FINAL debit (base + fee); computing it once on the base under-collected
    // by up to ~4¢ before the $5 cap. achFeeGrossedUpCents iterates `stripeAchFeeCents(base +
    // fee)` until stable, so the collected fee equals the fee on the resulting debit (integer
    // cents, $5 cap honoured — once the debit reaches the cap the fee is flat).
    const achBaseCents =
      creatorAmountCents +
      payoutFeesCents +
      crossBorderFeesCents +
      fxEstimateTotalCents;
    const achFeeCents = achFeeGrossedUpCents(achBaseCents);
    totalFundingAmountCents = achBaseCents + achFeeCents;
    breakdown = {
      creatorAmountCents,
      achFeeCents,
      payoutFeesCents,
      crossBorderFeesCents,
      fxEstimateCents: fxEstimateTotalCents,
    };
    // FULL gross to every eligible creator.
    transferByCreator = new Map<string, number>(
      fundableGrossRows.map((row) => [row.creatorId, row.grossAmountCents]),
    );
  } else {
    // OLD era: BYTE-IDENTICAL to the pre-fee behaviour — net transfers, Σ-gross
    // debit, no fee lines.
    const netByCreator = allocateNetTransferAmounts(fundableGrossRows);
    totalFundingAmountCents = creatorAmountCents;
    breakdown = null;
    transferByCreator = new Map<string, number>(
      [...netByCreator].map(([creatorId, alloc]) => [
        creatorId,
        alloc.netAmountCents,
      ]),
    );
  }

  const entries: FundingPlanEntry[] = positiveEntries.map((entry) => {
    const reason = alreadyPaidCreatorIds.has(entry.creatorId)
      ? "Already paid via the manual payout lane"
      : ineligibleReason({
          grossAmountCents: entry.grossAmountCents,
          hasReadyAccount: readyCreatorIds.has(entry.creatorId),
        });
    return {
      creatorId: entry.creatorId,
      grossAmountCents: entry.grossAmountCents,
      transferAmountCents: reason
        ? null
        : (transferByCreator.get(entry.creatorId) ?? 0),
      ineligibleReason: reason,
    };
  });

  return {
    brandId: payCycle.brandId,
    entries,
    totalFundingAmountCents,
    fundableCount: fundableGrossRows.length,
    breakdown,
  };
}

/**
 * Per-creator rails: the entries scope the Connect funding plan may consider.
 *
 * A cycle closed with per-payment rail stamps (any non-null Payment.railAtClose —
 * every close since the per-creator-rail feature) scopes the plan to its FROZEN
 * close-time Connect lane: the creators whose Payment rows were stamped
 * railAtClose=CONNECT inside the close tx. A Wise-lane, manual-rail, or
 * auto-payout-off creator can therefore never enter the Connect funding plan, and
 * a post-close BrandMembership override flip can never re-partition an
 * already-closed cycle (the stamp is IMMUTABLE — the same freeze pattern as
 * wiseEligibleAtClose on the Wise lane). A legacy cycle (no stamped rows) returns
 * undefined → computeFundingPlan reads all entries exactly as before, so old
 * dispatch retries/re-closes behave byte-identically.
 */
async function connectLaneEntriesScope(
  tx: PrismaTx,
  payCycleId: string,
): Promise<
  Array<{ creatorId: string | null; totalPay: Prisma.Decimal }> | undefined
> {
  const stamped = await tx.payment.findMany({
    where: { payCycleId, railAtClose: { not: null } },
    select: { creatorId: true, railAtClose: true },
  });
  if (stamped.length === 0) return undefined;
  const laneIds = new Set(
    stamped
      .filter((r) => r.railAtClose === "CONNECT" && r.creatorId !== null)
      .map((r) => r.creatorId as string),
  );
  const entries = await tx.payCycleEntry.findMany({
    where: { payCycleId },
    select: { creatorId: true, totalPay: true },
  });
  return entries.filter(
    (e) => e.creatorId !== null && laneIds.has(e.creatorId),
  );
}

/**
 * TOCTOU lock (Codex) + close-window UNLOCK (#3).
 *
 * LOCK: stamp the sentinel provider on the legacy Payment rows of creators who
 * ARE paid via Connect (eligible → a PENDING transfer), so the legacy PayPal/
 * Wise/PATCH atomic claim (which requires provider IN (null, PAYPAL/WISE)) loses
 * the race. Only rows currently provider=null + PENDING/APPROVED are locked, so
 * an in-flight PayPal/Wise payout (provider already set) is never clobbered.
 *
 * UNLOCK: `closePayCycle` PESSIMISTICALLY pre-stamps the sentinel on EVERY
 * Connect-cycle Payment row inside the close tx (to slam the double-pay window
 * shut from the very first instant), before we know who is Connect-eligible.
 * This step clears the sentinel back to null for every creator who is NOT
 * Connect-eligible this run (no READY account / below minimum → an INELIGIBLE
 * PayoutTransfer that is never sent), so they fall back to the legacy lane.
 *
 * SAFETY: this only runs on the create path and the PENDING-safe reconcile
 * branch — never once a transfer could have advanced (the past-PENDING reconcile
 * branch alerts + holds instead), so unlocking can never re-open the legacy lane
 * for a creator whose Connect transfer is already in flight.
 */
async function lockEligiblePaymentRows(
  tx: PrismaTx,
  payCycleId: string,
  eligibleCreatorIds: string[],
): Promise<void> {
  if (eligibleCreatorIds.length > 0) {
    await tx.payment.updateMany({
      where: {
        payCycleId,
        creatorId: { in: eligibleCreatorIds },
        status: { in: ["PENDING", "APPROVED"] },
        provider: null,
      },
      data: { provider: CONNECT_PAYMENT_PROVIDER },
    });
  }

  // Clear the pre-stamped sentinel for every NOT-eligible creator so the legacy
  // lane can pay them. When there are zero eligible creators, unlock all
  // sentinel-stamped rows for the cycle.
  await tx.payment.updateMany({
    where: {
      payCycleId,
      status: { in: ["PENDING", "APPROVED"] },
      provider: CONNECT_PAYMENT_PROVIDER,
      ...(eligibleCreatorIds.length > 0
        ? { creatorId: { notIn: eligibleCreatorIds } }
        : {}),
    },
    data: { provider: null },
  });
}

async function prepareStripeConnectPayoutsForCycleTx(
  tx: PrismaTx,
  payCycleId: string,
): Promise<PrepareConnectPayoutsResult> {
  const existing = await tx.payCycleFunding.findUnique({
    where: { payCycleId },
    select: {
      id: true,
      status: true,
      stripePaymentIntentId: true,
      totalAmountCents: true,
      // Era discriminator for re-close: NULL => OLD-era funding (net transfers).
      achFeeCents: true,
      transfers: { select: { transferStatus: true } },
    },
  });
  if (existing) {
    return reconcileExistingFundingOnReclose(tx, payCycleId, existing);
  }

  // Fresh create → NEW era: creators are paid FULL gross, the brand covers fees.
  // Per-creator rails: scope the plan to the FROZEN close-time Connect lane
  // (railAtClose=CONNECT rows) — undefined for legacy cycles (all entries).
  const plan = await computeFundingPlan(
    tx,
    payCycleId,
    true,
    await connectLaneEntriesScope(tx, payCycleId),
  );
  const { totalFundingAmountCents } = plan;

  const funding = await tx.payCycleFunding.create({
    data: {
      payCycleId,
      brandId: plan.brandId,
      totalAmountCents: totalFundingAmountCents,
      // Persist the brand-borne fee breakdown (NEW era => breakdown is non-null).
      ...(plan.breakdown ?? {}),
      idempotencyKey: fundingIdempotencyKey(payCycleId),
      status: totalFundingAmountCents > 0 ? "PENDING" : "FUNDS_AVAILABLE",
      ...(totalFundingAmountCents === 0 ? { availableAt: new Date() } : {}),
    },
    select: { id: true },
  });

  if (plan.entries.length > 0) {
    await tx.payoutTransfer.createMany({
      data: plan.entries.map((entry) => ({
        payCycleFundingId: funding.id,
        payCycleId,
        userId: entry.creatorId,
        amountCents: entry.ineligibleReason
          ? entry.grossAmountCents
          : (entry.transferAmountCents ?? 0),
        idempotencyKey: transferIdempotencyKey(payCycleId, entry.creatorId),
        transferStatus: entry.ineligibleReason ? "INELIGIBLE" : "PENDING",
        payoutStatus: "UNKNOWN",
        failureReason: entry.ineligibleReason,
      })),
      skipDuplicates: true,
    });
  }

  // TOCTOU lock for the creators paid via Connect (eligible → PENDING transfer).
  await lockEligiblePaymentRows(
    tx,
    payCycleId,
    plan.entries.filter((e) => !e.ineligibleReason).map((e) => e.creatorId),
  );

  return {
    payCycleFundingId: funding.id,
    created: true,
    pendingTransferCount: plan.fundableCount,
    ineligibleTransferCount: plan.entries.length - plan.fundableCount,
    totalFundingAmountCents,
  };
}

/**
 * M3 (stale re-close totals): a re-close finds an existing PayCycleFunding.
 * The old code returned it untouched, so override/entry edits since the first
 * close left the Connect debit + transfers reflecting the OLD totals while
 * payCycle.totalAmount + Payment rows reflected the NEW ones.
 *
 *  - Funding still PENDING (no debit fired yet): safe to recompute and
 *    SURGICALLY reconcile (#118) — recompute totalAmountCents and drive every
 *    transfer row to the new plan: re-point amounts, CREATE rows for creators
 *    added since the first close, flip newly-INELIGIBLE rows, and cancel
 *    (INELIGIBLE, 0¢) rows for creators dropped from the cycle. Only
 *    not-yet-advanced (PENDING/INELIGIBLE) rows are mutated. This replaces the
 *    earlier alert-only handling of a changed creator set.
 *  - Funding past PENDING (debit already created): we must NOT silently pay a
 *    stale amount, but we also can't safely rewrite an in-flight debit. Record
 *    a divergence alert so an operator can reconcile by hand. INELIGIBLE/other
 *    non-PENDING transfers are left alone in both branches.
 */
async function reconcileExistingFundingOnReclose(
  tx: PrismaTx,
  payCycleId: string,
  existing: {
    id: string;
    status: string;
    stripePaymentIntentId: string | null;
    totalAmountCents: number;
    /** Era discriminator: NULL => OLD-era funding (net transfers, no fee lines). */
    achFeeCents: number | null;
    transfers: { transferStatus: string }[];
  },
): Promise<PrepareConnectPayoutsResult> {
  // ERA is pinned to the EXISTING row, never re-decided: a funding created before
  // brand-borne fees (achFeeCents = NULL) stays OLD-era on every re-close so its
  // amounts are never silently re-priced (HARD RAIL: never retro-bill).
  const applyFees = existing.achFeeCents !== null;

  // Only an un-debited PENDING funding (no PaymentIntent yet) is safe to mutate
  // in place. A PENDING row that already carries a PI (e.g. an ambiguous fund-job
  // failure that reset status but left the PI) is treated as past-PENDING below.
  if (existing.status === "PENDING" && existing.stripePaymentIntentId === null) {
    // Per-creator rails: same frozen Connect-lane scope as the create path.
    const plan = await computeFundingPlan(
      tx,
      payCycleId,
      applyFees,
      await connectLaneEntriesScope(tx, payCycleId),
    );

    // Recompute the debit total AND re-assert the funding is STILL an un-debited
    // PENDING in one guarded write. The updateMany row-locks the funding row for
    // the rest of this transaction (serialising a concurrent fund job / re-close);
    // count===0 means it left PENDING or had a PaymentIntent attached between our
    // read and here — reconciling rows against this plan would then diverge from
    // the in-flight debit, so we alert and leave the rows alone (past-PENDING
    // semantics) rather than mutate against a stale total.
    const claimed = await tx.payCycleFunding.updateMany({
      where: {
        id: existing.id,
        status: "PENDING",
        stripePaymentIntentId: null,
      },
      // NEW era co-updates the five fee-breakdown columns so the persisted debit
      // stays self-consistent; OLD era (breakdown null) sets ONLY the total,
      // leaving the columns NULL exactly as before (era preserved).
      data: {
        totalAmountCents: plan.totalFundingAmountCents,
        ...(plan.breakdown ?? {}),
      },
    });
    if (claimed.count === 0) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Pay cycle ${payCycleId} re-close raced the funding lifecycle — the funding left PENDING (or a PaymentIntent attached) before its transfer rows could be reconciled. Reconcile by hand.`,
        context: { payCycleId, fundingId: existing.id },
      });
      return {
        payCycleFundingId: existing.id,
        created: false,
        pendingTransferCount: existing.transfers.filter(
          (t) => t.transferStatus === "PENDING",
        ).length,
        ineligibleTransferCount: existing.transfers.filter(
          (t) => t.transferStatus === "INELIGIBLE",
        ).length,
        totalFundingAmountCents: existing.totalAmountCents,
      };
    }

    // One PayoutTransfer row per (cycle, creator) — @@unique([payCycleId,userId]).
    // Drive every row to the desired plan state. Only not-yet-advanced rows
    // (PENDING/INELIGIBLE) are ever mutated; while funding is PENDING nothing has
    // advanced, but the status guard keeps this correct even if that changes.
    const existingRows = await tx.payoutTransfer.findMany({
      where: { payCycleId },
      select: { id: true, userId: true, transferStatus: true },
    });
    const existingByCreator = new Map(existingRows.map((r) => [r.userId, r]));
    const planCreatorIds = new Set(plan.entries.map((e) => e.creatorId));

    for (const entry of plan.entries) {
      const desired = entry.ineligibleReason
        ? {
            transferStatus: "INELIGIBLE" as const,
            amountCents: entry.grossAmountCents,
            failureReason: entry.ineligibleReason,
          }
        : {
            transferStatus: "PENDING" as const,
            amountCents: entry.transferAmountCents ?? 0,
            failureReason: null,
          };
      const row = existingByCreator.get(entry.creatorId);
      if (!row) {
        // Creator added (or newly-eligible) since the first close — create the
        // row with the same deterministic idempotency key the create path uses.
        await tx.payoutTransfer.create({
          data: {
            payCycleFundingId: existing.id,
            payCycleId,
            userId: entry.creatorId,
            amountCents: desired.amountCents,
            idempotencyKey: transferIdempotencyKey(payCycleId, entry.creatorId),
            transferStatus: desired.transferStatus,
            payoutStatus: "UNKNOWN",
            failureReason: desired.failureReason,
          },
        });
      } else if (
        row.transferStatus === "PENDING" ||
        row.transferStatus === "INELIGIBLE"
      ) {
        // Re-point an existing not-yet-advanced row: covers an amount change AND
        // an eligibility flip in either direction (PENDING<->INELIGIBLE).
        await tx.payoutTransfer.update({
          where: { id: row.id },
          data: {
            transferStatus: desired.transferStatus,
            amountCents: desired.amountCents,
            failureReason: desired.failureReason,
          },
        });
      }
    }

    // A creator dropped from the cycle entirely (no plan entry) but still has a
    // not-yet-advanced row — cancel it (INELIGIBLE, 0¢) so its now-stale amount
    // can never transfer. This is what closes the "all dropped → total 0 but a
    // stale PENDING row still fires" hazard.
    for (const row of existingRows) {
      if (planCreatorIds.has(row.userId)) continue;
      if (
        row.transferStatus === "PENDING" ||
        row.transferStatus === "INELIGIBLE"
      ) {
        await tx.payoutTransfer.update({
          where: { id: row.id },
          data: {
            transferStatus: "INELIGIBLE",
            amountCents: 0,
            failureReason: "Creator no longer in pay cycle",
          },
        });
      }
    }

    // TOCTOU lock for the creators paid via Connect on this re-close.
    await lockEligiblePaymentRows(
      tx,
      payCycleId,
      plan.entries.filter((e) => !e.ineligibleReason).map((e) => e.creatorId),
    );

    return {
      payCycleFundingId: existing.id,
      created: false,
      pendingTransferCount: plan.fundableCount,
      ineligibleTransferCount: plan.entries.length - plan.fundableCount,
      totalFundingAmountCents: plan.totalFundingAmountCents,
    };
  }

  // Past PENDING — the debit is already in flight, so we can't safely rewrite
  // it. #3: detect ANY divergence (total, eligible SET, or per-creator net
  // amount) against the latest entries and alert. A creator swap at an equal
  // gross total, or a per-creator amount change, would slip past a total-only
  // check and silently pay the wrong creator / amount.
  // Recompute in the SAME era as the in-flight funding (achFeeCents discriminator)
  // so the divergence comparison is like-for-like — a NEW-era row compares its
  // fee-inclusive per-creator gross, an OLD-era row its net.
  const plan = await computeFundingPlan(tx, payCycleId, applyFees).catch(
    () => null,
  );
  if (plan) {
    const payingRows = await tx.payoutTransfer.findMany({
      where: {
        payCycleId,
        transferStatus: { in: ["PENDING", "PROCESSING", "TRANSFERRED"] },
      },
      select: { userId: true, amountCents: true },
    });
    const existingByCreator = new Map(
      payingRows.map((r) => [r.userId, r.amountCents]),
    );
    const desiredByCreator = new Map(
      plan.entries
        .filter((e) => !e.ineligibleReason)
        .map((e) => [e.creatorId, e.transferAmountCents ?? 0]),
    );
    const totalChanged =
      plan.totalFundingAmountCents !== existing.totalAmountCents;
    const setChanged =
      existingByCreator.size !== desiredByCreator.size ||
      [...desiredByCreator.keys()].some((id) => !existingByCreator.has(id)) ||
      [...existingByCreator.keys()].some((id) => !desiredByCreator.has(id));
    const amountChanged = [...desiredByCreator].some(
      ([id, amt]) => existingByCreator.get(id) !== amt,
    );
    if (totalChanged || setChanged || amountChanged) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Pay cycle ${payCycleId} re-closed with a changed plan after its Connect funding advanced past PENDING (status=${existing.status}) — total ${existing.totalAmountCents}¢→${plan.totalFundingAmountCents}¢, setChanged=${setChanged}, amountChanged=${amountChanged}. The in-flight debit/transfers can't be rewritten; reconcile by hand.`,
        context: {
          payCycleId,
          fundingId: existing.id,
          fundingStatus: existing.status,
          debitedTotalCents: existing.totalAmountCents,
          recomputedTotalCents: plan.totalFundingAmountCents,
          setChanged,
          amountChanged,
        },
      });

      // #118: BLOCK transfer execution on the divergence (not just alert). The
      // brand's debit is already in flight, but the transfers haven't fired —
      // hold every not-yet-advanced row (PENDING → INELIGIBLE) so the stale plan
      // can never pay a now-wrong creator/amount. PROCESSING/TRANSFERRED rows are
      // already in flight and left alone; the operator reconciles by hand (the
      // alert above) and re-enables the correct rows.
      await tx.payoutTransfer.updateMany({
        where: { payCycleId, transferStatus: "PENDING" },
        data: {
          transferStatus: "INELIGIBLE",
          failureReason:
            "Held: pay cycle re-closed with a changed plan after funding — manual reconcile required (#118)",
        },
      });
    }
  } else {
    // Fail closed: if the plan couldn't be recomputed we can't rule out a
    // divergence on this in-flight funding — block + alert for manual review.
    // (Codex Q2) Same hold as the detected-divergence branch: better to strand
    // the funds than to pay an unverified plan.
    await tx.payoutTransfer.updateMany({
      where: { payCycleId, transferStatus: "PENDING" },
      data: {
        transferStatus: "INELIGIBLE",
        failureReason:
          "Held: pay cycle re-closed past funding; plan could not be verified — manual reconcile required (#118)",
      },
    });
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `Pay cycle ${payCycleId} re-closed past PENDING (status=${existing.status}) but the funding plan could not be recomputed to check for divergence — verify by hand.`,
      context: {
        payCycleId,
        fundingId: existing.id,
        fundingStatus: existing.status,
      },
    });
  }

  return {
    payCycleFundingId: existing.id,
    created: false,
    pendingTransferCount: existing.transfers.filter(
      (t) => t.transferStatus === "PENDING",
    ).length,
    ineligibleTransferCount: existing.transfers.filter(
      (t) => t.transferStatus === "INELIGIBLE",
    ).length,
    totalFundingAmountCents: existing.totalAmountCents,
  };
}

/**
 * READ-ONLY preview of a cycle's NEW-era brand-borne funding breakdown, for the
 * close-confirm modal. Runs the SAME `computeFundingPlan` the close path runs
 * (applyFees=true) inside a transaction but performs NO write — so the number the
 * brand sees is exactly the debit close will compute. Returns null when Connect is
 * disabled (fresh toggle read) or the cycle has no fundable creators (nothing to
 * debit). This never funds, locks, or mutates anything.
 */
export async function previewCycleFundingBreakdown(
  payCycleId: string,
  // Fix-round I (I-1): the PURE funding preview passes the would-be entries computed IN
  // MEMORY so this stays a true READ — no PayCycleEntry materialisation. When omitted (a
  // CLOSED cycle's frozen entries), the persisted set is read exactly as before.
  entriesOverride?: ReadonlyArray<{
    creatorId: string | null;
    totalPay: Prisma.Decimal;
  }>,
): Promise<{
  breakdown: FundingBreakdown;
  totalDebitCents: number;
  /** Per-creator rails: how many creators this Connect plan WILL fund. */
  fundableCount: number;
  /**
   * Phase D (G11): the canonical digest of the FUNDABLE plan — sorted
   * `creatorId:grossAmountCents` pairs, IDENTICAL to the digest closePayCycle
   * freezes in-tx (`connectPlanDigest`). The modal echoes it back as
   * `expectedConnectPlanDigest`; a money-moving CONNECT/MIXED close without the
   * echo is refused 409 PREVIEW_REQUIRED, so surfacing it here is what makes a
   * previewed Connect close actually passable.
   */
  planDigest: string;
} | null> {
  if (!(await enabled())) return null;
  // C2 (era-aware preview): a re-close finds an existing PayCycleFunding whose era is
  // PINNED by its achFeeCents-null discriminator. Deriving applyFees from it — instead of
  // hard-coding NEW (true) — stops the preview from showing phantom NEW-era fee lines the
  // actual re-close (which stays OLD-era) will never charge. A first-close (no existing
  // row) assumes NEW, exactly as before. Read-only, so no transaction is needed — the
  // whole preview is side-effect-free (I-1).
  const existing = await prisma.payCycleFunding.findUnique({
    where: { payCycleId },
    select: { achFeeCents: true },
  });
  const applyFees = existing ? existing.achFeeCents !== null : true;
  const plan = await computeFundingPlan(
    prisma,
    payCycleId,
    applyFees,
    entriesOverride,
  );
  if (plan.fundableCount === 0 || !plan.breakdown) return null;
  return {
    breakdown: plan.breakdown,
    totalDebitCents: plan.totalFundingAmountCents,
    fundableCount: plan.fundableCount,
    // Same pair shape + digest the close freezes (gross cents of fundable rows).
    planDigest: wiseEligibleSetDigest(
      plan.entries
        .filter((e) => e.ineligibleReason === null)
        .map((e) => ({ creatorId: e.creatorId, amountCents: e.grossAmountCents })),
    ),
  };
}

export async function enqueueStripeConnectFundingJob(
  payCycleId: string,
): Promise<void> {
  if (!(await enabled())) {
    // Codex D3: do NOT return silently. This is called AFTER closePayCycle committed
    // a PENDING funding + sentinel-locked Payments, so a silent skip strands the cycle
    // (creators locked to Connect, brand never debited) with no signal. We must NOT
    // initiate the debit while OFF, but we MUST record the held state. The hourly
    // reconcile-funding observer (C1) also detects this durably, but alert at the
    // source so an operator sees it immediately.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
      message: `Pay cycle ${payCycleId} closed with a Connect funding to debit, but Stripe Connect is DISABLED — the fund job was NOT enqueued (no debit while OFF). The cycle is HELD: re-enable Connect (the hourly reconciler auto-heals) or pay these creators via the legacy lane by hand.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, held: true, reason: "toggle_off_at_enqueue" },
    });
    return;
  }
  const { stripeConnectPayoutQueue } = await import("@/lib/queue");
  await stripeConnectPayoutQueue.add(
    "fund-pay-cycle",
    { kind: "fund", payCycleId },
    { jobId: `stripe-connect-fund-${payCycleId}` },
  );
}

/**
 * Codex F5(a) — release a Connect cycle back to the LEGACY lane after a PRE-DEBIT
 * funding failure. Call this at EVERY site that flips a PayCycleFunding to FAILED,
 * and ONLY when the flip actually took (count > 0). At a FAILED funding NO transfer
 * has ever been sent (transfers fire only once funding is FUNDS_AVAILABLE), so no
 * money moved via Connect and unlocking is double-pay-safe:
 *   - cancel every still-PENDING transfer → INELIGIBLE (none were sent), and
 *   - clear the Connect sentinel on the cycle's Payment rows (PENDING/APPROVED)
 *     back to provider=null so PayPal / Wise / the manual PATCH can pay them.
 * Idempotent (status-guarded updateMany) and alerted so ops see the fallback. This
 * turns the F1 "no usable source" strand and the requires_payment_method/canceled
 * debit failure into a recoverable, legacy-payable state instead of a terminal
 * FAILED-funding + PENDING-transfer + sentinel-locked strand.
 */
export async function releaseConnectCycleToLegacyOnFundingFailure(params: {
  payCycleId: string;
  fundingId: string;
  /** Statuses the funding may currently be in for the FAILED flip to apply. */
  fromStatuses: PayCycleFundingStatus[];
  reason: string;
  /** Extra fields to co-commit on the funding row (e.g. the PaymentIntent id). */
  fundingExtraData?: Prisma.PayCycleFundingUpdateManyMutationInput;
}): Promise<{
  released: boolean;
  transfersCancelled: number;
  paymentsUnlocked: number;
}> {
  const { payCycleId, fundingId, fromStatuses, reason, fundingExtraData } =
    params;

  // Codex B1: the funding→FAILED flip AND the transfer-cancel + Payment-unlock are
  // ONE atomic transaction. A crash mid-release must never leave a split-brain
  // cycle (funding FAILED but some Payments still sentinel-locked, or transfers
  // half-flipped). All-or-nothing: the whole cycle falls back to legacy or nothing
  // changes. The FAILED flip is the guard: only when it takes (count > 0, i.e. the
  // funding was still in a pre-FUNDS_AVAILABLE state) do we cancel + unlock, so a
  // late/duplicate call on an already-advanced cycle is a no-op.
  const result = await prisma.$transaction(async (tx) => {
    const failed = await tx.payCycleFunding.updateMany({
      where: { id: fundingId, status: { in: fromStatuses } },
      data: { status: "FAILED", ...(fundingExtraData ?? {}) },
    });
    if (failed.count === 0) {
      return { released: false, transfersCancelled: 0, paymentsUnlocked: 0 };
    }
    const cancelled = await tx.payoutTransfer.updateMany({
      where: { payCycleId, transferStatus: "PENDING" },
      data: { transferStatus: "INELIGIBLE", failureReason: reason },
    });
    const unlocked = await tx.payment.updateMany({
      where: {
        payCycleId,
        provider: CONNECT_PAYMENT_PROVIDER,
        status: { in: ["PENDING", "APPROVED"] },
      },
      data: { provider: null },
    });
    return {
      released: true,
      transfersCancelled: cancelled.count,
      paymentsUnlocked: unlocked.count,
    };
  });

  // Alert AFTER the tx — recordAlert does its own writes and never throws, so it
  // must not run inside the money transaction.
  if (result.released) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_CONNECT_FUNDING_RELEASED,
      message: `Pay cycle ${payCycleId} Connect funding failed pre-debit (${reason}) — cancelled ${result.transfersCancelled} PENDING transfer(s) and unlocked ${result.paymentsUnlocked} Payment row(s) back to the legacy lane. No money moved via Connect; pay these creators by hand (PayPal/Wise).`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: {
        payCycleId,
        reason,
        transfersCancelled: result.transfersCancelled,
        paymentsUnlocked: result.paymentsUnlocked,
      },
    });
  }
  return result;
}

/**
 * Codex C2 — does this PaymentIntent actually belong to THIS funding row? Guards
 * every money-state transition driven by a retrieved PI: a stale/duplicate/wrong
 * PI (mis-attached by a webhook or the orphan backfill) must never flip a funding
 * to FAILED-and-release (double-charging the brand) or advance it to FUNDS_AVAILABLE.
 */
function fundingPaymentIntentMatches(
  paymentIntent: Stripe.PaymentIntent,
  row: { payCycleId: string; brandId: string; totalAmountCents: number },
): boolean {
  const meta = paymentIntent.metadata ?? {};
  return (
    meta.kind === "pay_cycle_funding" &&
    meta.payCycleId === row.payCycleId &&
    meta.brandId === row.brandId &&
    paymentIntent.currency === "usd" &&
    paymentIntent.amount === row.totalAmountCents
  );
}

export async function runStripeConnectFundJob(params: {
  payCycleId?: string;
  payCycleFundingId?: string;
} = {}): Promise<StripeConnectJobResult> {
  if (!(await enabled())) return { scanned: 0, updated: 0, skipped: 0 };

  const funding = await prisma.payCycleFunding.findFirst({
    where: {
      ...(params.payCycleFundingId ? { id: params.payCycleFundingId } : {}),
      ...(params.payCycleId ? { payCycleId: params.payCycleId } : {}),
      status: "PENDING",
    },
    select: {
      id: true,
      payCycleId: true,
      brandId: true,
      totalAmountCents: true,
      idempotencyKey: true,
      // M-4 [run-7 #5]: the cycle's DURABLE route + status, asserted below.
      payCycle: { select: { status: true, payoutRoute: true } },
    },
  });
  if (!funding) return { scanned: 0, updated: 0, skipped: 1 };

  // M-4 [run-7 #5]: SYMMETRIC to the Wise K-2 execution-boundary guard (lib/payout/
  // wise-batch.ts). FAIL CLOSED on the durable route at this irreversible ACH-DEBIT boundary: a
  // PayCycleFunding row is created ONLY for a CONNECT-routed cycle (maybePrepareStripeConnect
  // Payouts, invoked only in closePayCycle's route==='CONNECT' branch), so a funding whose cycle
  // is not CONNECT+CLOSED is an invariant violation (a future refactor mis-route / mislabeled
  // cycle) — never ACH-debit the brand for it. Belt-and-suspenders: for a correct CONNECT+CLOSED
  // cycle (the only reachable case today) this changes nothing. NULL route (a pre-payoutRoute
  // legacy cycle) fails closed exactly as the Wise guard treats NULL; none exist for Connect
  // (pre-launch). Strictly-stronger — it can only WITHHOLD a debit, never enable one. Alert +
  // skip; move no money.
  // Per-creator rails: a MIXED cycle's Connect LANE is a legitimate funding — its
  // plan/rows were scoped to railAtClose=CONNECT creators in the close tx, so the
  // debit covers only that lane. Every other value still fails closed.
  if (
    (funding.payCycle?.payoutRoute !== "CONNECT" &&
      funding.payCycle?.payoutRoute !== "MIXED") ||
    funding.payCycle?.status !== "CLOSED"
  ) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `Stripe Connect fund job REFUSED to debit pay cycle ${funding.payCycleId} at the execution boundary: its durable payoutRoute is ${funding.payCycle?.payoutRoute ?? "NULL"} (status ${funding.payCycle?.status ?? "unknown"}), not CONNECT+CLOSED. A PayCycleFunding row exists only for a CONNECT cycle, so this is an invariant violation (a stale/mis-routed cycle) — no ACH debit was fired. Reconcile by hand.`,
      entityType: "payCycle",
      entityId: funding.payCycleId,
      context: {
        payCycleId: funding.payCycleId,
        fundingId: funding.id,
        payoutRoute: funding.payCycle?.payoutRoute ?? null,
        status: funding.payCycle?.status ?? null,
      },
    });
    return { scanned: 1, updated: 0, skipped: 1 };
  }

  if (funding.totalAmountCents <= 0) {
    // Release a genuinely-zero funding without a debit — but RE-ASSERT the total
    // is still <= 0 at write time. If a concurrent re-close made it positive
    // (with PENDING transfer rows), this matches 0 rows and we fall through to
    // the normal claim + debit path (the post-claim re-read picks up the new
    // total) rather than releasing an UNFUNDED positive cycle straight to
    // FUNDS_AVAILABLE — which the transfer job would then pay out with no money
    // collected from the brand. (Codex #2)
    const releasedZero = await prisma.payCycleFunding.updateMany({
      where: {
        id: funding.id,
        status: "PENDING",
        totalAmountCents: { lte: 0 },
      },
      data: { status: "FUNDS_AVAILABLE", availableAt: new Date() },
    });
    if (releasedZero.count === 1) {
      return { scanned: 1, updated: 1, skipped: 0 };
    }
    // Not zero anymore — fall through to the claim + debit path below.
  }

  const source = await prisma.brandFundingSource.findUnique({
    where: { brandId: funding.brandId },
    select: {
      status: true,
      stripeCustomerId: true,
      stripePaymentMethodId: true,
      stripeMandateId: true,
    },
  });
  if (
    !source ||
    source.status !== "ACTIVE" ||
    !source.stripePaymentMethodId
  ) {
    // F5(a) + Codex B1: pre-debit failure — no debit ever fired. Atomically flip
    // funding→FAILED AND cancel the PENDING transfers + unlock the sentinel-locked
    // Payment rows back to the legacy lane, all in ONE transaction (the release
    // helper's own $transaction). The FAILED flip is the guard, so a duplicate call
    // is a no-op.
    await releaseConnectCycleToLegacyOnFundingFailure({
      payCycleId: funding.payCycleId,
      fundingId: funding.id,
      fromStatuses: ["PENDING"],
      reason: "Brand has no usable ACTIVE funding source to debit",
    });
    return { scanned: 1, updated: 0, skipped: 1 };
  }

  const claim = await prisma.payCycleFunding.updateMany({
    where: { id: funding.id, status: "PENDING" },
    data: { status: "PAYMENT_PROCESSING" },
  });
  if (claim.count !== 1) return { scanned: 1, updated: 0, skipped: 1 };

  // Q1: re-read the total AFTER claiming. A re-close can update totalAmountCents
  // while the row is still PENDING, and the claim above only matched on status,
  // so the pre-claim `funding.totalAmountCents` may be stale. Once
  // PAYMENT_PROCESSING the reconcile path no longer mutates the total, so this
  // re-read is the authoritative debit amount.
  const claimedFunding = await prisma.payCycleFunding.findUnique({
    where: { id: funding.id },
    select: { totalAmountCents: true },
  });
  const debitAmountCents =
    claimedFunding?.totalAmountCents ?? funding.totalAmountCents;
  if (debitAmountCents <= 0) {
    // A re-close zeroed the cycle after we passed the initial >0 check —
    // release without a debit instead of creating a $0 PaymentIntent.
    const released = await prisma.payCycleFunding.updateMany({
      where: { id: funding.id, status: "PAYMENT_PROCESSING" },
      data: { status: "FUNDS_AVAILABLE", availableAt: new Date() },
    });
    return { scanned: 1, updated: released.count, skipped: 0 };
  }

  // F8-connect: re-read the kill switch FRESH immediately before the irreversible ACH
  // debit. An operator flipping Connect OFF mid-incident (after this row was claimed
  // PAYMENT_PROCESSING) must not fire the debit. No PaymentIntent exists yet, so it is
  // safe to revert the claim to PENDING (guarded on a still-null PI id) for a clean
  // retry once re-enabled — this is NOT the post-create indeterminate case (D1) where a
  // reset could double-charge.
  if (!(await enabled())) {
    await prisma.payCycleFunding.updateMany({
      where: {
        id: funding.id,
        status: "PAYMENT_PROCESSING",
        stripePaymentIntentId: null,
      },
      data: { status: "PENDING" },
    });
    return { scanned: 1, updated: 0, skipped: 1 };
  }

  try {
    const paymentIntent = await getStripe().paymentIntents.create(
      {
        amount: debitAmountCents,
        currency: "usd",
        customer: source.stripeCustomerId,
        payment_method: source.stripePaymentMethodId,
        payment_method_types: ["us_bank_account"],
        confirm: true,
        off_session: true,
        ...(source.stripeMandateId ? { mandate: source.stripeMandateId } : {}),
        transfer_group: cycleTransferGroup(funding.payCycleId),
        metadata: {
          kind: "pay_cycle_funding",
          payCycleId: funding.payCycleId,
          brandId: funding.brandId,
        },
      } satisfies Stripe.PaymentIntentCreateParams,
      { idempotencyKey: funding.idempotencyKey },
    );

    const nextStatus =
      paymentIntent.status === "succeeded"
        ? "PAYMENT_SUCCEEDED"
        : paymentIntent.status === "requires_payment_method" ||
            paymentIntent.status === "canceled"
          ? "FAILED"
          : "PAYMENT_PROCESSING";
    if (nextStatus === "FAILED") {
      // F5(a) + Codex B1: the ACH debit came back requires_payment_method/canceled —
      // no money collected. Atomically flip funding→FAILED (co-committing the PI id)
      // AND cancel PENDING transfers + unlock sentinel Payments to the legacy lane.
      await releaseConnectCycleToLegacyOnFundingFailure({
        payCycleId: funding.payCycleId,
        fundingId: funding.id,
        fromStatuses: ["PAYMENT_PROCESSING"],
        reason: `Funding PaymentIntent ${paymentIntent.id} is ${paymentIntent.status}`,
        fundingExtraData: { stripePaymentIntentId: paymentIntent.id },
      });
    } else {
      await prisma.payCycleFunding.updateMany({
        where: { id: funding.id, status: "PAYMENT_PROCESSING" },
        data: { stripePaymentIntentId: paymentIntent.id, status: nextStatus },
      });
    }
    return { scanned: 1, updated: 1, skipped: 0 };
  } catch (err) {
    // #4: do NOT reset to PENDING. A create that threw AFTER Stripe accepted it
    // (e.g. a dropped response) leaves a real PaymentIntent we never recorded;
    // resetting to PENDING would let a re-close change the amount and a retry
    // re-attach the original-amount PI (mismatch), or lose the PI entirely.
    // Leave it PAYMENT_PROCESSING so backfillOrphanedFundingPaymentIntents finds
    // + attaches the real PI by metadata, and alert so an operator can resolve a
    // genuine no-PI failure.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `Funding PaymentIntent create for pay cycle ${funding.payCycleId} threw after claiming PAYMENT_PROCESSING — left as-is for orphan backfill to reconcile (NOT reset to PENDING). ${err instanceof Error ? err.message : String(err)}`,
      context: { payCycleId: funding.payCycleId, fundingId: funding.id },
    });
    throw err;
  }
}

function paymentIntentIdFromCharge(charge: Stripe.Charge): string | null {
  const pi = charge.payment_intent;
  if (!pi) return null;
  return typeof pi === "string" ? pi : pi.id;
}

async function paymentIntentWhere(paymentIntent: Stripe.PaymentIntent) {
  const payCycleId = paymentIntent.metadata?.payCycleId;
  return {
    OR: [
      { stripePaymentIntentId: paymentIntent.id },
      ...(payCycleId ? [{ payCycleId }] : []),
    ],
  };
}

/**
 * Load candidate fundings for a funding-PI webhook and keep ONLY those the PI truly
 * owns. Codex D2(a)+(b): our funding PI is created on the PLATFORM (no stripeAccount),
 * so any event carrying `event.account` is a connected-account PI and can NEVER be our
 * ACH funding — reject outright. And matching on bare `metadata.payCycleId`
 * (paymentIntentWhere) is not enough: an unrelated PI with a colliding payCycleId could
 * drive the real funding's money state. Require the FULL ownership predicate
 * (fundingPaymentIntentMatches: kind, brandId, payCycleId, usd, exact amount).
 */
async function ownedFundingCandidatesForPi(
  paymentIntent: Stripe.PaymentIntent,
  eventAccount: string | null | undefined,
): Promise<
  Array<{
    id: string;
    payCycleId: string;
    brandId: string;
    totalAmountCents: number;
  }>
> {
  if (eventAccount) return [];
  const candidates = await prisma.payCycleFunding.findMany({
    where: {
      ...(await paymentIntentWhere(paymentIntent)),
      status: { in: ["PENDING", "PAYMENT_PROCESSING"] },
    },
    select: { id: true, payCycleId: true, brandId: true, totalAmountCents: true },
  });
  return candidates.filter((row) =>
    fundingPaymentIntentMatches(paymentIntent, row),
  );
}

export async function handleFundingPaymentIntentSucceeded(
  paymentIntent: Stripe.PaymentIntent,
  eventAccount?: string | null,
): Promise<{ count: number }> {
  // F4: NOT toggle-gated — passive bookkeeping (mark the funding PAYMENT_SUCCEEDED
  // for a debit already in flight). No money moves here: the transfer job that
  // actually pays creators stays toggle-gated, so a stale/OFF toggle can't leak a
  // payout, but the webhook 200-acks this event and must not silently drop it.
  // Codex D2(a)+(b): reject connected-account events + require full PI ownership.
  const owned = await ownedFundingCandidatesForPi(paymentIntent, eventAccount);
  let count = 0;
  for (const row of owned) {
    const advanced = await prisma.payCycleFunding.updateMany({
      where: { id: row.id, status: { in: ["PENDING", "PAYMENT_PROCESSING"] } },
      data: {
        stripePaymentIntentId: paymentIntent.id,
        status: "PAYMENT_SUCCEEDED",
      },
    });
    count += advanced.count;
  }
  return { count };
}

export async function handleFundingPaymentIntentFailed(
  paymentIntent: Stripe.PaymentIntent,
  eventAccount?: string | null,
): Promise<{ count: number }> {
  // F4: NOT toggle-gated — this is PASSIVE bookkeeping for a debit already in
  // flight. The kill switch gates INITIATION of debits/transfers (the fund and
  // transfer jobs), not lifecycle updates for money already moving. Gating here
  // would drop a payment_failed the webhook acks with 200 (Stripe never retries),
  // permanently mis-recording a failed ACH debit as still in progress.
  // H1: gate on the pre-debit states ONLY (mirror the succeeded handler). A
  // late/duplicate redelivery must NOT flip a funding that has already advanced
  // (FUNDS_AVAILABLE / DISPUTED / PAYMENT_SUCCEEDED) back to FAILED after money moved.
  // Codex D2(a)+(b): reject connected-account events + require full PI ownership.
  const owned = await ownedFundingCandidatesForPi(paymentIntent, eventAccount);
  // F5(a) + Codex B1: payment_failed is a definitive pre-debit failure with no
  // transfer sent. Per funding row, atomically flip→FAILED (co-committing the PI id)
  // AND cancel PENDING transfers + unlock sentinel Payments to the legacy lane, all
  // in one transaction. The FAILED flip is the guard, so a row a concurrent process
  // already advanced past PENDING/PAYMENT_PROCESSING is skipped (not counted).
  let releasedCount = 0;
  for (const row of owned) {
    // Codex D2(c): before the IRREVERSIBLE release (funding→FAILED + cancel + unlock),
    // retrieve the LIVE PI and confirm it is actually in a failure state AND still
    // ours. Never release on the webhook-delivered object alone (stale/misdelivered
    // events, or a later success after a transient failure, must not strand a cycle).
    const live = await getStripe()
      .paymentIntents.retrieve(paymentIntent.id)
      .catch(() => null);
    if (!live) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `payment_intent.payment_failed for pay cycle ${row.payCycleId}: could not retrieve the live PaymentIntent ${paymentIntent.id} to confirm failure before releasing — HELD (not released). Reconcile by hand.`,
        entityType: "payCycle",
        entityId: row.payCycleId,
        context: { payCycleId: row.payCycleId, fundingId: row.id, paymentIntentId: paymentIntent.id },
      });
      continue;
    }
    const liveFailed =
      live.status === "requires_payment_method" || live.status === "canceled";
    if (!liveFailed || !fundingPaymentIntentMatches(live, row)) {
      // The live PI is not (any longer) failed, or no longer matches ownership —
      // do not release; the reconciler/succeeded path will advance it correctly.
      continue;
    }
    const release = await releaseConnectCycleToLegacyOnFundingFailure({
      payCycleId: row.payCycleId,
      fundingId: row.id,
      fromStatuses: ["PENDING", "PAYMENT_PROCESSING"],
      reason: `Funding PaymentIntent ${paymentIntent.id} payment_failed (live status ${live.status})`,
      fundingExtraData: { stripePaymentIntentId: paymentIntent.id },
    });
    if (release.released) releasedCount += 1;
  }
  return { count: releasedCount };
}

// Codex G11(a): this marks the FUNDING row DISPUTED but does NOT claw back creator
// transfers already sent for the cycle. By design — once a creator has been paid we
// don't reverse their money on a brand's ACH dispute (that's a brand-side liability we
// eat, like any marketplace). The prior L1 TODO is now filled: when a dispute lands on
// a cycle that ALREADY has TRANSFERRED rows, we record a high-severity alert so finance
// can decide whether to recover via the brand rather than the creator. Auto-resume /
// liability policy remains a DEFERRED owner decision — this stays alert-only.
export async function handleFundingChargeDisputeCreated(
  dispute: Stripe.Dispute,
): Promise<{ count: number }> {
  // F4: NOT toggle-gated — passive bookkeeping (mark the funding DISPUTED). A
  // dispute lands on money already collected; dropping it while OFF would hide a
  // chargeback. Money movement (transfers) stays toggle-gated elsewhere.
  const chargeId =
    typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return { count: 0 };
  const charge =
    typeof dispute.charge === "string"
      ? await getStripe().charges.retrieve(chargeId)
      : dispute.charge;
  const paymentIntentId = paymentIntentIdFromCharge(charge as Stripe.Charge);
  if (!paymentIntentId) return { count: 0 };

  // Codex G11(a): before flipping DISPUTED, alert if creators for the disputed
  // cycle were ALREADY paid (TRANSFERRED). Their money is not reversed; finance must
  // decide whether to recover from the brand. Entity-scoped per cycle so it dedupes.
  // M-1 [run-7 #2]: match funding rows by the exact stripePaymentIntentId FIRST (the normal
  // case, any status). If NONE match, the funding may be an ORPHAN whose stripePaymentIntentId
  // is still NULL — a crash between the PI create and the id-write in runStripeConnectFundJob
  // leaves the row PAYMENT_PROCESSING with a null id while a real (now disputed) charge/PI exists
  // at Stripe. Without this, the dispute matches 0 rows and the webhook acks it as a generic
  // platform reversal (never redelivered), so the orphan funding is never marked DISPUTED and
  // could later advance to FUNDS_AVAILABLE and pay creators from charged-back funds. Catch the
  // orphan by the PI's metadata.payCycleId, but require the FULL ownership predicate
  // (fundingPaymentIntentMatches: kind, brandId, payCycleId, usd, exact amount) so a colliding/
  // unrelated payCycleId can never falsely match (mirrors ownedFundingCandidatesForPi / D2(b)).
  // The retrieve + orphan query run ONLY when the exact match found nothing, so the common path
  // (and every non-funding platform charge) is unchanged.
  let fundings: Array<{ id: string; payCycleId: string }> =
    await prisma.payCycleFunding.findMany({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { id: true, payCycleId: true },
    });
  if (fundings.length === 0) {
    // O-7a: do NOT swallow a transient paymentIntents.retrieve failure. Swallowing it (→ pi=null →
    // orphan detection skipped → generic platform-reversal ack, never redelivered) leaves an ORPHAN
    // funding (null stripePaymentIntentId) unmarked DISPUTED — it can later advance to
    // FUNDS_AVAILABLE and pay creators from charged-back funds. Let the retrieve throw so the webhook
    // 500s and Stripe redelivers (fail closed), mirroring the sibling charges.retrieve above which is
    // likewise not wrapped.
    const pi = await getStripe().paymentIntents.retrieve(paymentIntentId);
    const orphanCycleId = pi?.metadata?.payCycleId;
    if (pi && orphanCycleId) {
      const orphanCandidates = await prisma.payCycleFunding.findMany({
        where: { payCycleId: orphanCycleId, stripePaymentIntentId: null },
        select: {
          id: true,
          payCycleId: true,
          brandId: true,
          totalAmountCents: true,
        },
      });
      fundings = orphanCandidates
        .filter((row) => fundingPaymentIntentMatches(pi, row))
        .map((row) => ({ id: row.id, payCycleId: row.payCycleId }));
    }
  }
  for (const funding of fundings) {
    // Fix-round I (I-5) + K-4 (codex finding 5): MONOTONIC funding state — flip to DISPUTED
    // ONLY from a non-REFUNDED state (a refund that landed first must NOT be regressed
    // REFUNDED→DISPUTED). Read the ACTUAL predecessor + committed status in ONE tx and key
    // the wording off {previousStatus, committedStatus}, NOT the row count: a DUPLICATE
    // DISPUTED→DISPUTED redelivery matches count 1 under `{not: REFUNDED}` yet did NOT
    // transition, and an already-REFUNDED funding matches 0 (left REFUNDED).
    const { previousStatus, committedStatus } = await prisma.$transaction(
      async (tx) => {
        // L-4 (Lens-3 LOW#1): acquire the SAME per-funding advisory lock the refund
        // handler (haltFundingOnRefund) takes as ITS first statement, BEFORE this
        // before-read. Without it the dispute's before/after reads do not serialise
        // against a concurrent refund on the same funding, so `previousStatus` can be
        // stale → the K-4 alert can mislabel a legitimately-refunded funding as an
        // "UNEXPECTED state … INVESTIGATE". Money-state monotonicity is already
        // preserved by the CAS's `{ not: REFUNDED }` WHERE (a refund can never be
        // regressed to DISPUTED); this lock only makes the ALERT WORDING accurate. It
        // does NOT change any money-state transition.
        await acquirePayCycleFundingLock(tx, funding.id);
        const before = await tx.payCycleFunding.findUnique({
          where: { id: funding.id },
          select: { status: true },
        });
        await tx.payCycleFunding.updateMany({
          where: { id: funding.id, status: { not: "REFUNDED" } },
          data: { status: "DISPUTED" },
        });
        const after = await tx.payCycleFunding.findUnique({
          where: { id: funding.id },
          select: { status: true },
        });
        return {
          previousStatus: before?.status ?? null,
          committedStatus: after?.status ?? null,
        };
      },
    );
    // A REAL transition INTO disputed happened only if the committed state is DISPUTED and it
    // was NOT already DISPUTED — a duplicate DISPUTED→DISPUTED must NOT report transitioned.
    const transitioned =
      committedStatus === "DISPUTED" && previousStatus !== "DISPUTED";
    const alreadyRefunded = previousStatus === "REFUNDED";
    const duplicateDispute = previousStatus === "DISPUTED";

    const transferred = await prisma.payoutTransfer.aggregate({
      where: { payCycleId: funding.payCycleId, transferStatus: "TRANSFERRED" },
      _count: { _all: true },
      _sum: { amountCents: true },
    });
    const transferredCount = transferred._count._all;
    // F4: ALWAYS alert on a funding dispute (the pre-H code only alerted when
    // transfers had already fired, so a dispute landing BEFORE any transfer flipped the
    // funding DISPUTED and blocked every creator with ZERO signal). A zero-transfer
    // dispute is now visible; when money already left the platform the higher-severity
    // WITH_TRANSFERS alert ALSO fires. Entity-scoped per cycle → dedupes on redelivery.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_CONNECT_FUNDING_DISPUTED,
      message: transitioned
        ? `Chargeback on Connect funding for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) — the funding is marked DISPUTED and its creators are blocked until resolved. ${transferredCount} creator transfer(s) had already been sent.`
        : alreadyRefunded
          ? `Chargeback on Connect funding for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) arrived, but the funding was ALREADY REFUNDED (a refund clawed the debit back first) — left REFUNDED, NOT regressed to DISPUTED. ${transferredCount} creator transfer(s) had already been sent.`
          : duplicateDispute
            ? `Chargeback on Connect funding for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) is a DUPLICATE dispute delivery — the funding was ALREADY DISPUTED; no transition this pass. ${transferredCount} creator transfer(s) had already been sent.`
            : `Chargeback on Connect funding for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) did NOT transition the funding to DISPUTED — it is in the UNEXPECTED state "${previousStatus ?? "absent/deleted"}". INVESTIGATE. ${transferredCount} creator transfer(s) had already been sent.`,
      entityType: "payCycle",
      entityId: funding.payCycleId,
      context: {
        payCycleId: funding.payCycleId,
        fundingId: funding.id,
        paymentIntentId,
        transferredCount,
        transferredAmountCents: transferred._sum.amountCents ?? 0,
        previousStatus,
        committedStatus,
        transitionedToDisputed: transitioned,
      },
    });
    if (transferredCount > 0) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_CONNECT_FUNDING_DISPUTED_WITH_TRANSFERS,
        message: `Chargeback on Connect funding for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) — ${transferredCount} creator transfer(s) totalling ${transferred._sum.amountCents ?? 0}¢ were ALREADY sent. Creators are NOT clawed back (brand-side liability); decide whether to recover from the brand.`,
        entityType: "payCycle",
        entityId: funding.payCycleId,
        context: {
          payCycleId: funding.payCycleId,
          fundingId: funding.id,
          paymentIntentId,
          transferredCount,
          transferredAmountCents: transferred._sum.amountCents ?? 0,
        },
      });
    }
  }

  // Return the count of funding rows MATCHED by the PI (mirrors the dispute-closed handler)
  // so the webhook's generic-reversal suppression stays stable even when a matched funding
  // was already REFUNDED and the monotonic CAS left it unchanged.
  return { count: fundings.length };
}

/**
 * F4 — handle a dispute RESOLUTION (charge.dispute.closed) on a brand's Connect FUNDING
 * charge. Match the dispute's charge → PaymentIntent to our funding rows and ALERT on
 * the outcome (won/lost). Alert-only: auto-resuming blocked creators on a dispute-win is
 * a DEFERRED owner decision (ACH disputes are effectively final), so we make the outcome
 * observable without mutating money state. Returns the count of funding rows matched so
 * the webhook can suppress the generic platform reversal fallthrough (mirrors the
 * dispute-created handler).
 */
export async function handleFundingChargeDisputeClosed(
  dispute: Stripe.Dispute,
): Promise<{ count: number }> {
  const chargeId =
    typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return { count: 0 };
  const charge =
    typeof dispute.charge === "string"
      ? await getStripe().charges.retrieve(chargeId)
      : dispute.charge;
  const paymentIntentId = paymentIntentIdFromCharge(charge as Stripe.Charge);
  if (!paymentIntentId) return { count: 0 };

  const fundings = await prisma.payCycleFunding.findMany({
    where: { stripePaymentIntentId: paymentIntentId },
    select: { id: true, payCycleId: true },
  });
  for (const funding of fundings) {
    await recordAlert({
      severity: dispute.status === "won" ? "WARN" : "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_CONNECT_FUNDING_DISPUTE_CLOSED,
      message: `Dispute on Connect funding for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) closed as "${dispute.status}". The funding stays DISPUTED and creators stay blocked (auto-resume on a win is a deferred decision) — reconcile by hand if the cycle should now pay out.`,
      entityType: "payCycle",
      entityId: funding.payCycleId,
      context: {
        payCycleId: funding.payCycleId,
        fundingId: funding.id,
        paymentIntentId,
        disputeStatus: dispute.status,
      },
    });
  }
  return { count: fundings.length };
}

/**
 * F3 (CRITICAL) — a brand's Connect FUNDING ACH charge was refunded (e.g. a late
 * ACH return clawed the money back). ATOMICALLY, in one transaction:
 *   1. move the funding OUT of any collected/in-flight state to REFUNDED, and
 *   2. HALT every UNSENT transfer for that funding — PENDING and the re-armable
 *      INELIGIBLE rows — to terminal FAILED, so a creator who later becomes READY
 *      can NEVER be re-armed and paid out of platform funds Stripe already clawed
 *      back (`rearmIneligibleTransfersOnAccountReady` filters funding FUNDS_AVAILABLE,
 *      so the REFUNDED flip alone stops future re-arms; halting the rows makes the
 *      already-PENDING ones dead too).
 * Already-SENT transfers (TRANSFERRED/PROCESSING/REVERSED) are NOT touched — that
 * money already left the platform and clawback is a brand-side liability (mirrors
 * the owner's alert-only decision for post-send reversals). Idempotent: a redelivered
 * charge.refunded finds the funding already REFUNDED and no unsent rows, updating 0.
 */
async function haltFundingOnRefund(args: {
  fundingId: string;
  payCycleId: string;
  paymentIntentId: string;
  chargeId: string | null;
}): Promise<{ fundingFlipped: number; transfersHalted: number }> {
  const { fundingId, payCycleId, paymentIntentId, chargeId } = args;
  const result = await prisma.$transaction(async (tx) => {
    // Fix-round I (I-4): take the per-funding advisory lock FIRST, before reading or
    // writing anything. This serialises the refund halt against the transfer send on the
    // SAME funding: if a transfer is mid-send it holds this lock, so the halt waits until
    // the send commits (and then correctly leaves the now-TRANSFERRED row alone); if the
    // halt wins, it flips the funding REFUNDED before the transfer job re-reads it under the
    // lock, so the send skips. Released at COMMIT/ROLLBACK.
    await acquirePayCycleFundingLock(tx, fundingId);

    // K-4 (codex finding 5): read the ACTUAL predecessor state under the lock BEFORE the
    // CAS, and the ACTUAL committed state AFTER it, IN THIS TX. The alert is built from
    // {previousStatus, committedStatus} — NOT the row count. A zero-count CAS is NOT proof
    // of "already REFUNDED": it can equally be an unexpected/absent source state where the
    // refund did NOT persist, which must surface as an accurate divergence (not a false
    // idempotent-redelivery message that hides an unpersisted refund).
    const before = await tx.payCycleFunding.findUnique({
      where: { id: fundingId },
      select: { status: true },
    });

    // Fix-round I (I-5): MONOTONIC funding state. Allow DISPUTED→REFUNDED (a dispute that
    // landed first must NOT block the refund from recording the terminal clawback) by
    // including DISPUTED in the source states. An already-REFUNDED funding matches nothing.
    const flipped = await tx.payCycleFunding.updateMany({
      where: {
        id: fundingId,
        status: {
          in: [
            "PAYMENT_PROCESSING",
            "PAYMENT_SUCCEEDED",
            "FUNDS_AVAILABLE",
            "DISPUTED",
          ],
        },
      },
      data: { status: "REFUNDED" },
    });
    // Post-CAS read in the SAME tx (the matched row is row-locked by the updateMany until
    // commit; an unmatched row is in a terminal/monotonic state that stays put) — so this
    // reflects the TRUE committed status, whatever it is.
    const after = await tx.payCycleFunding.findUnique({
      where: { id: fundingId },
      select: { status: true },
    });
    const halted = await tx.payoutTransfer.updateMany({
      where: {
        payCycleFundingId: fundingId,
        transferStatus: { in: ["PENDING", "INELIGIBLE"] },
      },
      data: {
        transferStatus: "FAILED",
        failureReason: FUNDING_REFUNDED_TRANSFER_REASON,
      },
    });
    return {
      previousStatus: before?.status ?? null,
      committedStatus: after?.status ?? null,
      fundingFlipped: flipped.count,
      transfersHalted: halted.count,
    };
  });

  // K-4: derive the alert from the ACTUAL {previousStatus, committedStatus}, not the count.
  const movedToRefunded =
    result.committedStatus === "REFUNDED" && result.previousStatus !== "REFUNDED";
  const alreadyRefunded = result.previousStatus === "REFUNDED";
  // Committed state is NOT REFUNDED after a refund CAS → the refund did not persist (an
  // unexpected/absent source state the CAS could not move). This is the case the old
  // count-only wording mislabelled as "already REFUNDED".
  const didNotPersist = result.committedStatus !== "REFUNDED";

  // Alert regardless (entity-scoped per cycle → dedupes on webhook redelivery). We
  // do change status now (F3), unlike the prior alert-only G11(b) behaviour, because
  // leaving the funding FUNDS_AVAILABLE is exactly what let the transfer worker keep
  // paying creators from refunded money.
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
    code: ALERT_CODES.STRIPE_CONNECT_FUNDING_REFUNDED,
    message: movedToRefunded
      ? `Connect funding charge refunded for pay cycle ${payCycleId} (paymentIntent ${paymentIntentId}) — the brand's ACH debit was reversed. Funding moved to REFUNDED and ${result.transfersHalted} still-UNSENT creator transfer(s) halted. This halts UNSENT transfers only: a transfer already mid-send when the refund landed (the irreducible refund-vs-createTransfer window) MAY already have been initiated and is NOT guaranteed stopped. Already-sent transfers are NOT reversed. Verify this cycle's transfers against Stripe and reconcile any in-flight/sent payout by hand.`
      : alreadyRefunded
        ? `Connect funding charge refunded for pay cycle ${payCycleId} (paymentIntent ${paymentIntentId}) — the funding was ALREADY REFUNDED (idempotent webhook redelivery or a prior refund); no status change this pass. ${result.transfersHalted} still-unsent creator transfer(s) halted. Already-sent transfers are NOT reversed; reconcile by hand.`
        : `Connect funding charge refunded for pay cycle ${payCycleId} (paymentIntent ${paymentIntentId}) but the refund CAS did NOT persist — the funding is in the UNEXPECTED state "${result.previousStatus ?? "absent/deleted"}" (not a collected/in-flight state the refund moves), so it was NOT set to REFUNDED. ${result.transfersHalted} unsent creator transfer(s) halted. INVESTIGATE — this is NOT an idempotent redelivery; a legitimate refund may be unrecorded.`,
    entityType: "payCycle",
    entityId: payCycleId,
    context: {
      payCycleId,
      fundingId,
      paymentIntentId,
      chargeId,
      previousStatus: result.previousStatus,
      committedStatus: result.committedStatus,
      refundPersisted: didNotPersist ? false : true,
      fundingFlippedToRefunded: result.fundingFlipped,
      transfersHalted: result.transfersHalted,
    },
  });
  return {
    fundingFlipped: result.fundingFlipped,
    transfersHalted: result.transfersHalted,
  };
}

/**
 * F3 — webhook entry point for a refund on a brand's Connect funding charge. Matches
 * the charge's PaymentIntent to PayCycleFunding rows and halts each (see
 * haltFundingOnRefund). Returns the number of funding rows MATCHED by the PI so the
 * webhook can suppress the generic platform-charge reversal alert (mirrors the
 * dispute handler's `count`); a matched-but-already-REFUNDED redelivery still counts,
 * keeping the suppression stable.
 */
export async function handleFundingChargeRefunded(
  charge: Stripe.Charge,
): Promise<{ count: number }> {
  const paymentIntentId = paymentIntentIdFromCharge(charge);
  if (!paymentIntentId) return { count: 0 };
  const fundings = await prisma.payCycleFunding.findMany({
    where: { stripePaymentIntentId: paymentIntentId },
    select: { id: true, payCycleId: true },
  });
  for (const funding of fundings) {
    await haltFundingOnRefund({
      fundingId: funding.id,
      payCycleId: funding.payCycleId,
      paymentIntentId,
      chargeId: charge.id,
    });
  }
  return { count: fundings.length };
}

async function retrieveBalanceTransaction(
  charge: Stripe.Charge,
): Promise<Stripe.BalanceTransaction | null> {
  const bt = charge.balance_transaction;
  if (!bt) return null;
  if (typeof bt !== "string") return bt;
  return getStripe().balanceTransactions.retrieve(bt);
}

async function latestCharge(
  paymentIntent: Stripe.PaymentIntent,
): Promise<Stripe.Charge | null> {
  const charge = paymentIntent.latest_charge;
  if (!charge) return null;
  if (typeof charge !== "string") return charge as Stripe.Charge;
  return getStripe().charges.retrieve(charge);
}

async function isPaymentIntentBalanceAvailable(
  paymentIntent: Stripe.PaymentIntent,
): Promise<{ available: boolean; availableAt: Date | null }> {
  const charge = await latestCharge(paymentIntent);
  if (!charge) return { available: false, availableAt: null };
  const balanceTransaction = await retrieveBalanceTransaction(charge);
  if (!balanceTransaction) return { available: false, availableAt: null };
  return {
    available: balanceTransaction.status === "available",
    availableAt:
      typeof balanceTransaction.available_on === "number"
        ? new Date(balanceTransaction.available_on * 1000)
        : null,
  };
}

/**
 * M2 (orphaned funding): the fund job calls paymentIntents.create THEN writes
 * stripePaymentIntentId in a second statement. A crash between the two leaves
 * the row PAYMENT_PROCESSING with a null PI id — invisible to BOTH the fund job
 * (scans PENDING) and the main reconciler loop below (requires PI id not null).
 * The webhook can backfill it, but webhooks can be missed/disabled, so we don't
 * rely on it alone: look the PI up by the deterministic linkage (search on
 * metadata.payCycleId, which equals the idempotency key the create used) and
 * backfill stripePaymentIntentId so the normal reconciler can take over.
 *
 * Returns the number of rows whose PI id was backfilled.
 */
async function backfillOrphanedFundingPaymentIntents(limit: number): Promise<number> {
  const orphans = await prisma.payCycleFunding.findMany({
    where: {
      status: "PAYMENT_PROCESSING",
      stripePaymentIntentId: null,
    },
    select: { id: true, payCycleId: true },
    orderBy: { updatedAt: "asc" },
    take: limit,
  });

  let backfilled = 0;
  for (const orphan of orphans) {
    const paymentIntent = await findFundingPaymentIntentByPayCycle(
      orphan.payCycleId,
    );
    if (!paymentIntent) continue;
    // Only attach the id while the row is STILL the orphan we read (status
    // PAYMENT_PROCESSING + null id) so a concurrent webhook that already
    // backfilled it can't be clobbered.
    const claimed = await prisma.payCycleFunding.updateMany({
      where: {
        id: orphan.id,
        status: "PAYMENT_PROCESSING",
        stripePaymentIntentId: null,
      },
      data: { stripePaymentIntentId: paymentIntent.id },
    });
    backfilled += claimed.count;
  }
  return backfilled;
}

/**
 * F5 — alert (HOLD) on aged PAYMENT_PROCESSING fundings that STILL have a null
 * PaymentIntent id after the backfill pass could not rediscover one. Only rows older
 * than AGED_ORPHAN_FUNDING_GRACE_MS are touched, so a legitimately just-claimed row
 * whose PI is a few seconds from being search-visible is never falsely alerted. We do
 * NOT auto-reset PAYMENT_PROCESSING→PENDING: a create that threw AFTER Stripe accepted
 * it could still surface a real PI, and a blind reset would risk a double debit — the
 * safe minimum is to surface it for a human. Entity-scoped per cycle so it dedupes.
 */
async function alertAgedOrphanedFundingWithoutPi(limit: number): Promise<void> {
  const cutoff = new Date(Date.now() - AGED_ORPHAN_FUNDING_GRACE_MS);
  const aged = await prisma.payCycleFunding.findMany({
    where: {
      status: "PAYMENT_PROCESSING",
      stripePaymentIntentId: null,
      updatedAt: { lt: cutoff },
    },
    select: { id: true, payCycleId: true },
    take: limit,
  });
  for (const f of aged) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
      message: `Aged in-flight debit with no PaymentIntent id: pay cycle ${f.payCycleId} funding has been PAYMENT_PROCESSING with a NULL stripePaymentIntentId for over ${Math.round(AGED_ORPHAN_FUNDING_GRACE_MS / 60000)} min, and a Stripe search could not rediscover its PaymentIntent — held (NOT auto-reset to avoid a double debit). Reconcile by hand: confirm in Stripe whether the ACH debit fired.`,
      entityType: "payCycle",
      entityId: f.payCycleId,
      context: {
        payCycleId: f.payCycleId,
        fundingId: f.id,
        fundingStatus: "PAYMENT_PROCESSING",
        missingPaymentIntentId: true,
        aged: true,
        held: true,
      },
    });
  }
}

/**
 * Find the funding PaymentIntent for a cycle by its deterministic
 * `metadata.payCycleId` (set on create in runStripeConnectFundJob). Stripe
 * Search lags a write by up to a few seconds, so we tolerate a not-found here —
 * the next reconciler pass will retry. Picks the most-recently-created match.
 */
async function findFundingPaymentIntentByPayCycle(
  payCycleId: string,
): Promise<Stripe.PaymentIntent | null> {
  const escaped = payCycleId.replace(/['\\]/g, "\\$&");
  const search = await getStripe().paymentIntents.search({
    query: `metadata["payCycleId"]:"${escaped}" AND metadata["kind"]:"pay_cycle_funding"`,
    limit: 10,
  });
  if (search.data.length === 0) return null;
  return search.data.reduce((a, b) => (b.created > a.created ? b : a));
}

export async function runStripeConnectFundingReconciliation(params: {
  limit?: number;
} = {}): Promise<StripeConnectJobResult> {
  const isEnabled = await enabled();

  // Codex F3 + C1: durably discover COMMITTED PENDING fundings whose fund job was
  // never queued. The enqueue (enqueueStripeConnectFundingJob) re-reads the toggle
  // and returns silently when OFF, and a Redis/BullMQ enqueue can simply fail —
  // either leaves a PENDING funding with no PaymentIntent and no job. Neither the
  // PROCESSING/SUCCEEDED reconcile loop below (it filters stripePaymentIntentId !=
  // null) nor the strand sweep (it requires funding:null) ever sees it, so it
  // orphans permanently: creators locked to the Connect lane, brand never debited.
  //
  // Codex C1 (MERGE-BLOCKING): this DETECTION must run regardless of the kill
  // switch — an OFF switch that also silences detection turns every such orphan
  // into a permanent silent strand with no alert. So:
  //   ON  → (re-)claim the fund job directly (runStripeConnectFundJob is idempotent:
  //         an atomic PENDING→PAYMENT_PROCESSING claim + idempotencyKey'd debit, so
  //         it races safely with a normal enqueue — only one wins the claim).
  //   OFF → we must NOT initiate a debit (the switch gates debit INITIATION), so
  //         raise STRIPE_CONNECT_STRAND_DETECTED per cycle (entity-scoped dedup) so
  //         an operator sees each stranded cycle instead of it orphaning in silence.
  const orphanPending = await prisma.payCycleFunding.findMany({
    where: { status: "PENDING", stripePaymentIntentId: null },
    select: { id: true, payCycleId: true },
    take: params.limit ?? 50,
  });
  let orphanFunded = 0;
  if (isEnabled) {
    for (const f of orphanPending) {
      const res = await runStripeConnectFundJob({ payCycleFundingId: f.id });
      orphanFunded += res.updated;
    }
  } else {
    for (const f of orphanPending) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
        message: `Strand detected: pay cycle ${f.payCycleId} has a COMMITTED PENDING Connect funding with no PaymentIntent and no queued fund job, and Stripe Connect is DISABLED — not auto-healing (would initiate a debit while the kill switch is OFF). Re-enable Connect (auto-heals next tick) or pay these creators via the legacy lane by hand.`,
        entityType: "payCycle",
        entityId: f.payCycleId,
        context: { payCycleId: f.payCycleId, fundingId: f.id },
      });
    }
  }

  // Codex D3: while OFF, also OBSERVE (detect + alert, never advance) fundings held
  // mid-flight — PAYMENT_PROCESSING / PAYMENT_SUCCEEDED with a PaymentIntent. Their
  // ACH debit already moved money; if a webhook was missed AND the toggle is OFF they
  // would silently stall until re-enable with no signal. We must not RETRIEVE/advance
  // them while OFF (keep the money state machine frozen), only surface them.
  let heldInFlight = 0;
  if (!isEnabled) {
    const take = params.limit ?? 50;
    const held = await prisma.payCycleFunding.findMany({
      where: {
        status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] },
        stripePaymentIntentId: { not: null },
      },
      select: { id: true, payCycleId: true, status: true },
      take,
    });
    heldInFlight = held.length;
    for (const f of held) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
        message: `Held in-flight: pay cycle ${f.payCycleId} funding is ${f.status} (ACH debit already in motion) while Stripe Connect is DISABLED — reconciliation is paused, so it is NOT being advanced. Re-enable Connect to resume, or reconcile by hand.`,
        entityType: "payCycle",
        entityId: f.payCycleId,
        context: { payCycleId: f.payCycleId, fundingId: f.id, fundingStatus: f.status, held: true },
      });
    }

    // Codex G10: the observer above only saw PAYMENT_PROCESSING/PAYMENT_SUCCEEDED WITH
    // a PaymentIntent. Three more money-strand shapes were INVISIBLE while OFF — the
    // brand is debited (or mid-debit) but creators are unpaid with zero signal. Detect
    // + alert ONLY (no advance, no mutation), entity-scoped so they dedupe across ticks.

    // (a) FUNDS_AVAILABLE fundings with ≥1 PENDING PayoutTransfer — the normal
    // multi-day post-ACH window: the brand's debit cleared but creators aren't paid
    // yet, and while OFF the transfer job never fires them.
    const fundsAvailable = await prisma.payCycleFunding.findMany({
      where: { status: "FUNDS_AVAILABLE" },
      select: { id: true, payCycleId: true },
      take,
    });
    let fundsAvailableStranded = 0;
    if (fundsAvailable.length > 0) {
      const faById = new Map(fundsAvailable.map((f) => [f.id, f]));
      const pendingGroups = await prisma.payoutTransfer.groupBy({
        by: ["payCycleFundingId"],
        where: {
          payCycleFundingId: { in: fundsAvailable.map((f) => f.id) },
          transferStatus: "PENDING",
        },
        _count: { _all: true },
      });
      for (const g of pendingGroups) {
        if (g._count._all <= 0) continue;
        const f = faById.get(g.payCycleFundingId);
        if (!f) continue;
        fundsAvailableStranded += 1;
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
          message: `Funds available, creators unpaid: pay cycle ${f.payCycleId} funding is FUNDS_AVAILABLE (brand already debited) with ${g._count._all} PENDING creator transfer(s), while Stripe Connect is DISABLED — transfers are NOT being sent. Re-enable Connect to resume, or pay these creators by hand.`,
          entityType: "payCycle",
          entityId: f.payCycleId,
          context: { payCycleId: f.payCycleId, fundingId: f.id, pendingTransfers: g._count._all, held: true },
        });
      }
    }

    // (b) PAYMENT_PROCESSING fundings whose PaymentIntent id was never persisted (a
    // crash between debit initiation and the id write). Invisible to the PI-keyed
    // observer above, so it would sit forever with no signal while OFF.
    const noPiFundings = await prisma.payCycleFunding.findMany({
      where: { status: "PAYMENT_PROCESSING", stripePaymentIntentId: null },
      select: { id: true, payCycleId: true },
      take,
    });
    for (const f of noPiFundings) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
        message: `In-flight debit with no PaymentIntent id: pay cycle ${f.payCycleId} funding is PAYMENT_PROCESSING but its stripePaymentIntentId is NULL, while Stripe Connect is DISABLED — not being advanced/backfilled. Re-enable Connect to reconcile, or check Stripe by hand.`,
        entityType: "payCycle",
        entityId: f.payCycleId,
        context: { payCycleId: f.payCycleId, fundingId: f.id, fundingStatus: "PAYMENT_PROCESSING", missingPaymentIntentId: true, held: true },
      });
    }

    // (c) PROCESSING PayoutTransfer rows whose stripeTransferId was never persisted
    // (a crash between transfer create and the id write). Money for the brand's debit
    // may have moved; while OFF the transfer reconciler never adopts it.
    const noIdTransfers = await prisma.payoutTransfer.findMany({
      where: { transferStatus: "PROCESSING", stripeTransferId: null },
      select: { id: true, payCycleId: true, userId: true },
      take,
    });
    for (const t of noIdTransfers) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
        message: `Transfer PROCESSING with no Stripe transfer id: pay cycle ${t.payCycleId} creator ${t.userId} PayoutTransfer is PROCESSING but its stripeTransferId is NULL, while Stripe Connect is DISABLED — the transfer reconciler is not adopting it. Re-enable Connect to reconcile, or check Stripe by hand.`,
        entityType: "payoutTransfer",
        entityId: t.id,
        context: { payoutTransferId: t.id, payCycleId: t.payCycleId, creatorId: t.userId, missingTransferId: true, held: true },
      });
    }

    const offDetected =
      heldInFlight +
      fundsAvailableStranded +
      noPiFundings.length +
      noIdTransfers.length;
    // Everything below backfills real PaymentIntents or advances/finalises real debits,
    // so it stays behind the kill switch. When OFF we're done after detection.
    return {
      scanned: orphanPending.length + offDetected,
      updated: 0,
      skipped: orphanPending.length + offDetected,
    };
  }

  // M2: recover orphaned PAYMENT_PROCESSING rows (PI id never written due to a
  // crash) by backfilling their PaymentIntent id, so they re-enter the normal
  // reconciler loop below instead of being stuck forever.
  const orphanBackfilled = await backfillOrphanedFundingPaymentIntents(
    params.limit ?? 50,
  );

  // F5: the ON-path strand the OFF-path already alerts (case (b) above). A funding
  // claimed PAYMENT_PROCESSING BEFORE the PI create, then a SIGKILL before the create
  // reached Stripe (or after, but Stripe search still can't rediscover it), leaves it
  // PAYMENT_PROCESSING + null PI FOREVER: the fund job scans PENDING, this reconciler
  // loop below requires a non-null PI, and backfill just failed to find one. Instead of
  // silently continuing (the pre-H behaviour on the ON path), ALERT/HOLD once the row is
  // aged past the Stripe-search-lag grace, so an operator reconciles by hand.
  await alertAgedOrphanedFundingWithoutPi(params.limit ?? 50);

  const rows = await prisma.payCycleFunding.findMany({
    where: {
      status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] },
      stripePaymentIntentId: { not: null },
    },
    select: {
      id: true,
      payCycleId: true,
      brandId: true,
      totalAmountCents: true,
      stripePaymentIntentId: true,
      status: true,
    },
    orderBy: { updatedAt: "asc" },
    take: params.limit ?? 50,
  });

  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!row.stripePaymentIntentId) {
      skipped += 1;
      continue;
    }
    const paymentIntent = await getStripe().paymentIntents.retrieve(
      row.stripePaymentIntentId,
      { expand: ["latest_charge.balance_transaction"] },
    );
    const meta = paymentIntent.metadata ?? {};

    if (
      paymentIntent.status === "requires_payment_method" ||
      paymentIntent.status === "canceled"
    ) {
      // Codex C2: mirror the succeeded-branch guard. A mis-attached/stale/duplicate
      // PI whose status happens to be requires_payment_method/canceled must NOT flip
      // THIS funding to FAILED and release it to the legacy lane — that would falsely
      // fail (and risk double-paying via legacy) a cycle whose real debit is fine.
      // Verify the PI belongs to this funding first; on mismatch, alert + hold.
      if (!fundingPaymentIntentMatches(paymentIntent, row)) {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
          message: `Funding PaymentIntent ${paymentIntent.id} reconciled as ${paymentIntent.status} does NOT match pay cycle ${row.payCycleId} funding — kind=${String(meta.kind)} piPayCycleId=${String(meta.payCycleId)} currency=${paymentIntent.currency} amount=${paymentIntent.amount}¢ vs expected ${row.totalAmountCents}¢. NOT failing/releasing this cycle; reconcile by hand.`,
          context: {
            payCycleId: row.payCycleId,
            fundingId: row.id,
            paymentIntentId: paymentIntent.id,
            piAmountCents: paymentIntent.amount,
            expectedAmountCents: row.totalAmountCents,
            piCurrency: paymentIntent.currency,
          },
        });
        skipped += 1;
        continue;
      }
      // F5(a) + Codex B1: reconciled as a definitive debit failure with no transfer
      // yet sent (funding never reached FUNDS_AVAILABLE) — atomically flip→FAILED AND
      // cancel PENDING transfers + unlock sentinel Payments to the legacy lane, all
      // in one transaction (no split-brain if this crashes mid-release).
      const release = await releaseConnectCycleToLegacyOnFundingFailure({
        payCycleId: row.payCycleId,
        fundingId: row.id,
        fromStatuses: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"],
        reason: `Funding PaymentIntent ${row.stripePaymentIntentId} reconciled as ${paymentIntent.status}`,
      });
      if (release.released) updated += 1;
      continue;
    }

    if (paymentIntent.status !== "succeeded") {
      skipped += 1;
      continue;
    }

    // #5 / Codex C2: verify the PI actually corresponds to THIS funding before
    // releasing money. A stale/duplicate/wrong PI (mis-attached by a webhook or the
    // orphan backfill) could otherwise advance the funding to FUNDS_AVAILABLE and let
    // transfers fire against the wrong (possibly smaller) debit. Mismatch → hold.
    // Same predicate as the FAILED branch above (fundingPaymentIntentMatches).
    if (!fundingPaymentIntentMatches(paymentIntent, row)) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Funding PaymentIntent ${paymentIntent.id} does not match pay cycle ${row.payCycleId} funding — kind=${String(meta.kind)} piPayCycleId=${String(meta.payCycleId)} currency=${paymentIntent.currency} amount=${paymentIntent.amount}¢ vs expected ${row.totalAmountCents}¢. Holding funds; reconcile by hand.`,
        context: {
          payCycleId: row.payCycleId,
          fundingId: row.id,
          paymentIntentId: paymentIntent.id,
          piAmountCents: paymentIntent.amount,
          expectedAmountCents: row.totalAmountCents,
          piCurrency: paymentIntent.currency,
        },
      });
      skipped += 1;
      continue;
    }

    // F3: the PI succeeded, but a late ACH RETURN can refund the funding charge
    // between success and this reconcile pass. If it did, NEVER advance to
    // FUNDS_AVAILABLE (which opens the transfer lane) — atomically move the funding
    // to REFUNDED and halt its unsent transfers instead, so no creator is paid from
    // clawed-back money. Inspect the live charge's refund flags directly.
    const settleCharge = await latestCharge(paymentIntent);
    if (
      settleCharge &&
      (settleCharge.refunded === true ||
        (settleCharge.amount_refunded ?? 0) > 0)
    ) {
      await haltFundingOnRefund({
        fundingId: row.id,
        payCycleId: row.payCycleId,
        paymentIntentId: paymentIntent.id,
        chargeId: settleCharge.id,
      });
      updated += 1;
      continue;
    }

    // M-1 [run-7 #2]: a DISPUTED-but-not-refunded funding charge must NEVER advance to
    // FUNDS_AVAILABLE (which opens the transfer lane) — a chargeback can claw the ACH debit
    // back. Mirror the refund defense's HOLD, but mark the funding DISPUTED (the correct,
    // potentially-winnable state — NOT REFUNDED, which would mislabel a live dispute and fire a
    // "debit was reversed" alert that is false) via a MONOTONIC CAS over the two source states
    // this loop selects (PAYMENT_PROCESSING/PAYMENT_SUCCEEDED). The transfer job requires
    // funding=FUNDS_AVAILABLE, so DISPUTED alone blocks every payout; unlike a final refund we do
    // NOT force-fail PENDING transfers (a WON dispute can legitimately resume them). This is the
    // reconcile-time backstop for a missed/raced/dropped charge.dispute.created webhook
    // (handleFundingChargeDisputeCreated records the same DISPUTED state from the webhook).
    if (settleCharge && settleCharge.disputed === true) {
      const heldDisputed = await prisma.payCycleFunding.updateMany({
        where: {
          id: row.id,
          status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] },
        },
        data: { status: "DISPUTED" },
      });
      // O-7c: key the wording off the CAS count — a count of 0 means the monotonic CAS matched
      // nothing (the funding was already past PAYMENT_PROCESSING/PAYMENT_SUCCEEDED — e.g. already
      // DISPUTED from a prior webhook, or REFUNDED), so it was NOT newly held this pass and
      // claiming "was HELD" would be false.
      const heldNow = heldDisputed.count > 0;
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_FUNDING_DISPUTED,
        message: heldNow
          ? `Funding charge ${settleCharge.id} for pay cycle ${row.payCycleId} (paymentIntent ${paymentIntent.id}) is DISPUTED (not refunded) at reconcile time — the funding was HELD (marked DISPUTED, NOT advanced to FUNDS_AVAILABLE) so no creator is paid from charged-back funds. Creators resume only if the dispute is won; reconcile by hand.`
          : `Funding charge ${settleCharge.id} for pay cycle ${row.payCycleId} (paymentIntent ${paymentIntent.id}) is DISPUTED (not refunded) at reconcile time, but the DISPUTED hold matched 0 rows — the funding was already past PAYMENT_PROCESSING/PAYMENT_SUCCEEDED (e.g. already DISPUTED or REFUNDED), so it was NOT newly held this pass. Verify it was not advanced to FUNDS_AVAILABLE and reconcile by hand.`,
        entityType: "payCycle",
        entityId: row.payCycleId,
        context: {
          payCycleId: row.payCycleId,
          fundingId: row.id,
          paymentIntentId: paymentIntent.id,
          chargeId: settleCharge.id,
          disputed: true,
          heldFromReconcile: heldNow,
        },
      });
      updated += heldDisputed.count;
      continue;
    }

    if (row.status === "PAYMENT_PROCESSING") {
      const succeeded = await prisma.payCycleFunding.updateMany({
        where: { id: row.id, status: "PAYMENT_PROCESSING" },
        data: { status: "PAYMENT_SUCCEEDED" },
      });
      updated += succeeded.count;
    }

    const availability = await isPaymentIntentBalanceAvailable(paymentIntent);
    if (!availability.available) {
      skipped += 1;
      continue;
    }
    const available = await prisma.payCycleFunding.updateMany({
      where: { id: row.id, status: "PAYMENT_SUCCEEDED" },
      data: {
        status: "FUNDS_AVAILABLE",
        availableAt: availability.availableAt ?? new Date(),
      },
    });
    updated += available.count;
  }

  return {
    scanned: rows.length + orphanBackfilled + orphanPending.length,
    updated: updated + orphanBackfilled + orphanFunded,
    skipped,
  };
}

/**
 * #6 — recover transfers stuck in PROCESSING with a null `stripeTransferId`.
 *
 * A hard crash between `createTransfer` and the row update (or a missed
 * `transfer.created` webhook) leaves a row PROCESSING/null that the main PENDING
 * scan never re-picks. We do NOT blind-retry `createTransfer` (the idempotency
 * key only protects within Stripe's ~24h retention, so a re-issue after that
 * could double-pay). Instead we LIST the cycle's transfers by `transfer_group`
 * and match this row by our `payoutTransferId` metadata (or destination+amount):
 *   - found  → record the existing transfer id + advance to TRANSFERRED.
 *   - absent → no transfer was created; reset to PENDING so the normal job
 *              re-issues it ONCE (with its idempotency key).
 * Only rows stalled > 10 min are touched, so the in-flight job's own rows are
 * never raced.
 */
async function recoverStalledTransfers(limit: number): Promise<number> {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000);
  const stalled = await prisma.payoutTransfer.findMany({
    where: {
      transferStatus: "PROCESSING",
      stripeTransferId: null,
      updatedAt: { lt: cutoff },
    },
    select: {
      id: true,
      // Q3 (fix-round Q): userId is now needed to couple the sentinel Payment → FAILED when a
      // stalled row is found REVERSED (via the shared terminalizeReversedTransfer helper).
      userId: true,
      payCycleId: true,
      amountCents: true,
      // L-3 (Lens-1 additional concern): read the funding status so the absent-reset
      // branch below can ALERT when it re-queues a row whose funding has been clawed
      // back (REFUNDED/DISPUTED) — such a row is money-SAFE (the main scan's
      // funding:FUNDS_AVAILABLE filter never re-selects it) but strands SILENTLY.
      funding: { select: { payCycleId: true, status: true } },
      user: {
        select: { connectedPayoutAccount: { select: { stripeAccountId: true } } },
      },
    },
    orderBy: { updatedAt: "asc" },
    take: limit,
  });

  let recovered = 0;
  for (const row of stalled) {
    const destination = row.user.connectedPayoutAccount?.stripeAccountId ?? null;
    // Page through the cycle's transfers (a cycle can have >100 creators) so a
    // real transfer on a later page is never mistaken for "not created" — which
    // would requeue and risk an expired-idempotency-key re-issue. (Codex Q1)
    const matches = (t: Stripe.Transfer) =>
      t.metadata?.payoutTransferId === row.id ||
      (destination != null &&
        t.destination === destination &&
        t.amount === row.amountCents);
    let match: Stripe.Transfer | undefined;
    let startingAfter: string | undefined;
    // M-2 [run-7 #6]: track whether the paginated scan actually COMPLETED (reached a page with
    // has_more:false). If the 20-page cap is exhausted while has_more is STILL true, "no match"
    // is NOT authoritative and must NOT be treated as "no transfer created" (see below).
    let scanComplete = false;
    for (let page = 0; page < 20 && !match; page++) {
      const list = await getStripe().transfers.list({
        transfer_group: cycleTransferGroup(row.funding.payCycleId),
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      match = list.data.find(matches);
      if (match) break;
      if (!list.has_more) {
        scanComplete = true;
        break;
      }
      startingAfter = list.data[list.data.length - 1]?.id;
    }

    if (match) {
      // O-3: the matched Stripe transfer can already be FULLY or PARTIALLY reversed (money came
      // back). The pre-O-3 code recorded EVERY match as clean TRANSFERRED/IN_TRANSIT, adopting
      // reversed money as live — and a later payout.paid would then confirm the sentinel. Inspect
      // the match's reversal state, mirroring the webhook terminal path (handlePayoutTransferEvent).
      const matchAmountReversed =
        typeof match.amount_reversed === "number" ? match.amount_reversed : 0;
      const matchFullyReversed =
        match.reversed === true ||
        (typeof match.amount === "number" &&
          matchAmountReversed > 0 &&
          matchAmountReversed >= match.amount);
      const matchPartiallyReversed =
        match.reversed !== true &&
        typeof match.amount === "number" &&
        matchAmountReversed > 0 &&
        matchAmountReversed < match.amount;

      if (matchFullyReversed) {
        // Fully reversed — terminalize REVERSED/FAILED (never adopt as live) AND couple the
        // sentinel Payment → FAILED (Q3: via the SHARED helper, so recovery no longer strands the
        // sentinel PENDING/APPROVED where settlement could never repair it) + alert.
        const done = await terminalizeReversedTransfer({
          transferWhere: { id: row.id, transferStatus: "PROCESSING", stripeTransferId: null },
          transferData: {
            stripeTransferId: match.id,
            transferStatus: "REVERSED",
            payoutStatus: "FAILED",
            failureReason: TRANSFER_FULLY_REVERSED_REASON,
          },
          couplingReason: TRANSFER_FULLY_REVERSED_REASON,
          affected: [{ payCycleId: row.payCycleId, userId: row.userId }],
        });
        if (done.count > 0) {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
            code: ALERT_CODES.STRIPE_CONNECT_TRANSFER_REVERSED,
            message: `Stalled-transfer recovery matched Stripe transfer ${match.id} for payout ${row.id} in pay cycle ${row.payCycleId}, but it is fully REVERSED at Stripe — recorded REVERSED/FAILED (NOT live). Reconcile whether the creator still needs paying.`,
            entityType: "payoutTransfer",
            entityId: row.id,
            context: {
              payoutTransferId: row.id,
              payCycleId: row.payCycleId,
              stripeTransferId: match.id,
              amountCents: row.amountCents,
              reversed: true,
            },
          });
        }
        recovered += done.count;
      } else if (matchPartiallyReversed) {
        // Partially reversed — do NOT adopt as clean live. Terminalize REVERSED out of settlement
        // (consistent with O-4) with a distinct reason AND couple the sentinel Payment → FAILED
        // (Q3: shared helper) + DIVERGENCE alert carrying the ACTUAL reversed amount; the
        // un-reversed remainder is reconciled by hand.
        const done = await terminalizeReversedTransfer({
          transferWhere: { id: row.id, transferStatus: "PROCESSING", stripeTransferId: null },
          transferData: {
            stripeTransferId: match.id,
            transferStatus: "REVERSED",
            payoutStatus: "FAILED",
            failureReason: TRANSFER_PARTIALLY_REVERSED_REASON,
          },
          couplingReason: TRANSFER_PARTIALLY_REVERSED_REASON,
          affected: [{ payCycleId: row.payCycleId, userId: row.userId }],
        });
        if (done.count > 0) {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
            code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
            message: `Stalled-transfer recovery matched Stripe transfer ${match.id} for payout ${row.id} in pay cycle ${row.payCycleId}, but it is PARTIALLY reversed (${matchAmountReversed}¢ of ${match.amount ?? row.amountCents}¢) — held OUT of settlement (marked REVERSED), NOT adopted as clean live; the un-reversed remainder may still be owed. Reconcile by hand.`,
            entityType: "payoutTransfer",
            entityId: row.id,
            context: {
              payoutTransferId: row.id,
              payCycleId: row.payCycleId,
              stripeTransferId: match.id,
              amountCents: row.amountCents,
              amountReversedCents: matchAmountReversed,
              partialReversal: true,
            },
          });
        }
        recovered += done.count;
      } else {
        // Clean, un-reversed transfer — adopt as live.
        const done = await prisma.payoutTransfer.updateMany({
          where: { id: row.id, transferStatus: "PROCESSING", stripeTransferId: null },
          data: {
            stripeTransferId: match.id,
            transferStatus: "TRANSFERRED",
            payoutStatus: "IN_TRANSIT",
            failureReason: null,
          },
        });
        recovered += done.count;
      }
    } else if (!scanComplete) {
      // M-2 [run-7 #6]: the 20-page (~2000-transfer) scan cap was hit with has_more STILL true —
      // the scan is INCOMPLETE, so "no transfer found" is NOT authoritative (a real transfer may
      // sit on an unscanned later page). Resetting PROCESSING→PENDING here would let the main scan
      // re-issue createTransfer; if recovery is delayed >24h past the original create (worker
      // down), Stripe has pruned the idempotency key and the re-issue DOUBLE-PAYS. So do NOT
      // requeue: LEAVE the row PROCESSING (never treated as unsent), annotate it, and surface it
      // for manual reconciliation (mirrors the MAX_PAYOUTS_PER_ACCOUNT scan-bound refusal + the
      // L-3 strand taxonomy). Only a COMPLETE scan (has_more:false, the else below) may
      // authoritatively conclude "not created" and requeue. The annotation write bumps updatedAt,
      // so the 10-min stalled cutoff throttles the (deduped) re-scan/re-alert of this held row.
      await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PROCESSING", stripeTransferId: null },
        data: {
          failureReason:
            "Stalled-transfer recovery scan INCOMPLETE (cycle has >2000 transfers; 20-page cap hit with has_more still true) — HELD in PROCESSING, NOT requeued (an expired-idempotency-key re-issue could double-pay). Reconcile by hand.",
        },
      });
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Stalled transfer ${row.id} (creator payout in pay cycle ${row.payCycleId}) could not be reconciled: the cycle has >2000 Stripe transfers and the 20-page recovery scan did NOT complete (has_more still true), so "no transfer found" is not authoritative. Left PROCESSING (NOT requeued) to avoid an expired-idempotency-key double-send; reconcile by hand.`,
        entityType: "payoutTransfer",
        entityId: row.id,
        context: {
          payoutTransferId: row.id,
          payCycleId: row.payCycleId,
          scanIncomplete: true,
        },
      });
    } else {
      // N-3 [run-8 #5]: the paginated scan COMPLETED (has_more:false) and found NO matching
      // transfer. The PRE-N-3 code treated that as authoritative proof "no transfer was
      // created" and requeued PROCESSING→PENDING. But a negative list-search is NOT
      // authoritative even when complete: Stripe's transfers.list is eventually consistent and
      // can TRANSIENTLY omit a transfer it already accepted (replication / index lag). Requeuing
      // lets the main scan re-issue createTransfer; if that re-issue lands after Stripe's ~24h
      // idempotency-key retention, it DOUBLE-PAYS the creator. So NEVER requeue on a negative
      // list-search — even a complete one. Leave the row PROCESSING (never treated as unsent),
      // annotate it, and require authoritative / manual reconciliation. Only a DEFINITE
      // authoritative API rejection of the create (classifyStripeTransferCreateError ===
      // "definite_not_created", handled in the main send path) may requeue — an
      // absence-from-search never may. (M-2 already held the INCOMPLETE-scan case above; this
      // closes the complete-scan-but-transiently-wrong case M-2 left. Trades auto-recovery for
      // safety: more manual reconciliation, ZERO double-send — intended. This also SUBSUMES the
      // L-3 requeue-strand path: with no requeue here, a REFUNDED/DISPUTED funding can no longer
      // be silently re-stranded PENDING — the row is HELD + alerted regardless of funding.)
      await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PROCESSING", stripeTransferId: null },
        data: {
          failureReason:
            "Stalled-transfer recovery scan COMPLETED with no matching Stripe transfer, but a negative list-search is NOT authoritative (Stripe search can transiently omit a just-created transfer) — HELD in PROCESSING, NOT requeued (an expired-idempotency-key re-issue could double-pay). Reconcile by hand.",
        },
      });
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Stalled transfer ${row.id} (creator payout in pay cycle ${row.payCycleId}) could not be reconciled: a COMPLETE Stripe transfer scan found no match, but a negative list-search is not authoritative (a just-created transfer can be transiently omitted). Left PROCESSING (NOT requeued) to avoid an expired-idempotency-key double-send; reconcile by hand.`,
        entityType: "payoutTransfer",
        entityId: row.id,
        context: {
          payoutTransferId: row.id,
          payCycleId: row.payCycleId,
          scanComplete: true,
          requeued: false,
          fundingStatus: row.funding.status,
        },
      });
    }
  }
  return recovered;
}

export async function runStripeConnectTransferJob(params: {
  limit?: number;
} = {}): Promise<StripeConnectJobResult> {
  if (!(await enabled())) return { scanned: 0, updated: 0, skipped: 0 };
  // #6: first recover any crash-stalled PROCESSING rows so they don't hang
  // forever waiting on the transfer.created webhook.
  const recovered = await recoverStalledTransfers(params.limit ?? 100);
  const rows = await prisma.payoutTransfer.findMany({
    where: {
      transferStatus: "PENDING",
      funding: { status: "FUNDS_AVAILABLE" },
    },
    select: {
      id: true,
      payCycleId: true,
      payCycleFundingId: true,
      userId: true,
      amountCents: true,
      idempotencyKey: true,
      funding: { select: { payCycleId: true } },
      user: {
        select: {
          connectedPayoutAccount: {
            select: {
              stripeAccountId: true,
              status: true,
              payoutsEnabled: true,
              transfersActive: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: params.limit ?? 100,
  });

  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    const account = row.user.connectedPayoutAccount;
    if (
      !account ||
      account.status !== "READY" ||
      !account.payoutsEnabled ||
      !account.transfersActive
    ) {
      const ineligible = await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PENDING" },
        data: {
          transferStatus: "INELIGIBLE",
          failureReason: TRANSFER_NOT_READY_REASON,
        },
      });
      updated += ineligible.count;
      // #1 HARDENING: the brand's money for this creator was already collected
      // (the funding is FUNDS_AVAILABLE) but the transfer won't move because the
      // creator's account is no longer READY. Silently flipping to INELIGIBLE
      // strands the funds — alert so an operator reconciles (manual payout).
      if (ineligible.count > 0) {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_PAYOUT_ACCOUNT_INELIGIBLE,
          message: `Funded creator ${row.userId} in pay cycle ${row.payCycleId} was flipped PENDING→INELIGIBLE: their Stripe Connect payout account is not READY at transfer time. The brand's funds were collected but will NOT move via Connect — reconcile by hand (manual payout).`,
          entityType: "payoutTransfer",
          entityId: row.id,
          context: {
            payCycleId: row.payCycleId,
            fundingId: row.payCycleFundingId,
            creatorId: row.userId,
            amountCents: row.amountCents,
          },
        });
      }
      continue;
    }

    if (row.amountCents <= 0) {
      const ineligible = await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PENDING" },
        data: {
          transferStatus: "INELIGIBLE",
          failureReason: "Transfer amount is zero after fees",
        },
      });
      updated += ineligible.count;
      // #1 HARDENING: sibling money-strand — a funded creator whose transfer
      // computed to zero (or less) after ACH fees is flipped to INELIGIBLE and
      // never sent. Alert so the stranded funds are reconciled.
      if (ineligible.count > 0) {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_PAYOUT_ZERO_AMOUNT,
          message: `Funded creator ${row.userId} in pay cycle ${row.payCycleId} was flipped PENDING→INELIGIBLE: transfer amount is zero after fees. The brand's funds were collected but will NOT move via Connect — reconcile by hand.`,
          entityType: "payoutTransfer",
          entityId: row.id,
          context: {
            payCycleId: row.payCycleId,
            fundingId: row.payCycleFundingId,
            creatorId: row.userId,
            amountCents: row.amountCents,
          },
        });
      }
      continue;
    }

    // Codex D4: the DB account snapshot can be STALE (out-of-order account.updated),
    // so confirm READY from a FRESH accounts.retrieve immediately before creating the
    // transfer — the last gate before real money moves. Persist the fresh snapshot so
    // the DB mirror stops disagreeing. Fail-safe:
    //   - retrieve ERROR (transient) → HOLD: leave PENDING for a later tick, never
    //     create against an unconfirmed account.
    //   - live NOT READY → the DB was stale-optimistic; flip PENDING→INELIGIBLE (the
    //     post-debit strand path; B4 re-arms it when the account is truly READY again).
    let liveAccount: StripeAccountForPayout | null = null;
    try {
      liveAccount = await getStripe().accounts.retrieve(account.stripeAccountId);
    } catch {
      liveAccount = null;
    }
    if (!liveAccount) {
      skipped += 1;
      continue;
    }
    await syncConnectedPayoutAccountFromStripe(liveAccount, new Date());
    if (deriveConnectedPayoutStatus(liveAccount) !== "READY") {
      const ineligible = await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PENDING" },
        data: {
          transferStatus: "INELIGIBLE",
          failureReason: TRANSFER_NOT_READY_REASON,
        },
      });
      updated += ineligible.count;
      if (ineligible.count > 0) {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_PAYOUT_ACCOUNT_INELIGIBLE,
          message: `Funded creator ${row.userId} in pay cycle ${row.payCycleId} was flipped PENDING→INELIGIBLE: a FRESH accounts.retrieve at transfer time confirmed the payout account is not READY (the DB mirror was stale). Funds collected but will NOT move via Connect until the account is READY again (auto re-armed). Reconcile by hand if it persists.`,
          entityType: "payoutTransfer",
          entityId: row.id,
          context: {
            payCycleId: row.payCycleId,
            fundingId: row.payCycleFundingId,
            creatorId: row.userId,
            amountCents: row.amountCents,
            staleDbMirror: true,
          },
        });
      }
      continue;
    }

    // F8-connect: re-read the kill switch FRESH immediately before this irreversible
    // transfer create. The batch checked it once (top of the job) before a loop of up
    // to 100 sends; an operator turning payouts OFF mid-incident must stop the rows not
    // yet sent. On OFF, leave this row PENDING (unclaimed) so it resumes when re-enabled.
    if (!(await enabled())) {
      skipped += 1;
      continue;
    }
    // K-1 (codex finding 3, F-I4 REGRESSED): make the PROCESSING claim DURABLE *before*
    // the Stripe call, so a hard kill (OOM / pod-evict / SIGKILL) after Stripe ACCEPTS the
    // transfer but before we commit can NEVER roll the claim back to PENDING and let the
    // next scan re-send (a >24h-delayed re-send outlives Stripe's idempotency-key retention
    // and DOUBLE-PAYS). The former single tx held the funding lock across createTransfer, so
    // a crash rolled the whole tx back — claim included — to PENDING.
    //
    // Split into two short, committed critical sections plus a lock-free Stripe call:
    //
    //  TX1 (durable claim, holds the funding lock): re-read funding FRESH under the lock;
    //  skip if not FUNDS_AVAILABLE (the refund-halt path); claim PENDING→PROCESSING; COMMIT.
    //  Once committed the intent is durable and the lock is RELEASED.
    //
    //  createTransfer (NO lock, NO tx): a crash from here on leaves the row committed
    //  PROCESSING → recoverStalledTransfers adopts it by transfer_group/metadata and never
    //  blind re-sends. Because the send is no longer inside a tx, there is no tx to roll the
    //  PROCESSING hold back — the D1 no-double-transfer invariant now holds STRUCTURALLY.
    //
    // REFUND-vs-SEND SERIALIZATION PRESERVED (both orderings), because the refund halt
    // (haltFundingOnRefund) takes the SAME funding lock FIRST and only halts PENDING/
    // INELIGIBLE rows (never PROCESSING):
    //   - refund commits BEFORE the durable claim → TX1's under-lock fresh re-read sees
    //     REFUNDED (and the row already flipped PENDING→FAILED) → skip, ZERO createTransfer.
    //   - refund commits AFTER the durable claim → it acquires the lock, sees the row is
    //     PROCESSING (in-flight), leaves it alone (NOT treated as unsent), and we send. Same
    //     net outcome as the old lock-held-across-send design (money moves; the clawback is
    //     a brand-side liability, alert-only) — a durably-claimed row is never "unsent".
    const claimOutcome: { kind: "skip" } | { kind: "claimed" } =
      await prisma.$transaction(
        async (tx) => {
          await acquirePayCycleFundingLock(tx, row.payCycleFundingId);

          // F3: re-read the funding status FRESH, now UNDER the lock. A charge.refunded can
          // flip the funding to REFUNDED after this batch was selected; never send against
          // clawed-back funds. Holding the lock, the refund halt cannot be mid-flight.
          const freshFunding = await tx.payCycleFunding.findUnique({
            where: { id: row.payCycleFundingId },
            select: { status: true },
          });
          if (freshFunding?.status !== "FUNDS_AVAILABLE") {
            return { kind: "skip" };
          }

          const claim = await tx.payoutTransfer.updateMany({
            where: { id: row.id, transferStatus: "PENDING" },
            data: { transferStatus: "PROCESSING", failureReason: null },
          });
          if (claim.count !== 1) {
            return { kind: "skip" };
          }
          return { kind: "claimed" };
        },
        // Short critical section (lock + two small queries); generous enough to wait out a
        // concurrent refund holding the lock (its tx uses the default ~5s interactive timeout).
        { timeout: 15_000, maxWait: 5_000 },
      );

    if (claimOutcome.kind === "skip") {
      skipped += 1;
      continue;
    }

    // L-1 (Lens-1 LOW + owner-decision-A): FINAL funding re-read immediately BEFORE the
    // irreversible createTransfer, AFTER the durable PROCESSING claim (TX1) committed and
    // RELEASED the lock. A charge.refunded committing in the lock-free [TX1-commit,
    // createTransfer] window flips the funding REFUNDED but does NOT halt this PROCESSING
    // row (haltFundingOnRefund only touches PENDING/INELIGIBLE), so without this guard the
    // send would fire against clawed-back funds — a FORGONE hardening of the F3 goal "never
    // send against clawed-back funds". Re-take the SAME per-funding lock (serialises against
    // an in-flight refund halt) in its OWN short tx — TX1 has already committed and released
    // its connection, so this is sequential, NOT a nested second connection under the send
    // lock (the K-5 hazard) — re-read the funding FRESH, and if it is no longer
    // FUNDS_AVAILABLE, SKIP the send and terminalize the durably-claimed row PROCESSING→FAILED
    // exactly as haltFundingOnRefund would have (it never sent, so it is "unsent"). This does
    // NOT reintroduce the crash-double-transfer bug (K-1): it NEVER resets PROCESSING→PENDING
    // and NO send has occurred yet. The irreducible re-read→network sub-gap (a refund landing
    // DURING createTransfer) is the owner's accepted post-send alert-only residual, caught by
    // the definite-not-created re-check below.
    const preSend = await prisma.$transaction(
      async (tx) => {
        await acquirePayCycleFundingLock(tx, row.payCycleFundingId);
        const freshFunding = await tx.payCycleFunding.findUnique({
          where: { id: row.payCycleFundingId },
          select: { status: true },
        });
        if (freshFunding?.status !== "FUNDS_AVAILABLE") {
          // O-7e: the funding is no longer sendable — but distinguish DISPUTED (chargeback pending)
          // from REFUNDED so a disputed funding is not mislabeled "refunded" (the debit was
          // disputed, not clawed back). Both terminalize the durably-claimed row FAILED (never
          // sent → "unsent"); only the reason (and the alert below) differs.
          const fundingDisputed = freshFunding?.status === "DISPUTED";
          await tx.payoutTransfer.updateMany({
            where: {
              id: row.id,
              transferStatus: "PROCESSING",
              stripeTransferId: null,
            },
            data: {
              transferStatus: "FAILED",
              failureReason: fundingDisputed
                ? FUNDING_DISPUTED_TRANSFER_REASON
                : FUNDING_REFUNDED_TRANSFER_REASON,
            },
          });
          return {
            kind: "skip" as const,
            fundingStatus: freshFunding?.status ?? null,
          };
        }
        // N-2 [run-8 #4]: EXTEND the M-4 CONNECT+CLOSED route assert (which M-4 added to the
        // FUND job only, deliberately skipping the transfer job) to the TRANSFER execution
        // boundary. Under the SAME final funding lock, DURABLY re-read the cycle's route +
        // status (NOT the stale in-memory `row` copy from the job-start scan) and FAIL CLOSED
        // unless it is CONNECT+CLOSED. A PayoutTransfer/PayCycleFunding row exists only for a
        // CONNECT-routed cycle, so a transfer whose cycle is Wise / null-route / manual /
        // reopened (non-CLOSED) is an invariant violation (a stale/mis-created/reopened row) —
        // never send it over Stripe. Terminalize the durably-claimed row PROCESSING→FAILED (it
        // never sent, so it is "unsent"), mirroring the refund-skip above; alert AFTER the tx.
        // Strictly-stronger: transparent to a correct CONNECT+CLOSED cycle (the only reachable
        // case today) — it can only WITHHOLD a send, never enable one. It NEVER resets
        // PROCESSING→PENDING and no send has occurred, so it does not reintroduce the K-1
        // crash-double-transfer hazard.
        const freshCycle = await tx.payCycle.findUnique({
          where: { id: row.payCycleId },
          select: { status: true, payoutRoute: true },
        });
        // Per-creator rails: a MIXED cycle's Connect-lane transfers send exactly
        // like a pure CONNECT cycle's; every other value still fails closed.
        if (
          (freshCycle?.payoutRoute !== "CONNECT" &&
            freshCycle?.payoutRoute !== "MIXED") ||
          freshCycle?.status !== "CLOSED"
        ) {
          await tx.payoutTransfer.updateMany({
            where: {
              id: row.id,
              transferStatus: "PROCESSING",
              stripeTransferId: null,
            },
            data: {
              transferStatus: "FAILED",
              failureReason: TRANSFER_ROUTE_MISMATCH_REASON,
            },
          });
          return {
            kind: "route_mismatch" as const,
            route: freshCycle?.payoutRoute ?? null,
            status: freshCycle?.status ?? null,
          };
        }
        return { kind: "send" as const };
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
    if (preSend.kind === "skip") {
      // The send was skipped (no transfer created this tick); the row is terminalized FAILED.
      // O-7e: a DISPUTED funding halted at the send boundary is surfaced distinctly (a creator was
      // about to be paid but was blocked by a pending chargeback) so it is not silently skipped. A
      // refund is already alerted at refund time (haltFundingOnRefund), so that path stays quiet.
      if (preSend.fundingStatus === "DISPUTED") {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_CONNECT_FUNDING_DISPUTED,
          message: `Connect transfer for creator ${row.userId} in pay cycle ${row.payCycleId} was HALTED at the send boundary because its funding is DISPUTED (chargeback pending) — the row was terminalized FAILED and NO Stripe transfer was created. The creator resumes only if the dispute is won; reconcile by hand.`,
          entityType: "payoutTransfer",
          entityId: row.id,
          context: {
            payCycleId: row.payCycleId,
            creatorId: row.userId,
            fundingStatus: preSend.fundingStatus,
            haltedDisputed: true,
          },
        });
      }
      skipped += 1;
      continue;
    }
    if (preSend.kind === "route_mismatch") {
      // N-2: the durably-claimed row's cycle is not CONNECT+CLOSED at the send boundary — the
      // row was terminalized FAILED inside the lock above (no transfer created). Surface the
      // invariant violation for manual reconciliation (mirrors the M-4 fund-job alert + the
      // L-3 strand taxonomy). Alert OUTSIDE the tx (recordAlert uses the module client).
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Connect transfer for creator ${row.userId} in pay cycle ${row.payCycleId} was REFUSED at the execution boundary: the cycle's durable payoutRoute is ${preSend.route ?? "NULL"} (status ${preSend.status ?? "unknown"}), not CONNECT+CLOSED. A PayoutTransfer row exists only for a CONNECT cycle, so this is an invariant violation (a stale/mis-created/reopened cycle) — the row was terminalized FAILED and NO Stripe transfer was created. Reconcile by hand.`,
        entityType: "payoutTransfer",
        entityId: row.id,
        context: {
          payCycleId: row.payCycleId,
          creatorId: row.userId,
          payoutRoute: preSend.route,
          status: preSend.status,
          routeMismatch: true,
        },
      });
      skipped += 1;
      continue;
    }

    // P-4 (kill-switch FINAL gate): the enabled() check at the top of this row's turn (before
    // TX1's durable claim and TX2's pre-send re-read) leaves a ~30s window in which an admin
    // flipping Connect OFF mid-incident would still reach createTransfer and move money. Re-read
    // the kill switch FRESH HERE — AFTER TX2 committed, immediately before the irreversible
    // createTransfer — as the LAST gate. On OFF, NO transfer has been created yet, so it is safe
    // to REVERT the durable PROCESSING claim back to PENDING (guarded on a still-null
    // stripeTransferId, under the SAME funding lock so it serialises with a concurrent refund
    // halt) for a clean resume once re-enabled. This is NOT the post-create indeterminate case
    // (D1) where a reset could double-pay — no send has occurred. L-2 fail-CLOSED semantics are
    // inherited from enabled() (a missing SiteSettings row reads OFF). The row is counted as
    // HALTED (skipped), never FAILED — the money is untouched and the intent is preserved.
    if (!(await enabled())) {
      await prisma.$transaction(
        async (tx) => {
          await acquirePayCycleFundingLock(tx, row.payCycleFundingId);
          await tx.payoutTransfer.updateMany({
            where: {
              id: row.id,
              transferStatus: "PROCESSING",
              stripeTransferId: null,
            },
            data: { transferStatus: "PENDING", failureReason: null },
          });
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_KILLED_BY_SWITCH,
        message: `Connect transfer for creator ${row.userId} in pay cycle ${row.payCycleId} was HALTED at the final send gate: the admin Stripe Connect kill switch was flipped OFF after this row was durably claimed but before the transfer was created. The row was reverted PENDING (money untouched, nothing sent) and resumes when Connect is re-enabled.`,
        entityType: "payoutTransfer",
        entityId: row.id,
        context: {
          payCycleId: row.payCycleId,
          creatorId: row.userId,
          haltedByKillSwitch: true,
        },
      });
      skipped += 1;
      continue;
    }

    // The PROCESSING claim is now DURABLY COMMITTED and the funding lock is RELEASED. Send
    // with the SAME stable idempotencyKey, OUTSIDE any tx/lock.
    let created: Stripe.Transfer;
    try {
      created = await createTransfer({
        amountCents: row.amountCents,
        destinationAccountId: account.stripeAccountId,
        idempotencyKey: row.idempotencyKey,
        transferGroup: cycleTransferGroup(row.funding.payCycleId),
        metadata: {
          kind: "pay_cycle_payout",
          payCycleId: row.payCycleId,
          userId: row.userId,
          payoutTransferId: row.id,
        },
      });
    } catch (err) {
      const failureReason = err instanceof Error ? err.message : String(err);
      if (classifyStripeTransferCreateError(err) === "definite_not_created") {
        // Codex D1: a POSITIVE Stripe rejection means NO transfer was created, so a reset for
        // a fresh idempotency-keyed retry is safe — BUT the funding lock was released across
        // the send, so a refund may have landed meanwhile. Re-take the lock, re-read funding
        // FRESH, and ONLY reset PROCESSING→PENDING if still FUNDS_AVAILABLE (never re-arm a
        // row against clawed-back money). If a refund/dispute landed, terminalize the row to
        // FAILED exactly as haltFundingOnRefund would have — it never sent, so it is "unsent".
        await prisma.$transaction(
          async (tx) => {
            await acquirePayCycleFundingLock(tx, row.payCycleFundingId);
            const f = await tx.payCycleFunding.findUnique({
              where: { id: row.payCycleFundingId },
              select: { status: true },
            });
            if (f?.status === "FUNDS_AVAILABLE") {
              await tx.payoutTransfer.updateMany({
                where: {
                  id: row.id,
                  transferStatus: "PROCESSING",
                  stripeTransferId: null,
                },
                data: { transferStatus: "PENDING", failureReason },
              });
            } else {
              // P-8 (O-7e): the funding is no longer sendable — distinguish DISPUTED (chargeback
              // pending) from REFUNDED so a disputed funding is not mislabeled "refunded" (the
              // debit was disputed, not clawed back), applying the SAME split the preSend path
              // uses. Both terminalize the durably-claimed row FAILED (it never sent → "unsent");
              // only the reason differs.
              const fundingDisputed = f?.status === "DISPUTED";
              await tx.payoutTransfer.updateMany({
                where: {
                  id: row.id,
                  transferStatus: "PROCESSING",
                  stripeTransferId: null,
                },
                data: {
                  transferStatus: "FAILED",
                  failureReason: fundingDisputed
                    ? FUNDING_DISPUTED_TRANSFER_REASON
                    : FUNDING_REFUNDED_TRANSFER_REASON,
                },
              });
            }
          },
          { timeout: 15_000, maxWait: 5_000 },
        );
        throw err;
      }
      // Indeterminate (network error / timeout / 5xx after the request left): the transfer
      // MAY have been created. The row is ALREADY committed PROCESSING/null — LEAVE it there
      // (never reset to PENDING) so recoverStalledTransfers is the ONLY path back, adopting it
      // by transfer_group/metadata. Annotate the reason (no tx to roll back) and surface it.
      await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PROCESSING", stripeTransferId: null },
        data: {
          failureReason: `Indeterminate transfer result — HELD in PROCESSING for search-based reconciliation (never blind-retried): ${failureReason}`,
        },
      });
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Transfer for creator ${row.userId} in pay cycle ${row.payCycleId} hit an INDETERMINATE Stripe error — the transfer may or may not have been created. Held in PROCESSING (NOT requeued) so recoverStalledTransfers reconciles it against Stripe by transfer_group. ${failureReason}`,
        entityType: "payoutTransfer",
        entityId: row.id,
        context: {
          payCycleId: row.payCycleId,
          creatorId: row.userId,
          indeterminate: true,
        },
      });
      throw err;
    }

    // Sent: the row is durably committed PROCESSING (the lock is released), so a concurrent
    // refund can no longer treat it as unsent. Record TRANSFERRED — on a recording failure
    // the row is LEFT PROCESSING for recoverStalledTransfers (never reset to PENDING),
    // preserving the D1 no-double-transfer invariant.
    try {
      await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PROCESSING" },
        data: {
          stripeTransferId: created.id,
          transferStatus: "TRANSFERRED",
          payoutStatus: "IN_TRANSIT",
          failureReason: null,
        },
      });
      updated += 1;
    } catch (err) {
      // Codex D1: the transfer WAS created (we hold created.id) but recording it failed.
      // NEVER reset to PENDING — recoverStalledTransfers adopts it by search. Leave
      // PROCESSING/null and surface the divergence.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Transfer ${created.id} for creator ${row.userId} in pay cycle ${row.payCycleId} was CREATED but recording it failed — left PROCESSING for recoverStalledTransfers to adopt (NEVER requeued). ${err instanceof Error ? err.message : String(err)}`,
        entityType: "payoutTransfer",
        entityId: row.id,
        context: {
          payCycleId: row.payCycleId,
          creatorId: row.userId,
          stripeTransferId: created.id,
        },
      });
    }
  }

  return {
    scanned: rows.length + recovered,
    updated: updated + recovered,
    skipped,
  };
}

/**
 * Q3 (fix-round Q) — SHARED reversal-terminalization core used by BOTH the transfer.reversed
 * webhook path (handlePayoutTransferEvent) AND stalled-transfer recovery (recoverStalledTransfers).
 * It terminalizes the transfer to REVERSED / payoutStatus FAILED (via the caller's guarded CAS
 * WHERE) AND couples the STRIPE_CONNECT sentinel Payment → FAILED in ONE tx. The pre-Q recovery
 * path updated ONLY the transfer, leaving the sentinel Payment stuck PENDING/APPROVED — settlement
 * (which only touches TRANSFERRED rows) could never repair it and the manual lanes still saw the
 * creator Connect-managed. Routing BOTH paths through this helper closes that gap.
 *
 * The caller supplies the transfer CAS `transferWhere` (the webhook's monotonic partial-vs-full
 * guard, or recovery's PROCESSING/null claim) and `transferData`, so each path keeps its EXACT CAS
 * semantics. The Payment coupling scope comes from `affected` (pre-read for the webhook; the single
 * recovered row for recovery); the source set INCLUDES CONFIRMED so a reversal winning AFTER a
 * payout.paid settled the sentinel re-fails it, and FAILED is terminal so a later stale payout.paid
 * can never re-confirm it. Idempotent on redelivery. Callers fire their own entity-scoped alerts
 * AFTER this resolves (i.e. AFTER commit), preserving each path's distinct alert wording and the
 * "no slow alert widens the transfer↔sentinel divergence window" property.
 */
async function terminalizeReversedTransfer(params: {
  transferWhere: Prisma.PayoutTransferWhereInput;
  transferData: Prisma.PayoutTransferUpdateManyMutationInput;
  couplingReason: string;
  affected: ReadonlyArray<{ payCycleId: string; userId: string }>;
}): Promise<{ count: number }> {
  return prisma.$transaction(
    async (tx) => {
      const transferResult = await tx.payoutTransfer.updateMany({
        where: params.transferWhere,
        data: params.transferData,
      });
      // R1 (fix-round R): the guarded transfer CAS is the SOLE authority for whether THIS call
      // won the reversal. If it matched 0 rows, a concurrent webhook / newer payout already
      // terminalized this transfer (and may have CONFIRMED the sentinel via a settlement that
      // committed while this path was doing slow Stripe pagination). Coupling the Payment here off
      // the pre-read `affected` — which is stale — would silently re-write a CONFIRMED sentinel →
      // FAILED that this call never actually earned. So couple the Payment ONLY when the transfer
      // CAS won: on a lost race, return the {count:0} shape WITHOUT any Payment write. Every caller
      // gates its post-commit reversal alert on this count (`done.count > 0` / `result.count > 0`),
      // so a lost race also emits no alert — a lost race is a correct silent no-op, not a divergence.
      if (transferResult.count === 0) {
        return transferResult;
      }
      const cycleIds = [...new Set(params.affected.map((a) => a.payCycleId))];
      const creatorIds = [...new Set(params.affected.map((a) => a.userId))];
      if (cycleIds.length > 0) {
        await tx.payment.updateMany({
          where: {
            payCycleId: { in: cycleIds },
            creatorId: { in: creatorIds },
            provider: CONNECT_PAYMENT_PROVIDER,
            status: { in: ["PENDING", "APPROVED", "SENT", "CONFIRMED"] },
          },
          data: {
            status: "FAILED",
            confirmedAt: null,
            failureReason: params.couplingReason,
          },
        });
      }
      return transferResult;
    },
    { timeout: 30_000, maxWait: 8_000 },
  );
}

export async function handlePayoutTransferEvent(
  transfer: Stripe.Transfer,
  eventType: "transfer.created" | "transfer.reversed" | "transfer.updated",
): Promise<{ count: number }> {
  // F4: NOT toggle-gated — passive lifecycle bookkeeping for a transfer already
  // in flight (e.g. transfer.reversed). The kill switch must not drop the reversal
  // of money that already left the platform; gating here would leave a reversed
  // transfer permanently recorded as paid/in-transit (the webhook 200-acks it).
  const metadataTransferId = transfer.metadata?.payoutTransferId;
  const payCycleId = transfer.metadata?.payCycleId;
  const userId = transfer.metadata?.userId;
  const where =
    metadataTransferId != null
      ? { id: metadataTransferId }
      : transfer.id
        ? { stripeTransferId: transfer.id }
        : payCycleId && userId
          ? { payCycleId, userId }
          : null;
  if (!where) return { count: 0 };

  // O-4: a `transfer.reversed` event fires for BOTH a FULL and a PARTIAL reversal. Stripe sets
  // `transfer.reversed=true` and `amount_reversed==amount` only on a FULL reversal; a PARTIAL
  // reversal leaves `reversed=false` with `0 < amount_reversed < amount`. The pre-O-4 code keyed
  // solely off the event TYPE, so it terminalized the WHOLE row and alerted the row's ENTIRE
  // amount for a partial reversal too. Split them: an ambiguous/stale snapshot (event says
  // reversed but amount_reversed==0) defaults to the FULL terminal path (strictly-safer —
  // terminalizing can only PREVENT a hidden "fully paid", never enable a send).
  const eventSaysReversed =
    eventType === "transfer.reversed" || transfer.reversed === true;
  const transferAmount =
    typeof transfer.amount === "number" ? transfer.amount : null;
  const amountReversed =
    typeof transfer.amount_reversed === "number" ? transfer.amount_reversed : 0;
  const partiallyReversed =
    eventSaysReversed &&
    transfer.reversed !== true &&
    transferAmount != null &&
    amountReversed > 0 &&
    amountReversed < transferAmount;

  // Codex G11(c) + F-P2: a reversal flips creator money-state (→ REVERSED / payoutStatus FAILED)
  // AND must couple the sentinel Payment (a reversal winning AFTER settlement — the transfer was
  // already CONFIRMED-sentinel by a prior payout.paid — must leave the sentinel FAILED, not
  // CONFIRMED). Read the affected rows FIRST (for the alert payloads + the coupling scope), do
  // BOTH writes atomically in ONE tx, and fire the awaited alerts AFTER the commit so a slow
  // alert can never widen the window in which transfer + sentinel diverge.
  if (eventSaysReversed) {
    const affected = await prisma.payoutTransfer.findMany({
      where,
      select: { id: true, payCycleId: true, userId: true, amountCents: true },
    });

    const reversalReason = partiallyReversed
      ? TRANSFER_PARTIALLY_REVERSED_REASON
      : TRANSFER_FULLY_REVERSED_REASON;

    // F-P2 + Q3 (fix-round Q): transfer terminalization + sentinel coupling in ONE tx via the
    // SHARED terminalizeReversedTransfer helper (also used by stalled-transfer recovery). The
    // updateMany-CAS on transferStatus is the row-lock ordering (mirrors the O-6 / settlement
    // idiom): whichever of settlement and reversal commits SECOND still leaves transfer + sentinel
    // coupled — a reversal committing after a settlement CONFIRMED the sentinel re-fails it
    // (CONFIRMED is in the coupling source set); a settlement committing after a reversal matches 0
    // rows (the transfer is already REVERSED, not TRANSFERRED) so it can never re-confirm the
    // sentinel. P-7 MONOTONIC-reason semantics are preserved EXACTLY: the PARTIAL write excludes an
    // already-FULL-reversed row (NOT guard) so a delayed partial can't downgrade the full reason;
    // the FULL write carries no guard and ALWAYS wins.
    const result = await terminalizeReversedTransfer({
      transferWhere: partiallyReversed
        ? { ...where, NOT: { failureReason: TRANSFER_FULLY_REVERSED_REASON } }
        : where,
      transferData: {
        stripeTransferId: transfer.id,
        transferStatus: "REVERSED",
        payoutStatus: "FAILED",
        failureReason: partiallyReversed
          ? TRANSFER_PARTIALLY_REVERSED_REASON
          : TRANSFER_FULLY_REVERSED_REASON,
      },
      couplingReason: reversalReason,
      affected,
    });

    // Alerts AFTER commit (F-P2): the state is durable, so a slow alert cannot widen the
    // divergence window. Entity-scoped per transfer, so webhook redelivery dedupes.
    // R1 (fix-round R): alert ONLY when the transfer CAS actually won (result.count > 0). A
    // partial reversal whose monotonic NOT-guard lost to an already-committed FULL reversal (or
    // any lost race) matched 0 rows and did NOT couple the sentinel — so it must not emit a
    // reversal/divergence alert for a terminalization it did not perform (the winner already did).
    if (result.count > 0) {
      for (const row of affected) {
        if (partiallyReversed) {
          // O-4: a PARTIAL reversal — surface the ACTUAL reversed amount as a DIVERGENCE (never the
          // row's full amount) so the un-reversed remainder is reconciled by hand.
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
            code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
            message: `Stripe transfer ${transfer.id ?? "(unknown)"} for creator ${row.userId} in pay cycle ${row.payCycleId} was PARTIALLY reversed (${amountReversed}¢ of ${transferAmount ?? row.amountCents}¢) — held OUT of settlement (marked REVERSED so no payout.paid can confirm it as fully paid) and the sentinel Payment re-FAILED; the un-reversed remainder may still be owed. Reconcile by hand.`,
            entityType: "payoutTransfer",
            entityId: row.id,
            context: {
              payoutTransferId: row.id,
              payCycleId: row.payCycleId,
              creatorId: row.userId,
              stripeTransferId: transfer.id,
              amountCents: row.amountCents,
              amountReversedCents: amountReversed,
              partialReversal: true,
            },
          });
        } else {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
            code: ALERT_CODES.STRIPE_CONNECT_TRANSFER_REVERSED,
            message: `Stripe transfer ${transfer.id ?? "(unknown)"} for creator ${row.userId} in pay cycle ${row.payCycleId} was REVERSED (amount ${row.amountCents}¢) — the payout is now REVERSED/FAILED and the sentinel Payment was re-FAILED (the creator returns to owed totals); reconcile whether the creator still needs paying.`,
            entityType: "payoutTransfer",
            entityId: row.id,
            context: {
              payoutTransferId: row.id,
              payCycleId: row.payCycleId,
              creatorId: row.userId,
              stripeTransferId: transfer.id,
              amountCents: row.amountCents,
            },
          });
        }
      }
    }

    return result;
  }

  // N-1 [run-8 #6]: transfer state is MONOTONIC at the terminal end. Stripe does NOT guarantee
  // webhook ordering, so a DELAYED (Stripe-older) transfer.created / transfer.updated can arrive
  // AFTER a transfer.reversed already recorded REVERSED/FAILED. The pre-N-1 unconditional
  // updateMany overwrote that terminal row back to a LIVE TRANSFERRED/IN_TRANSIT state — and a
  // correlated delayed payout.paid (which settles ONLY transferStatus=TRANSFERRED rows and then
  // flips the creator's sentinel Payment CONFIRMED) would HIDE the reversal. Guard the live
  // transition with a compare-and-set that REFUSES to regress a terminal row: a stale
  // created/updated on a REVERSED/FAILED transfer matches 0 rows → idempotent no-op → the row
  // STAYS terminal and the reversal wins (and the payout.paid sentinel flip, gated on TRANSFERRED,
  // can never fire for it). Transparent to a correct created→updated→paid sequence (the row is
  // never terminal in that ordering). Strictly-safer: it can only PREVENT a hidden reversal.
  //
  // O-2: the transferStatus guard alone is not enough — a bank-payout terminal (payoutStatus
  // PAID or FAILED) lives on a row that is STILL transferStatus=TRANSFERRED, so a DELAYED
  // transfer.created/updated matched it and REGRESSED payoutStatus PAID/FAILED → IN_TRANSIT while
  // nulling a failureReason that belongs to a bounced bank payout (hiding the failure / un-landing
  // a landed payout). Restrict the payoutStatus write to non-terminal bank states only
  // (UNKNOWN/IN_TRANSIT): a stale event on a PAID/FAILED row now matches 0 rows → idempotent
  // no-op → the bank-terminal state is preserved. The absent-row/terminal-transfer alert below is
  // unchanged; a payoutStatus-guard miss on a still-TRANSFERRED row is a correct silent no-op.
  const applied = await prisma.payoutTransfer.updateMany({
    where: {
      ...where,
      transferStatus: { notIn: ["REVERSED", "FAILED"] },
      payoutStatus: { in: ["UNKNOWN", "IN_TRANSIT"] },
    },
    data: {
      stripeTransferId: transfer.id,
      transferStatus: "TRANSFERRED",
      payoutStatus: "IN_TRANSIT",
      failureReason: null,
    },
  });
  if (applied.count === 0) {
    // The live transition matched nothing. If that is because the transfer is already TERMINAL
    // (REVERSED/FAILED), a stale event was correctly rejected — surface it (entity-scoped, so
    // webhook redelivery dedupes). A genuinely-absent row alerts nothing.
    const terminal = await prisma.payoutTransfer.findFirst({
      where: { ...where, transferStatus: { in: ["REVERSED", "FAILED"] } },
      select: { id: true, payCycleId: true, userId: true, transferStatus: true },
    });
    if (terminal) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `A stale ${eventType} for creator ${terminal.userId} in pay cycle ${terminal.payCycleId} was REJECTED — the transfer is already terminal ${terminal.transferStatus} (a reversal/failure won). The live transition was ignored so the reversal is not hidden; reconcile by hand if unexpected.`,
        entityType: "payoutTransfer",
        entityId: terminal.id,
        context: {
          payoutTransferId: terminal.id,
          payCycleId: terminal.payCycleId,
          creatorId: terminal.userId,
          stripeTransferId: transfer.id ?? null,
          eventType,
          rejectedStaleEvent: true,
          currentStatus: terminal.transferStatus,
        },
      });
    }
  }
  return applied;
}

/**
 * Codex D7 — the transfer ids actually included in a connected-account payout, read
 * from that payout's balance transactions (on the connected account). A connected
 * account can accumulate transfers across several payout batches (more so with
 * differing cross-border payout schedules), so a payout.paid/failed must flip ONLY
 * the transfers in THIS batch — never every TRANSFERRED row for the account.
 * See https://docs.stripe.com/api/balance_transactions/list.
 */
async function listPayoutBatchTransferIds(
  payoutId: string,
  stripeAccountId: string,
): Promise<{ ids: string[]; complete: boolean }> {
  const ids = new Set<string>();
  let startingAfter: string | undefined;
  let complete = false;
  for (let page = 0; page < 20; page++) {
    const list = await getStripe().balanceTransactions.list(
      {
        payout: payoutId,
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      },
      { stripeAccount: stripeAccountId },
    );
    for (const bt of list.data) {
      const source =
        typeof bt.source === "string" ? bt.source : bt.source?.id ?? null;
      if (source) ids.add(source);
    }
    if (!list.has_more) {
      complete = true;
      break;
    }
    startingAfter = list.data[list.data.length - 1]?.id;
  }
  // O-5: `complete` is false ONLY when the 20-page (~2000 balance-transaction) cap was hit while
  // has_more was STILL true — the batch's transfer set is then PARTIAL and the caller must NOT
  // settle it (settling a partial set silently under-settles the un-scanned transfers).
  return { ids: [...ids], complete };
}

/**
 * O-1 — map a FRESHLY-retrieved Stripe payout's status to our terminal payoutStatus. Only a
 * currently-"paid" payout confirms the creator sentinel; "failed"/"canceled" are terminal
 * failures; a still-in-flight payout ("pending"/"in_transit") is NON-terminal → no write.
 */
function mapFreshPayoutStatus(status: string): "PAID" | "FAILED" | null {
  if (status === "paid") return "PAID";
  if (status === "failed" || status === "canceled") return "FAILED";
  return null;
}

export async function handleConnectedAccountPayoutEvent(
  payout: Stripe.Payout,
  stripeAccountId: string | undefined,
  status: "PAID" | "FAILED",
  options: { payoutAlreadyFresh?: boolean } = {},
): Promise<{ count: number }> {
  // F4: NOT toggle-gated — passive lifecycle bookkeeping (a connected-account
  // payout paid/failed for money already sent). Dropping a payout.failed while OFF
  // would leave the creator recorded as paid and block the legacy fallback. Keep
  // only the structural guard: we can't route without the connected account id.
  if (!stripeAccountId) return { count: 0 };

  // O-1: Stripe does NOT guarantee payout webhook delivery order. A payout can go
  // paid → (bank bounce) → failed, and the two webhooks can arrive in EITHER order; each carries
  // an event snapshot frozen at emit time. Trusting the snapshot lets a DELAYED payout.paid
  // overwrite an authoritative FAILED (clearing the reason and confirming the sentinel). So do
  // NOT trust the snapshot: re-retrieve the payout FRESH and apply its CURRENT status — delivery
  // order becomes irrelevant (a stale PAID re-retrieves and sees FAILED). Fail closed on a
  // retrieve failure (throw → webhook 500 → Stripe redelivers). F-P1: the F6 payout-tracking
  // poll NO LONGER passes payoutAlreadyFresh — a payouts.list snapshot can be stale too (a
  // "paid" list item for a payout that has since failed), and the monotonic guard can't catch a
  // stale PAID on a still-non-terminal transfer, so the poll re-retrieves like the webhook. The
  // option remains only as an explicit escape hatch for a caller that already holds a fresh
  // payout; no live caller sets it today.
  let effectiveStatus: "PAID" | "FAILED";
  let freshPayout = payout;
  if (options.payoutAlreadyFresh) {
    effectiveStatus = status;
  } else {
    freshPayout = await getStripe().payouts.retrieve(payout.id, {
      stripeAccount: stripeAccountId,
    });
    const mapped = mapFreshPayoutStatus(freshPayout.status);
    if (mapped === null) {
      // Currently NON-terminal (pending/in_transit) — e.g. a bounced payout Stripe is
      // auto-retrying. Writing a terminal status now would record a wrong state; wait for the
      // eventual terminal event/poll. No-op (strictly-safer).
      return { count: 0 };
    }
    effectiveStatus = mapped;
  }

  // Codex D7: correlate to THIS payout's batch. List the balance transactions the
  // payout actually paid out (on the connected account) and flip only the transfers
  // whose id is a source of one of them. Fallback on listing failure: DO NOT flip
  // the whole account (the old over-broad bug) — alert so an operator maps by hand.
  let batch: { ids: string[]; complete: boolean };
  try {
    batch = await listPayoutBatchTransferIds(freshPayout.id, stripeAccountId);
  } catch (err) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `payout.${effectiveStatus.toLowerCase()} ${freshPayout.id} on account ${stripeAccountId}: could not list its balance transactions to correlate transfers — NOT flipping payout status (avoids mis-marking transfers from other batches). Reconcile by hand. ${err instanceof Error ? err.message : String(err)}`,
      entityType: "connectedPayoutAccount",
      entityId: stripeAccountId,
      context: { payoutId: freshPayout.id, stripeAccountId, status: effectiveStatus },
    });
    return { count: 0 };
  }

  // O-5: an INCOMPLETE correlation scan (20-page cap hit with more pages remaining) is NOT a
  // trustworthy batch set. Settling the partial set would flip only SOME of the payout's transfers
  // (and confirm only some sentinels), silently under-settling the rest. Mirror the M-2
  // incomplete-scan refusal: apply ZERO settlement writes + a divergence alert. The F6 payout-
  // tracking poll re-drives the same settlement next tick.
  if (!batch.complete) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `payout.${effectiveStatus.toLowerCase()} ${freshPayout.id} on account ${stripeAccountId}: the balance-transaction correlation scan hit the 20-page (~2000-transaction) cap with more pages remaining — the batch's transfer set is INCOMPLETE, so NO settlement was applied (avoids silently under-settling the un-scanned transfers). Reconcile by hand.`,
      entityType: "connectedPayoutAccount",
      entityId: stripeAccountId,
      context: {
        payoutId: freshPayout.id,
        stripeAccountId,
        status: effectiveStatus,
        scanIncomplete: true,
      },
    });
    return { count: 0 };
  }

  const batchTransferIds = batch.ids;
  if (batchTransferIds.length === 0) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `payout.${effectiveStatus.toLowerCase()} ${freshPayout.id} on account ${stripeAccountId}: no transfer-sourced balance transactions found in the payout batch — nothing correlated. Verify by hand if creators expected this payout.`,
      entityType: "connectedPayoutAccount",
      entityId: stripeAccountId,
      context: { payoutId: freshPayout.id, stripeAccountId, status: effectiveStatus },
    });
    return { count: 0 };
  }

  // F-P1: this payout's identity + Stripe emit-order key, persisted on every terminal write so
  // settlement is MONOTONIC and direction-aware. stripePayoutId distinguishes "same payout"
  // (FAILED dominates a stale/duplicate PAID; a paid→failed BOUNCE flips PAID→FAILED) from a
  // "newer payout" (which MAY settle a previously-FAILED transfer). eventCreated is the payout's
  // Stripe `created` (unix seconds) — the cross-payout freshness key (a strictly-newer payout wins).
  //
  // Q1 (fix-round Q): Stripe ALWAYS sets `created`. The pre-Q code substituted Date.now() when it
  // was missing, which makes THIS payout spuriously "newest" and lets it clobber a genuinely-newer
  // terminal row. A payout with no `created` is UNORDERABLE against existing provenance → REFUSE to
  // settle and alert for manual reconciliation (never guess a money-ordering key).
  if (typeof freshPayout.created !== "number") {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `payout.${effectiveStatus.toLowerCase()} ${freshPayout.id} on account ${stripeAccountId} is missing its Stripe \`created\` timestamp — the sole cross-payout settlement ordering key. Refusing to settle (a substituted clock could clobber a newer payout's terminal state); reconcile by hand.`,
      entityType: "connectedPayoutAccount",
      entityId: stripeAccountId,
      context: {
        payoutId: freshPayout.id,
        stripeAccountId,
        status: effectiveStatus,
        missingEventCreated: true,
      },
    });
    return { count: 0 };
  }
  const payoutId = freshPayout.id;
  const eventCreated = freshPayout.created;
  const now = new Date();

  const batchBase = {
    transferStatus: "TRANSFERRED" as const,
    stripeTransferId: { in: batchTransferIds },
    user: { connectedPayoutAccount: { stripeAccountId } },
  };

  // Q1: a DIFFERENT payout id whose stored terminal is STRICTLY older than this payout — the ONLY
  // cross-payout advance auto-applied. Strict `<` (was `<=`): Stripe `created` is SECOND-precision,
  // so two DIFFERENT payout ids sharing the same `created` second are NOT orderable and must not
  // clobber each other — they are routed to the reconciliation pre-scan below instead. Prisma's
  // `not` on a nullable column drops NULL rows, and `{ lt }` excludes a NULL eventCreated, so a
  // NULL-provenance (legacy/migrated) terminal row is EXCLUDED here — never auto-accepted; it too
  // goes to reconciliation. This REPLACES the pre-Q differentPayout(null-inclusive) +
  // storedOlderOrUnset(lte, null-inclusive) guard that auto-accepted ANY different/legacy payout.
  const differentPayoutStrictlyOlder: Prisma.PayoutTransferWhereInput = {
    AND: [
      { stripePayoutId: { not: payoutId } },
      { eventCreated: { lt: eventCreated } },
    ],
  };
  const nonTerminal: Prisma.PayoutTransferWhereInput = {
    payoutStatus: { in: ["UNKNOWN", "IN_TRANSIT"] },
  };

  // F-P1 monotonic, direction-aware CAS — REPLACES the old direction-BLIND
  // `payoutStatus: { not: effectiveStatus }` (which let a stale PAID overwrite a FAILED and a
  // stale FAILED overwrite a PAID, last-writer-wins in either direction). FAILED DOMINATES a
  // stale/duplicate PAID for the SAME payout; a paid→failed BOUNCE (same payout) flips
  // PAID→FAILED; a NEWER (different) payout may settle a previously-FAILED transfer; an
  // older/stale snapshot matches 0 rows → idempotent no-op → state never regresses.
  const transitionWhere: Prisma.PayoutTransferWhereInput =
    effectiveStatus === "PAID"
      ? {
          ...batchBase,
          OR: [
            nonTerminal,
            // Q1: a STRICTLY-NEWER DIFFERENT payout paid → settle even a previously-FAILED transfer.
            differentPayoutStrictlyOlder,
          ],
        }
      : {
          ...batchBase,
          OR: [
            nonTerminal,
            // paid→failed BOUNCE for the SAME payout — FAILED dominates the PAID it just wrote.
            { AND: [{ stripePayoutId: payoutId }, { payoutStatus: "PAID" }] },
            // Q1: a STRICTLY-NEWER DIFFERENT payout failed.
            differentPayoutStrictlyOlder,
          ],
        };

  const failureReason =
    freshPayout.failure_message ??
    freshPayout.failure_code ??
    "Stripe payout failed";

  // Q1 reconciliation scan: terminal rows in THIS batch that a DIFFERENT payout cannot safely
  // order against, so they are EXCLUDED from the flip above (differentPayoutStrictlyOlder admits
  // only a strictly-older, non-null-provenance different payout) and are surfaced for an operator
  // instead of being silently clobbered or silently auto-accepted. Two classes:
  //   (a) NULL provenance — a legacy/migrated terminal row (no stripePayoutId, or no eventCreated):
  //       do NOT auto-accept a different payout onto it.
  //   (b) equal-`created`-second collision — a DIFFERENT payout id whose stored eventCreated ==
  //       this payout's `created` (Stripe second-precision → unorderable).
  // A SAME-payout redelivery (stripePayoutId == payoutId) is NOT a candidate (handled normally by
  // the flip).
  //
  // R2 (fix-round R): this scan now runs INSIDE the settlement tx AFTER the flip CAS, not before
  // it. The pre-R pre-scan missed the live race: two equal-second DIFFERENT-payout events on a
  // still-NON-terminal row both pre-scan EMPTY (the row isn't yet PAID/FAILED), one wins the flip,
  // and the LOSER — whose strict-`<` CAS correctly matches 0 rows — held its stale empty pre-scan
  // and emitted NO operator alert for the unorderable collision the winner just created. Running
  // the SAME query post-CAS inside the tx fixes observability without changing any write: the
  // winner's own freshly-stamped rows carry stripePayoutId == payoutId so they are excluded (the
  // winner still alerts nothing), while the loser now reads the winner's committed equal-second
  // terminal stamp and surfaces the collision. Alerted AFTER the tx commits (durable state; a slow
  // alert can't widen any window).
  const reconciliationWhere: Prisma.PayoutTransferWhereInput = {
    ...batchBase,
    payoutStatus: { in: ["PAID", "FAILED"] },
    OR: [
      { stripePayoutId: null },
      { AND: [{ stripePayoutId: { not: payoutId } }, { eventCreated: null }] },
      { AND: [{ stripePayoutId: { not: payoutId } }, { eventCreated: eventCreated }] },
    ],
  };

  // F-P3: replace the O-6 per-row N+1 interactive tx with a BATCHED settlement — ONE guarded
  // updateMany over the whole correlated set (≤ ~2000 ids, indexed on stripeTransferId), ONE
  // re-read to derive the ACTUALLY-settled rows (a row concurrently REVERSED since the flip is
  // transferStatus!=TRANSFERRED → excluded, preserving the O-6 "confirm only what changed"
  // invariant WITHOUT a per-row loop), and ONE batched sentinel Payment coupling. The whole
  // batch is a single connected account = a single creator (ConnectedPayoutAccount.userId and
  // stripeAccountId are both @unique), so the coupling is one updateMany keyed by that creator +
  // the settled cycle ids. Bounded {timeout, maxWait}: THREE set-based statements over ≤2000
  // indexed rows with NO per-row awaits — 30s is deep headroom over the measured set-op cost;
  // 8s to acquire a pooled connection under load (sized like closePayCycle's 30s/5s roster tx).
  const { result, reconciliationCandidates } = await prisma.$transaction(
    async (tx) => {
      const flip = await tx.payoutTransfer.updateMany({
        where: transitionWhere,
        data:
          effectiveStatus === "PAID"
            ? {
                payoutStatus: "PAID",
                stripePayoutId: payoutId,
                eventCreated,
                payoutStatusUpdatedAt: now,
                failureReason: null,
              }
            : {
                payoutStatus: "FAILED",
                stripePayoutId: payoutId,
                eventCreated,
                payoutStatusUpdatedAt: now,
                failureReason,
              },
      });

      // Re-derive the rows now bearing THIS payout's terminal stamp (the flip's own writes plus
      // any idempotent redelivery of the same payout). A row REVERSED since the flip committed is
      // transferStatus!=TRANSFERRED and is excluded → its sentinel is never (wrongly) coupled.
      const settled = await tx.payoutTransfer.findMany({
        where: { ...batchBase, payoutStatus: effectiveStatus, stripePayoutId: payoutId },
        select: { payCycleId: true, userId: true },
      });
      const cycleIds = [...new Set(settled.map((s) => s.payCycleId))];
      const creatorIds = [...new Set(settled.map((s) => s.userId))];

      if (cycleIds.length > 0) {
        if (effectiveStatus === "PAID") {
          // D8: a settled payout is "money landed in the creator's bank" — CONFIRM the
          // STRIPE_CONNECT sentinel so it drops out of totalOwed and the payments page stops
          // offering Pay Now. Source states EXCLUDE FAILED, so a payout-FAILED sentinel is never
          // re-confirmed by a late stale PAID (brief #3 Payment monotonicity).
          await tx.payment.updateMany({
            where: {
              payCycleId: { in: cycleIds },
              creatorId: { in: creatorIds },
              provider: CONNECT_PAYMENT_PROVIDER,
              status: { in: ["PENDING", "APPROVED", "SENT"] },
            },
            data: { status: "CONFIRMED", confirmedAt: now },
          });
        } else {
          // Brief #3 SENTINEL COUPLING (pending-owner-ratification): a payout FAILURE couples the
          // sentinel Payment to FAILED in the SAME tx — CONFIRMED→FAILED (a paid→failed bounce),
          // confirmedAt cleared, failureReason set — so the creator RETURNS to owed totals
          // instead of silently staying CONFIRMED against money that bounced (the F-P1 defect).
          // CONFIRMED is in the source set precisely to catch the bounce; FAILED is terminal, so
          // a late stale PAID (which confirms only PENDING/APPROVED/SENT) can never overwrite it.
          await tx.payment.updateMany({
            where: {
              payCycleId: { in: cycleIds },
              creatorId: { in: creatorIds },
              provider: CONNECT_PAYMENT_PROVIDER,
              status: { in: ["PENDING", "APPROVED", "SENT", "CONFIRMED"] },
            },
            data: { status: "FAILED", confirmedAt: null, failureReason },
          });
        }
      }

      // R2 (fix-round R): re-run the unorderable-terminal-row scan POST-CAS inside this tx so the
      // race LOSER (flip.count === 0, its equal-second strict-`<` CAS lost) reads the winner's now-
      // committed terminal stamp and surfaces the collision. The winner's own rows are excluded
      // (they bear stripePayoutId == payoutId), so the winner still alerts nothing. Returned for the
      // post-commit alert emission below.
      const reconciliationCandidates = await tx.payoutTransfer.findMany({
        where: reconciliationWhere,
        select: {
          id: true,
          payCycleId: true,
          userId: true,
          stripePayoutId: true,
          eventCreated: true,
          payoutStatus: true,
        },
      });

      return { result: { count: flip.count }, reconciliationCandidates };
    },
    { timeout: 30_000, maxWait: 8_000 },
  );

  // Q1: surface the unorderable terminal rows AFTER the settlement commit (the durable state is
  // final; a slow alert cannot widen any window). Entity-scoped per transfer, so webhook/poll
  // redelivery dedupes.
  for (const cand of reconciliationCandidates) {
    const nullProvenance =
      cand.stripePayoutId == null || cand.eventCreated == null;
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
      message: `payout.${effectiveStatus.toLowerCase()} ${payoutId} (created ${eventCreated}) on account ${stripeAccountId} could not be safely ordered against creator ${cand.userId}'s existing terminal payout state in pay cycle ${cand.payCycleId} (stored payout ${cand.stripePayoutId ?? "NULL(legacy)"}, created ${cand.eventCreated ?? "NULL"}, status ${cand.payoutStatus}). ${nullProvenance ? "The stored row has NULL provenance (legacy/migrated) and was NOT auto-accepted." : "Two DIFFERENT payout ids share the same second-precision `created` — unorderable."} This row was NOT settled by this payout; reconcile by hand.`,
      entityType: "payoutTransfer",
      entityId: cand.id,
      context: {
        payoutTransferId: cand.id,
        payCycleId: cand.payCycleId,
        creatorId: cand.userId,
        incomingPayoutId: payoutId,
        incomingEventCreated: eventCreated,
        storedPayoutId: cand.stripePayoutId,
        storedEventCreated: cand.eventCreated,
        storedPayoutStatus: cand.payoutStatus,
        status: effectiveStatus,
        reconciliationRequired: true,
        nullProvenance,
      },
    });
  }

  return result;
}

/**
 * Codex F5(b) — auto-retry a POST-DEBIT ineligible transfer when the creator's
 * connected account becomes READY again. Called from the account.updated webhook.
 *
 * At transfer time a funded creator whose account was not READY is flipped
 * PENDING→INELIGIBLE (the brand's funds were already collected). Their Payment
 * stays sentinel-locked STRIPE_CONNECT (post-debit), so no legacy lane can pay
 * them. When the account later reports READY, re-arm those transfers back to
 * PENDING so the next transfer tick pays them via Connect — no operator action.
 *
 * NOT toggle-gated (passive: only flips a transfer back to PENDING; the actual
 * send is the toggle-gated transfer job). Precisely scoped to avoid ANY double-pay:
 *   - transferStatus INELIGIBLE, amountCents > 0 (never re-arm a zero-after-fees flip),
 *   - funding FUNDS_AVAILABLE (POST-debit only — money is collected and waiting), AND
 *   - the creator's Payment is STILL Connect-sentinel-locked. That last check is
 *     load-bearing: a PREP-time-ineligible creator's Payment was already unlocked
 *     to the legacy lane, so re-arming them would open BOTH lanes = double-pay.
 */
export async function rearmIneligibleTransfersOnAccountReady(
  account: StripeAccountForPayout,
): Promise<{ rearmed: number }> {
  // Codex B4: Stripe does NOT guarantee account.updated event ordering. The
  // `account` object on THIS webhook may be STALE — a late-delivered older event
  // can report READY after the account has actually regressed, or after we've
  // deliberately released the cycle to legacy. Re-arming funded transfers off a
  // stale READY would reopen the Connect lane on an account that can no longer
  // receive transfers, or re-open a cycle already paid by legacy = double-pay risk.
  // So re-derive readiness from a FRESH authoritative read (accounts.retrieve live),
  // never from the event payload. Fail SAFE: if the fresh read is unavailable or is
  // not READY, re-arm nothing.
  let liveAccount: StripeAccountForPayout;
  try {
    liveAccount = await getStripe().accounts.retrieve(account.id);
  } catch (err) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      code: ALERT_CODES.STRIPE_PAYOUT_ACCOUNT_INELIGIBLE,
      message: `Could not fetch live Stripe account ${account.id} to confirm READY before re-arming funded transfers — skipping re-arm this tick (fail-safe). ${err instanceof Error ? err.message : String(err)}`,
      context: { stripeAccountId: account.id },
    });
    return { rearmed: 0 };
  }
  if (deriveConnectedPayoutStatus(liveAccount) !== "READY") {
    return { rearmed: 0 };
  }

  // Codex D4: persist the FRESH live snapshot so the DB mirror agrees with the READY
  // we're about to act on. Otherwise a stale account.updated persisted just before
  // this would leave the DB showing RESTRICTED, and the next transfer tick (which
  // reads the DB) would flip the re-armed transfer straight back to INELIGIBLE. The
  // retrieval time is the monotonic timestamp — it supersedes any already-delivered
  // event and yields to genuinely-newer ones.
  await syncConnectedPayoutAccountFromStripe(liveAccount, new Date());

  const candidates = await prisma.payoutTransfer.findMany({
    where: {
      transferStatus: "INELIGIBLE",
      // Codex B2: ONLY re-arm transfers flipped INELIGIBLE because the account was
      // NOT READY at transfer time. Every other INELIGIBLE producer is ineligible
      // for a reason account-readiness does NOT resolve and must never be reopened
      // by an account.updated READY: below-min and zero-after-fees flips, the
      // "no longer in pay cycle" cancel, the #118 divergence HOLDs (funded +
      // sentinel-locked but held for a plan mismatch), and the pre-debit release.
      // failureReason is the exact discriminator — the not-READY flip (both prep
      // time and transfer time) is the ONLY producer that writes this constant.
      failureReason: TRANSFER_NOT_READY_REASON,
      amountCents: { gt: 0 },
      funding: { status: "FUNDS_AVAILABLE" },
      user: { connectedPayoutAccount: { stripeAccountId: account.id } },
    },
    select: { id: true, payCycleId: true, userId: true, amountCents: true },
  });

  let rearmed = 0;
  for (const t of candidates) {
    // Only re-arm when the Payment is STILL Connect-sentinel-locked — this proves
    // the creator was ELIGIBLE at prep (Payment kept STRIPE_CONNECT) and only lost
    // READY at transfer time. A prep-time-ineligible creator's Payment was already
    // unlocked to the legacy lane; re-arming that would open BOTH lanes = double-pay.
    const locked = await prisma.payment.findFirst({
      where: {
        payCycleId: t.payCycleId,
        creatorId: t.userId,
        provider: CONNECT_PAYMENT_PROVIDER,
        status: { in: ["PENDING", "APPROVED"] },
      },
      select: { id: true },
    });
    if (!locked) continue;

    const flip = await prisma.payoutTransfer.updateMany({
      where: { id: t.id, transferStatus: "INELIGIBLE" },
      data: { transferStatus: "PENDING", failureReason: null },
    });
    if (flip.count > 0) {
      rearmed += flip.count;
      await recordAlert({
        severity: "INFO",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_TRANSFER_REARMED,
        message: `Creator ${t.userId} in pay cycle ${t.payCycleId} became READY again — re-armed their funded transfer (${t.amountCents}¢) from INELIGIBLE to PENDING; the next transfer tick will pay them via Connect.`,
        entityType: "payoutTransfer",
        entityId: t.id,
        context: {
          payCycleId: t.payCycleId,
          creatorId: t.userId,
          amountCents: t.amountCents,
        },
      });
    }
  }
  return { rearmed };
}

export interface StrandRecoveryResult {
  scanned: number;
  reprepared: number;
  alerted: number;
}

/**
 * CONCERN-A backstop — recover a cycle stranded by a process CRASH (SIGKILL, OOM,
 * deploy restart) in the window between closePayCycle's close-tx COMMIT and its
 * post-commit prep. The try/catch in closePayCycle cannot catch a crash, so
 * without this sweep the sentinel pre-stamp makes a crash STRICTLY WORSE than
 * before the diff: the cycle is CLOSED, its Payment rows are sentinel-stamped
 * STRIPE_CONNECT (legacy PayPal/Wise can't claim them), and prep never committed
 * so NO PayCycleFunding / PayoutTransfer rows exist (Connect can't pay either) —
 * the whole cycle is unpayable by either lane, silently.
 *
 * STRAND PREDICATE (precise, to avoid ANY double-pay):
 *   status=CLOSED
 *   AND ≥1 Payment row provider=STRIPE_CONNECT and still-payable (PENDING/APPROVED)
 *   AND ZERO PayCycleFunding rows (`funding: null`).
 * Zero funding is the safe signal that prep never committed — prep creates the
 * funding row INSIDE its tx, so both a throw-rollback and a crash leave zero
 * funding. If ANY PayCycleFunding row exists, the cycle is the
 * reconcileExistingFundingOnReclose domain and is LEFT UNTOUCHED here.
 *
 * RECOVERY:
 *   - Connect ENABLED (fresh read): re-run prepareStripeConnectPayoutsForCycle.
 *     It is idempotent — PayCycleFunding.payCycleId + idempotencyKey are @unique,
 *     PayoutTransfer is @@unique([payCycleId,userId]) with idempotencyKey @unique
 *     and createMany({ skipDuplicates: true }), and prep's own P2002 catch returns
 *     the existing funding — so re-running produces identical rows, never doubles.
 *     Also alerted (STRIPE_CONNECT_PREP_FAILED, recovered:true) so recoveries are
 *     observable.
 *   - Connect DISABLED (fresh read): do NOT re-prep (the fund job won't fire while
 *     OFF) and do NOT auto-unlock sentinel rows unattended on a money seam.
 *     recordAlert(STRIPE_CONNECT_STRAND_DETECTED), entity-scoped per cycle so it
 *     dedupes across ticks — an operator decides.
 */
export async function runStripeConnectStrandRecoveryJob(params: {
  limit?: number;
} = {}): Promise<StrandRecoveryResult> {
  // FRESH read: this is a money-seam decision (re-prep vs. hands-off), and the
  // worker is a separate process — never route on a stale-cached toggle.
  const connectOn = await enabled();

  const candidates = await prisma.payCycle.findMany({
    where: {
      status: "CLOSED",
      funding: null,
      payments: {
        some: {
          provider: CONNECT_PAYMENT_PROVIDER,
          status: { in: ["PENDING", "APPROVED"] },
        },
      },
    },
    select: { id: true, brandId: true },
    take: params.limit ?? 50,
  });

  let reprepared = 0;
  let alerted = 0;

  for (const cycle of candidates) {
    if (connectOn) {
      try {
        // skipEnabledCheck: we already read the toggle FRESH above and are in the
        // enabled branch; re-reading could straddle a flip and strand again.
        await prepareStripeConnectPayoutsForCycle(cycle.id, {
          skipEnabledCheck: true,
        });
        reprepared += 1;
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_CONNECT_PREP_FAILED,
          message: `Strand recovery: re-ran Connect prep for CLOSED pay cycle ${cycle.id} whose Payment rows were sentinel-locked with no funding (prep never committed — likely a crash between close and prep). Funding + transfer rows are now created; the fund/transfer ticks will pay eligible creators.`,
          entityType: "payCycle",
          entityId: cycle.id,
          context: { payCycleId: cycle.id, brandId: cycle.brandId, recovered: true },
        });
      } catch (err) {
        // Re-prep itself failed — surface it; the strand persists for next tick.
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_CONNECT_PREP_FAILED,
          message: `Strand recovery FAILED to re-prep CLOSED pay cycle ${cycle.id} — the strand persists until the next tick or a manual reconcile. ${err instanceof Error ? err.message : String(err)}`,
          error: err,
          entityType: "payCycle",
          entityId: cycle.id,
          context: { payCycleId: cycle.id, brandId: cycle.brandId, recovered: false },
        });
      }
    } else {
      // Connect DISABLED — hands off. Alert once per cycle (entity-scoped dedup).
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_STRAND_DETECTED,
        message: `Strand detected: CLOSED pay cycle ${cycle.id} has Connect-sentinel-locked Payment rows but no funding, and Stripe Connect is DISABLED — not auto-recovering. Re-enable Connect (auto-heals next tick) or manually unlock these rows to the legacy lane.`,
        entityType: "payCycle",
        entityId: cycle.id,
        context: { payCycleId: cycle.id, brandId: cycle.brandId },
      });
      alerted += 1;
    }
  }

  return { scanned: candidates.length, reprepared, alerted };
}

export async function runStripeConnectPayoutTracking(params: {
  limit?: number;
} = {}): Promise<StripeConnectJobResult> {
  // I-6: passive payout tracking NEVER initiates money — it only READS Stripe payouts and
  // drives the SAME settlement a paid/failed webhook would (handleConnectedAccountPayoutEvent).
  // So, unlike the transfer job, it must run REGARDLESS of the Connect toggle: turning Connect
  // OFF must not freeze already-sent transfers half-settled with no path to a terminal state.
  const limit = params.limit ?? 100;

  // (1) Bootstrap: a freshly TRANSFERRED transfer begins payoutStatus UNKNOWN. Flip it
  // to IN_TRANSIT so the stale poll below has a definite "waiting on a bank payout"
  // state to age from.
  const bootstrap = await prisma.payoutTransfer.findMany({
    where: { transferStatus: "TRANSFERRED", payoutStatus: "UNKNOWN" },
    select: { id: true },
    take: limit,
  });
  let updated = 0;
  if (bootstrap.length > 0) {
    const flip = await prisma.payoutTransfer.updateMany({
      where: {
        id: { in: bootstrap.map((r) => r.id) },
        payoutStatus: "UNKNOWN",
      },
      data: { payoutStatus: "IN_TRANSIT" },
    });
    updated += flip.count;
  }

  // (2) F6: actively POLL Stripe for STALE IN_TRANSIT transfers. Money landing in a
  // creator's bank is driven by a connected-account payout, whose paid/failed webhook
  // can be missed once Stripe exhausts delivery — leaving the transfer IN_TRANSIT and
  // its sentinel Payment unsettled forever (the pre-H bug: this job only ever flipped
  // UNKNOWN→IN_TRANSIT and never queried Stripe). For every connected account with a
  // stale IN_TRANSIT transfer, list its recent payouts and drive the SAME settlement
  // path a webhook would (handleConnectedAccountPayoutEvent) — which correlates by the
  // payout's balance transactions and flips only the transfers in THAT batch.
  const staleCutoff = new Date(Date.now() - STALE_IN_TRANSIT_GRACE_MS);
  const stale = await prisma.payoutTransfer.findMany({
    where: {
      transferStatus: "TRANSFERRED",
      payoutStatus: "IN_TRANSIT",
      stripeTransferId: { not: null },
      updatedAt: { lt: staleCutoff },
    },
    select: {
      id: true,
      updatedAt: true,
      user: {
        select: {
          connectedPayoutAccount: { select: { stripeAccountId: true } },
        },
      },
    },
    // I-6: OLDEST-FIRST so a bounded `take` never STARVES the oldest stale transfers (the
    // pre-I unordered `take` could keep re-selecting the same newest rows every tick).
    orderBy: { updatedAt: "asc" },
    take: limit,
  });

  // I-6: keep the per-account stale set (needed for the unmatched-after-scan check) and
  // derive the scan window from the OLDEST stale transfer (payouts settling it were created
  // at/after it), buffered for clock skew and floored at the max lookback.
  const staleByAccount = new Map<string, string[]>();
  let oldestStaleMs = Date.now();
  for (const r of stale) {
    const accountId = r.user.connectedPayoutAccount?.stripeAccountId;
    if (!accountId) continue;
    const ids = staleByAccount.get(accountId) ?? [];
    ids.push(r.id);
    staleByAccount.set(accountId, ids);
    const ts = r.updatedAt instanceof Date ? r.updatedAt.getTime() : Date.now();
    if (ts < oldestStaleMs) oldestStaleMs = ts;
  }
  const createdGteSec = Math.floor(
    Math.max(
      Date.now() - PAYOUT_SCAN_MAX_LOOKBACK_MS,
      oldestStaleMs - PAYOUT_SCAN_BUFFER_MS,
    ) / 1000,
  );

  let skipped = 0;
  for (const [accountId, staleIds] of staleByAccount) {
    let scanComplete = false;
    let scannedForAccount = 0;
    let startingAfter: string | undefined;
    try {
      // I-6: manual cursor pagination through the window — NOT just the newest 100. A payout
      // that settles a stale transfer can be beyond page 1; page until has_more is false (a
      // COMPLETE scan) or the safety bound trips (then we do NOT claim completeness, so no
      // false "unmatched" alert fires).
      for (;;) {
        const page: Stripe.ApiList<Stripe.Payout> = await getStripe().payouts.list(
          {
            limit: 100,
            created: { gte: createdGteSec },
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          },
          { stripeAccount: accountId },
        );
        for (const payout of page.data) {
          scannedForAccount += 1;
          // F-P1: do NOT trust the payouts.list snapshot for a TERMINAL transition — a payout
          // paged here can already have moved on (a "paid" snapshot for a payout that has since
          // bounced to "failed"). Applying the stale snapshot would confirm the sentinel against
          // money that failed, and the monotonic guard alone cannot catch it (the transfer is
          // still non-terminal IN_TRANSIT). So DROP payoutAlreadyFresh: the handler re-retrieves
          // the payout FRESH and applies its CURRENT status (list-order becomes irrelevant). The
          // `status` arg is now advisory — only used to pick the branch; the handler re-derives.
          if (payout.status === "paid") {
            const res = await handleConnectedAccountPayoutEvent(
              payout,
              accountId,
              "PAID",
            );
            updated += res.count;
          } else if (
            payout.status === "failed" ||
            payout.status === "canceled"
          ) {
            const res = await handleConnectedAccountPayoutEvent(
              payout,
              accountId,
              "FAILED",
            );
            updated += res.count;
          }
        }
        const last = page.data[page.data.length - 1];
        if (!page.has_more || !last) {
          scanComplete = true;
          break;
        }
        if (scannedForAccount >= MAX_PAYOUTS_PER_ACCOUNT) {
          // Safety bound tripped before the window was exhausted — do NOT claim a complete
          // scan (avoid false "unmatched" alerts); surface the truncation and move on.
          await recordAlert({
            severity: "WARN",
            source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
            code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
            message: `Payout tracking hit the ${MAX_PAYOUTS_PER_ACCOUNT}-payout scan bound for connected account ${accountId} before exhausting the window — stale IN_TRANSIT transfers may remain unmatched this tick; continues next tick.`,
            entityType: "connectedPayoutAccount",
            entityId: accountId,
            context: { stripeAccountId: accountId, scanned: scannedForAccount },
          });
          break;
        }
        startingAfter = last.id;
      }
    } catch (err) {
      // Could not poll this account's payouts — surface it rather than leaving the stale
      // transfers silently IN_TRANSIT. Entity-scoped per account so it dedupes. Not a
      // complete scan → no unmatched alert this tick.
      skipped += 1;
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: `Payout tracking could not list payouts for connected account ${accountId} to settle stale IN_TRANSIT transfers — will retry next tick. ${err instanceof Error ? err.message : String(err)}`,
        entityType: "connectedPayoutAccount",
        entityId: accountId,
        context: { stripeAccountId: accountId },
      });
      continue;
    }

    // I-6: after a COMPLETE scan, any of THIS account's stale transfers still IN_TRANSIT
    // matched no payout in the window — a genuine divergence (missed/reversed payout or an
    // account mismatch), not a "poll again next tick". Alert each so it is reconciled by
    // hand instead of retried forever with no signal.
    if (scanComplete) {
      const unmatched = await prisma.payoutTransfer.findMany({
        where: {
          id: { in: staleIds },
          transferStatus: "TRANSFERRED",
          payoutStatus: "IN_TRANSIT",
        },
        select: {
          id: true,
          payCycleId: true,
          userId: true,
          stripeTransferId: true,
        },
      });
      for (const t of unmatched) {
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
          message: `Stale IN_TRANSIT transfer ${t.id} (creator ${t.userId}, pay cycle ${t.payCycleId}, stripeTransfer ${t.stripeTransferId ?? "?"}) remained UNMATCHED after a COMPLETE scan of connected account ${accountId}'s payouts in the window — no payout correlates to it. Reconcile by hand (missed payout webhook, reversed payout, or account mismatch).`,
          entityType: "payoutTransfer",
          entityId: t.id,
          context: {
            stripeAccountId: accountId,
            payCycleId: t.payCycleId,
            creatorId: t.userId,
          },
        });
      }
    }
  }

  return { scanned: bootstrap.length + stale.length, updated, skipped };
}

export async function runStripeConnectMoneyMovementReconciliation(): Promise<{
  funding: StripeConnectJobResult;
  transfers: StripeConnectJobResult;
  payouts: StripeConnectJobResult;
}> {
  // I-6: payout tracking is READ/SETTLE-only (never initiates money) so it runs REGARDLESS of
  // the toggle. funding reconciliation carries its own OFF-detection/alert path (it never
  // debits while OFF) and the transfer job self-gates internally (returns zeros when OFF), so
  // both are safe to call unconditionally here — the toggle is enforced INSIDE each, not by
  // an all-or-nothing early return that used to suppress even the passive observers.
  const funding = await runStripeConnectFundingReconciliation();
  const transfers = await runStripeConnectTransferJob();
  const payouts = await runStripeConnectPayoutTracking();
  return { funding, transfers, payouts };
}
