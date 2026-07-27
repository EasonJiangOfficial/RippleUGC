/**
 * Escrow epic (U7) — daily reconciliation worker job (spec §7).
 *
 * READ-ONLY. This job never mutates ledger state (EscrowAccount /
 * EscrowLedgerEntry / EscrowReservation) — it only observes and alerts. Every
 * check below is best-effort and per-item isolated: one bad account, one
 * provider outage, or one stale reservation must never abort the rest of the
 * sweep or the other two checks.
 *
 * Three checks:
 *
 *  (a) INTERNAL invariant sweep — for every EscrowAccount, replay its ledger
 *      + reservations (`assertEscrowInvariant`, lib/escrow/ledger.ts — built
 *      by U1 specifically for this job) and compare against the cached
 *      availableCents/reservedCents buckets. Any mismatch is a CRITICAL
 *      ESCROW_LEDGER_DRIFT alert naming the account + brand + the signed
 *      delta per bucket. NEVER auto-corrected — see lib/escrow/errors.ts's
 *      file header: every escrow failure is a reject, never a silent clamp.
 *
 *  (b) TREASURY check — Σ(every brand's availableCents + reservedCents) is
 *      Ripple's aggregate ledger LIABILITY to brands (spec §7 explicitly
 *      excludes pendingCents — uncredited/unsettled ACH is not yet Ripple's
 *      obligation). Compared against Ripple's own physical balances: Stripe
 *      (existing `getStripe().balance.retrieve()`) and Wise (U8a's platform
 *      credential accessor + the existing `wiseGetBalances`/
 *      `sumAvailableBalance` primitives). Drift beyond tolerance is a
 *      CRITICAL ESCROW_TREASURY_SHORT alert with the full per-rail breakdown.
 *
 *      DEVIATION (see PR description): PayPal has no reusable balance-read
 *      primitive anywhere in this codebase — U8a's own
 *      `lib/payout/platform-credentials.ts` file header states this
 *      explicitly ("no reusable 'read our PayPal balance' call exists... this
 *      unit must not invent a new, unexercised provider integration"; PayPal
 *      payouts are also still gated OFF by the launch gate today, spec §1.4).
 *      This job mirrors that restraint rather than inventing an untested
 *      PayPal Balances API call for money-adjacent code: PayPal is verified
 *      for CONNECTIVITY only (`verifyPlatformPayPalCredentials`, which
 *      intentionally returns no balance) and excluded from the physical-total
 *      sum. The exclusion is always named in the alert/summary context so the
 *      gap stays visible rather than silently passing.
 *
 *      A required rail's balance fetch failing (Stripe/Wise API error) does
 *      NOT get papered over as "green" nor escalated to a false
 *      ESCROW_TREASURY_SHORT — it fires a distinct WARN
 *      (ESCROW_TREASURY_CHECK_FAILED) and the drift verdict for that run is
 *      `null` (unknown), not `ok`.
 *
 *  (c) RESERVATION hygiene — EscrowReservation rows stuck OPEN longer than
 *      STALE_RESERVATION_THRESHOLD_MS. Reserve-at-close (spec D2/§3.4) means
 *      an OPEN reservation should resolve (CONSUMED/RELEASED) the same day
 *      once the disbursement router runs; one still OPEN well past that
 *      signals a stuck/abandoned disbursement (a kill switch left off, a
 *      crashed job) — or, per spec's "cycle gone/cancelled" framing, a
 *      PayCycle whose forward progress stopped. NOTE (interpretation,
 *      documented deviation): the current schema has no PayCycleStatus
 *      "CANCELLED" value (OPEN | CLOSED | PAID only), and EscrowReservation's
 *      `payCycle` relation is a required FK with onDelete: Cascade — a
 *      genuinely deleted campaign/cycle cascades its reservation away with
 *      it, so a truly "gone" cycle can never be observed as a dangling
 *      reservation row. The implementable, honest signal is therefore
 *      AGE (an OPEN reservation older than the threshold), reported alongside
 *      its PayCycle's current status for diagnostic context. WARN
 *      (ESCROW_RESERVATION_STALE) per reservation.
 *
 * Always returns + logs a summary, even on an all-green run (proof-of-run —
 * matches every other daily reconciliation cron registered in
 * worker/index.ts, e.g. Stripe reconciliation's "Scanned X, Y divergent").
 *
 * BIGINT SAFETY (round 2, coordinator finding from U6): U1's round-2
 * hardening widened `EscrowAccount.lifetimeDepositedCents` /
 * `.lifetimePaidOutCents` from Int to BigInt (unbounded lifetime
 * accumulators). Prisma maps a BigInt column to a native JS `bigint`, and
 * `JSON.stringify` (which `recordAlert`'s context serialization uses,
 * lib/alerts/record.ts) throws `TypeError: Do not know how to serialize a
 * BigInt` on one unconverted. EVERY `prisma.escrowAccount.findMany` /
 * `.aggregate` / `.findUniqueOrThrow` call in this file explicitly `select`s
 * / `_sum`s only the specific Int/String/DateTime fields it needs (id,
 * brandId, pendingCents, availableCents, reservedCents,
 * outstandingDebtCents) and NEVER the two BigInt lifetime fields — so no
 * BigInt value can reach a `recordAlert` context or a console.log from this
 * module by construction. (U6's `lib/escrow/serialize.ts` exists for the
 * DIFFERENT boundary of returning a whole EscrowAccount row from an admin
 * API route — this file never does that, so it isn't imported here; the
 * fix here is "never select the BigInt fields," which is the same
 * end result at a smaller/no-dependency footprint.) See the "(BigInt
 * safety)" tests in the test file for a regression guard.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { assertEscrowInvariant } from "@/lib/escrow/ledger";
import {
  EscrowInvariantViolationError,
  EscrowConsumptionMismatchError,
} from "@/lib/escrow/errors";
import { acquireEscrowAccountLock, ESCROW_TX_OPTIONS } from "@/lib/escrow/tx";
import {
  deriveEscrowPendingCentsFromDeposits,
  releaseDueEscrowDeposits,
} from "@/lib/escrow/deposits";
import {
  getPlatformWiseCredentials,
  getPlatformPayPalCredentials,
  verifyPlatformPayPalCredentials,
} from "@/lib/payout/platform-credentials";
import { wiseGetBalances, sumAvailableBalance } from "@/lib/payout/wise-client";
import {
  findMaturityReservationLeftovers,
  type MaturityReservationLeftover,
} from "@/lib/escrow/maturity-leftover";

// ─── Tunables (env-overridable — mirrors the PUBLISH_TARGET_SPACING_MS idiom
// in worker/index.ts) ─────────────────────────────────────────────────────

/**
 * How long an EscrowReservation may sit OPEN before it's flagged stale.
 * Reserve-at-close is designed to resolve same-day (spec §3.4); a generous
 * multi-day default keeps this quiet during normal disbursement-router
 * latency (weekends, a brief kill-switch hold) while still catching a
 * genuinely abandoned reservation. Deliberately NOT keyed to a specific
 * disbursement SLA — U4 (disbursement router, not yet built) is what
 * actually resolves these; this is a backstop, not the primary signal.
 */
const STALE_RESERVATION_THRESHOLD_MS = (() => {
  const raw = Number(process.env.ESCROW_STALE_RESERVATION_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 3 * 24 * 60 * 60 * 1000; // 3 days
})();

/**
 * Treasury drift tolerance, in cents. Spec §7 states the tolerance should be
 * "the in-flight window" (deposits PENDING_SETTLEMENT, payouts PROCESSING) —
 * U2 (deposit lifecycle) and U4 (disbursement router) are not built yet, so
 * there are no in-flight rows to size that window from. Until those land,
 * this is a small flat placeholder (documented deviation, see PR description)
 * rather than a fabricated formula; a real brand's ledger obligation vs
 * Ripple's own physical balances should not legitimately differ by more than
 * rounding today (no deposits, no payouts have ever moved on the escrow path
 * yet in this unit's dependency set).
 */
const TREASURY_DRIFT_TOLERANCE_CENTS = (() => {
  const raw = Number(process.env.ESCROW_TREASURY_DRIFT_TOLERANCE_CENTS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 100; // $1.00
})();

/**
 * Ripple's own operating float held outside brand escrow (spec §7: "+ Ripple
 * operating float"). No admin-configurable source for this exists anywhere
 * in the codebase yet (D9's manual-treasury tooling is owner homework, §8) —
 * defaults to 0 (documented deviation) and is env-overridable so an operator
 * can set it without a code change once a real float is held.
 */
const OPERATING_FLOAT_CENTS = (() => {
  const raw = Number(process.env.ESCROW_TREASURY_OPERATING_FLOAT_CENTS);
  return Number.isFinite(raw) ? raw : 0;
})();

/**
 * (Round 2, M17) Modeled fee/FX residue tolerance, in basis points of total
 * PAYOUT_FEE volume ever posted.
 *
 * PAYOUT_FEE ledger debits are posted at an ESTIMATED amount — cross-border
 * Wise/PayPal fee + FX variance isn't known with certainty until a transfer
 * actually settles. The escrow LEDGER stays perfectly self-consistent
 * regardless of estimate-vs-actual variance (checks (a)/(c) above replay
 * exactly what was posted — internally correct by construction), but the
 * TREASURY check compares the ledger's obligation against Ripple's REAL
 * physical balances, where a persistent few-cents-per-payout estimate/actual
 * gap would otherwise accumulate, cycle over cycle, into a permanently
 * growing drift that eventually trips a false CRITICAL ESCROW_TREASURY_SHORT
 * even though nothing is actually wrong.
 *
 * This job is READ-ONLY by design (file header) — it deliberately does NOT
 * post a compensating ledger entry to true the estimate up to actual; that is
 * an audited admin ADJUSTMENT action (a human/admin-triggered write), not
 * something an unattended nightly cron should do on its own initiative. So
 * rather than a write-based "true-up," this models a BOUNDED tolerance band:
 * up to FEE_RESIDUE_MODEL_BPS of the total PAYOUT_FEE volume ever posted is
 * treated as expected estimation noise and folded into the effective drift
 * tolerance (see computeModeledFeeResidueCents / checkEscrowTreasury) — so
 * ordinary FX/fee-estimate variance never accumulates into a false alarm,
 * while a genuine error (a missing or duplicated ledger line, which is off by
 * orders of magnitude versus total fee volume, not a fraction of it) still
 * trips CRITICAL.
 *
 * Coordinates with U3's fee-inclusive reservations / U4's disbursement router
 * (spec §5) — neither is built yet, so there is no real
 * Σ(estimated − actual) figure to consume today; this evaluates to $0 because
 * nothing posts a PAYOUT_FEE ledger entry yet. Architected as a single,
 * swappable query (computeModeledFeeResidueCents) so it can be replaced with
 * a real per-payout estimate/actual delta once those units land, without
 * changing checkEscrowTreasury's shape.
 */
const FEE_RESIDUE_MODEL_BPS = (() => {
  const raw = Number(process.env.ESCROW_FEE_RESIDUE_MODEL_BPS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 200; // 2%
})();

/**
 * Σ|PAYOUT_FEE ledger debits| across every EscrowAccount, scaled by
 * FEE_RESIDUE_MODEL_BPS — see the constant's doc comment above for the full
 * rationale. Returns 0 when no PAYOUT_FEE has ever been posted (true today —
 * U4 doesn't exist yet), so this is a strict no-op until real fee volume
 * exists.
 */
async function computeModeledFeeResidueCents(): Promise<number> {
  const agg = await prisma.escrowLedgerEntry.aggregate({
    where: { type: "PAYOUT_FEE" },
    _sum: { amountCents: true },
  });
  // PAYOUT_FEE is stored as a negative debit — abs() for a plain cents total.
  const totalFeeVolumeCents = Math.abs(agg._sum.amountCents ?? 0);
  return Math.round((totalFeeVolumeCents * FEE_RESIDUE_MODEL_BPS) / 10_000);
}

// ─── (a) Internal invariant sweep ───────────────────────────────────────────

export interface EscrowInvariantViolation {
  escrowAccountId: string;
  brandId: string;
  cached: { availableCents: number; reservedCents: number };
  derived: { availableCents: number; reservedCents: number };
}

/**
 * (Round 2, M11) pendingCents mismatch — the cached EscrowAccount.pendingCents
 * disagrees with U2's `deriveEscrowPendingCentsFromDeposits` replay (the exact
 * inverse of every EscrowDeposit write that touches pendingCents). Kept as its
 * OWN violation shape (not folded into EscrowInvariantViolation) because it
 * comes from a different source module and a different pair of numbers —
 * unioning the two would force every consumer to branch on which fields are
 * populated.
 */
export interface EscrowPendingMismatch {
  escrowAccountId: string;
  brandId: string;
  cachedPendingCents: number;
  derivedPendingCents: number;
}

/**
 * (Round 2, M7/H1) U1's own consumed-vs-ledger cross-check, now built INTO
 * assertEscrowInvariant (EscrowConsumptionMismatchError) — U7 consumes it
 * rather than re-implementing the query. Kept as its own violation shape
 * (mirrors EscrowPendingMismatch) since it comes from a different pair of
 * numbers than the plain bucket check.
 */
export interface EscrowConsumptionMismatch {
  escrowAccountId: string;
  brandId: string;
  reservationConsumedCents: number;
  ledgerPayoutDebitCents: number;
}

export interface EscrowInvariantSweepResult {
  accountsChecked: number;
  violations: EscrowInvariantViolation[];
  /** (Round 2, M11) pendingCents cache vs EscrowDeposit-replay mismatches. */
  pendingMismatches: EscrowPendingMismatch[];
  /** (Round 2, M7/H1) Σreservation.consumedCents vs the ledger's net payout
   * total (Σ|PAYOUT+PAYOUT_FEE| − ΣPAYOUT_REVERSAL) mismatches — thrown
   * natively by assertEscrowInvariant as of U1 round 2; see the file header
   * for why PAYOUT_REVERSAL needs no separate handling here (U7 never
   * reimplements this replay, only U1's ledger.ts does). */
  consumptionMismatches: EscrowConsumptionMismatch[];
  /** Accounts whose check itself errored (DB blip, etc.) — distinct from a
   * genuine invariant violation; also alerted, at ERROR not CRITICAL. */
  checkErrors: number;
}

/**
 * Internal control-flow signal for a pendingCents mismatch, thrown from inside
 * the per-account lock-holding transaction (see sweepEscrowInvariants) so it
 * is caught by the SAME try/catch that handles EscrowInvariantViolationError,
 * keeping exactly one lock-acquire-then-check code path. Local to this module
 * — not a shared lib/escrow/errors.ts type, since pendingCents reconciliation
 * is U7's own cross-check, not something U1/U2's own write paths throw.
 */
class EscrowPendingMismatchSignal extends Error {
  constructor(
    public readonly escrowAccountId: string,
    public readonly cachedPendingCents: number,
    public readonly derivedPendingCents: number,
  ) {
    super(
      `EscrowAccount ${escrowAccountId} pendingCents mismatch: cached=${cachedPendingCents}c derived=${derivedPendingCents}c`,
    );
    this.name = "EscrowPendingMismatchSignal";
  }
}

export async function sweepEscrowInvariants(): Promise<EscrowInvariantSweepResult> {
  const accounts = await prisma.escrowAccount.findMany({
    select: { id: true, brandId: true },
  });

  const violations: EscrowInvariantViolation[] = [];
  const pendingMismatches: EscrowPendingMismatch[] = [];
  const consumptionMismatches: EscrowConsumptionMismatch[] = [];
  let checkErrors = 0;

  for (const account of accounts) {
    try {
      // (Round 2, M6) Snapshot-consistent check: acquire the SAME per-account
      // Postgres advisory lock every ledger/reservation writer takes as its
      // FIRST statement (lib/escrow/tx.ts `acquireEscrowAccountLock`) before
      // this read runs, inside our own transaction. Every mutating write path
      // in lib/escrow/{ledger,reservation}.ts takes this exact lock before
      // touching the account (postLedgerEntryInTx, createEscrowReservationInTx,
      // consumeEscrowReservationInTx, releaseEscrowReservationInTx) — holding
      // it here for the duration of the check blocks any concurrent commit
      // from landing between assertEscrowInvariant's read of the cached
      // bucket and its replay of the ledger/reservations. Without this, a
      // commit racing between those two reads (a torn read) could fire a
      // false-positive CRITICAL ESCROW_LEDGER_DRIFT on a perfectly healthy
      // account. This transaction is read-only end to end — it takes the
      // lock and reads, it never writes.
      //
      // (Round 2, M7 follow-up) assertEscrowInvariant NOW self-locks +
      // self-wraps in a RepeatableRead transaction when called WITHOUT a
      // caller tx — but we deliberately keep our OWN explicit tx+lock here
      // and pass it in (the `client !== prisma` branch, which trusts the
      // caller's transaction instead of opening a redundant nested one)
      // rather than switching to their bare-call convenience default: the
      // pendingCents cross-check (M11) below needs to run under the SAME
      // lock scope as the bucket/consumed checks, and letting
      // assertEscrowInvariant open-and-close its own transaction would
      // release the lock before we got there, reopening the exact race
      // window M6 exists to close. Isolation level + tx options now match
      // lib/escrow/tx.ts's ESCROW_TX_OPTIONS / U1's own RepeatableRead
      // choice for consistency with every other escrow transaction.
      await prisma.$transaction(
        async (tx) => {
          await acquireEscrowAccountLock(tx, account.id);
          // Throws EscrowInvariantViolationError (bucket mismatch) or, as of
          // U1 round 2, EscrowConsumptionMismatchError (the consumed-vs-ledger
          // cross-check, now native to assertEscrowInvariant — see the
          // EscrowConsumptionMismatch interface doc comment above; U7 does
          // NOT re-implement that query).
          await assertEscrowInvariant(account.id, tx);

          // (Round 2, M11) pendingCents replay: U2's
          // deriveEscrowPendingCentsFromDeposits is the exact inverse of every
          // EscrowDeposit write that touches pendingCents (adjustPendingCentsInTx),
          // and EVERY one of those writers takes this same per-account lock
          // before touching pendingCents — so calling it here, while we hold
          // the lock, is race-safe even though the helper itself reads via the
          // bare `prisma` client rather than this `tx` (no concurrent writer
          // can land between the two reads below: they're all blocked on the
          // lock we're holding for the lifetime of this transaction).
          const freshAccount = await tx.escrowAccount.findUniqueOrThrow({
            where: { id: account.id },
            select: { pendingCents: true },
          });
          const derivedPendingCents = await deriveEscrowPendingCentsFromDeposits(account.id);
          if (freshAccount.pendingCents !== derivedPendingCents) {
            throw new EscrowPendingMismatchSignal(
              account.id,
              freshAccount.pendingCents,
              derivedPendingCents,
            );
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, ...ESCROW_TX_OPTIONS },
      );
    } catch (err) {
      if (err instanceof EscrowPendingMismatchSignal) {
        const deltaPendingCents = err.cachedPendingCents - err.derivedPendingCents;
        pendingMismatches.push({
          escrowAccountId: account.id,
          brandId: account.brandId,
          cachedPendingCents: err.cachedPendingCents,
          derivedPendingCents: err.derivedPendingCents,
        });
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
          code: ALERT_CODES.ESCROW_LEDGER_DRIFT,
          message:
            `EscrowAccount ${account.id} (brand ${account.brandId}) cached pendingCents ` +
            `diverges from the EscrowDeposit replay — cached=${err.cachedPendingCents}c, ` +
            `derived (Σ PENDING_SETTLEMENT + SETTLED_HELD deposits)=${err.derivedPendingCents}c ` +
            `(delta=${deltaPendingCents}c). Never auto-corrected — investigate the deposit ` +
            `lifecycle for this account before any further write.`,
          entityType: "EscrowAccount",
          entityId: account.id,
          context: {
            brandId: account.brandId,
            cachedPendingCents: err.cachedPendingCents,
            derivedPendingCents: err.derivedPendingCents,
            deltaPendingCents,
          },
        });
      } else if (err instanceof EscrowInvariantViolationError) {
        const deltaAvailableCents = err.cached.availableCents - err.derived.availableCents;
        const deltaReservedCents = err.cached.reservedCents - err.derived.reservedCents;
        violations.push({
          escrowAccountId: account.id,
          brandId: account.brandId,
          cached: err.cached,
          derived: err.derived,
        });
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
          code: ALERT_CODES.ESCROW_LEDGER_DRIFT,
          message:
            `EscrowAccount ${account.id} (brand ${account.brandId}) cached balances ` +
            `diverge from the ledger — cached available=${err.cached.availableCents}c ` +
            `reserved=${err.cached.reservedCents}c, derived (replayed) ` +
            `available=${err.derived.availableCents}c reserved=${err.derived.reservedCents}c ` +
            `(delta available=${deltaAvailableCents}c, reserved=${deltaReservedCents}c). ` +
            `Never auto-corrected — investigate before any further write to this account.`,
          entityType: "EscrowAccount",
          entityId: account.id,
          context: {
            brandId: account.brandId,
            cachedAvailableCents: err.cached.availableCents,
            cachedReservedCents: err.cached.reservedCents,
            derivedAvailableCents: err.derived.availableCents,
            derivedReservedCents: err.derived.reservedCents,
            deltaAvailableCents,
            deltaReservedCents,
          },
        });
      } else if (err instanceof EscrowConsumptionMismatchError) {
        // (Round 2, M7/H1) Consumed via U1's own cross-check — see the
        // EscrowConsumptionMismatch interface doc comment. Not re-implemented
        // here; just consumed and alerted.
        consumptionMismatches.push({
          escrowAccountId: account.id,
          brandId: account.brandId,
          reservationConsumedCents: err.reservationConsumedCents,
          ledgerPayoutDebitCents: err.ledgerPayoutDebitCents,
        });
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
          code: ALERT_CODES.ESCROW_LEDGER_DRIFT,
          message:
            `EscrowAccount ${account.id} (brand ${account.brandId}) consumption mismatch — ` +
            `Σreservation.consumedCents=${err.reservationConsumedCents}c != net ledger payout ` +
            `total (Σ|PAYOUT+PAYOUT_FEE| − ΣPAYOUT_REVERSAL)=${err.ledgerPayoutDebitCents}c. ` +
            `A reservation's consumedCents moved without a matching ledger entry (or vice versa) ` +
            `— never auto-corrected, investigate before any further write to this account.`,
          entityType: "EscrowAccount",
          entityId: account.id,
          context: {
            brandId: account.brandId,
            reservationConsumedCents: err.reservationConsumedCents,
            ledgerPayoutDebitCents: err.ledgerPayoutDebitCents,
            deltaCents: err.reservationConsumedCents - err.ledgerPayoutDebitCents,
          },
        });
      } else {
        checkErrors += 1;
        console.error(
          `[escrow-reconcile] invariant check errored for account ${account.id}:`,
          err,
        );
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message: `Invariant check errored for EscrowAccount ${account.id} (brand ${account.brandId}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          entityType: "EscrowAccount",
          entityId: account.id,
          error: err,
        });
      }
    }
  }

  return {
    accountsChecked: accounts.length,
    violations,
    pendingMismatches,
    consumptionMismatches,
    checkErrors,
  };
}

// ─── (b) Treasury check ──────────────────────────────────────────────────

export interface EscrowTreasuryCheckResult {
  /** true = drift within tolerance. false on a real violation OR when the
   * check could not be evaluated this run — see `skipped`. */
  ok: boolean;
  /** true when a required rail's balance could not be fetched, so `driftCents`
   * is null and no CRITICAL/ok verdict was asserted either way. */
  skipped: boolean;
  ledgerObligationCents: number;
  /** (Round 2, H4) Σ EscrowAccount.outstandingDebtCents already subtracted
   * out of ledgerObligationCents above — surfaced separately so the alert/
   * summary shows its work rather than hiding the adjustment. */
  totalOutstandingDebtCents: number;
  stripeAvailableCents: number | null;
  wiseAvailableCents: number | null;
  wiseConfigured: boolean;
  paypalConfigured: boolean;
  /** null when PayPal platform creds aren't configured (nothing to verify). */
  paypalVerified: boolean | null;
  driftCents: number | null;
  /** (Round 2, M17) Bounded fee/FX estimation-noise allowance folded into the
   * effective tolerance — see FEE_RESIDUE_MODEL_BPS's doc comment. 0 today
   * (no PAYOUT_FEE has ever been posted). */
  modeledFeeResidueCents: number;
  /** TREASURY_DRIFT_TOLERANCE_CENTS + modeledFeeResidueCents — the actual
   * band `driftCents` was compared against. */
  effectiveToleranceCents: number;
}

export async function checkEscrowTreasury(): Promise<EscrowTreasuryCheckResult> {
  const agg = await prisma.escrowAccount.aggregate({
    _sum: { availableCents: true, reservedCents: true, outstandingDebtCents: true },
  });
  // Spec §7: pendingCents (uncredited/unsettled ACH) is explicitly EXCLUDED —
  // it is not yet Ripple's obligation to any brand.
  //
  // (Round 2, H4 coordination) outstandingDebtCents (lib/escrow/debt.ts) is
  // SUBTRACTED from the obligation: a frozen account with recorded debt means
  // a post-payout clawback exceeded what the account held — Ripple already
  // paid money out that a brand's reversed deposit no longer covers, and
  // that shortfall is a TRACKED receivable (EscrowBrandDebt), not an
  // untracked drift. Without this, every dollar of recorded debt would look
  // identical to a genuine treasury shortfall (physical balance permanently
  // "short" of the naive obligation) and never stop alerting CRITICAL. Uses
  // the cached EscrowAccount.outstandingDebtCents (same trust-the-cache
  // pattern as availableCents/reservedCents above — cache correctness for
  // THIS field isn't independently replayed by U7 today; flagged as a
  // possible future invariant-sweep extension, not built here since it
  // wasn't asked for beyond the treasury-math inclusion).
  const totalOutstandingDebtCents = agg._sum.outstandingDebtCents ?? 0;
  const ledgerObligationCents =
    (agg._sum.availableCents ?? 0) +
    (agg._sum.reservedCents ?? 0) +
    OPERATING_FLOAT_CENTS -
    totalOutstandingDebtCents;

  // Stripe — Ripple's platform balance, existing client.
  let stripeAvailableCents: number | null = null;
  let stripeError: string | null = null;
  try {
    const balance = await getStripe().balance.retrieve();
    stripeAvailableCents = balance.available
      .filter((b) => b.currency === "usd")
      .reduce((sum, b) => sum + b.amount, 0);
  } catch (err) {
    stripeError = err instanceof Error ? err.message : String(err);
  }

  // Wise — Ripple's own platform profile (U8a env creds), NOT any brand's.
  const wiseCreds = getPlatformWiseCredentials();
  let wiseAvailableCents: number | null = null;
  let wiseError: string | null = null;
  if (wiseCreds.configured) {
    try {
      const balances = await wiseGetBalances(
        wiseCreds.value.apiToken,
        true,
        wiseCreds.value.profileId,
      );
      if (balances === null) {
        wiseError = "Unable to read Wise balance for the configured platform profile";
      } else {
        wiseAvailableCents = Math.round(sumAvailableBalance(balances, "USD") * 100);
      }
    } catch (err) {
      wiseError = err instanceof Error ? err.message : String(err);
    }
  }

  // PayPal — connectivity only (see file header deviation note). Never
  // contributes to the physical total.
  const paypalCreds = getPlatformPayPalCredentials();
  let paypalVerified: boolean | null = null;
  if (paypalCreds.configured) {
    try {
      const result = await verifyPlatformPayPalCredentials();
      paypalVerified = result.configured && result.status === "VERIFIED";
    } catch (err) {
      paypalVerified = false;
      console.error("[escrow-reconcile] PayPal connectivity check errored:", err);
    }
  }

  const missingRequired: string[] = [];
  if (stripeAvailableCents === null) {
    missingRequired.push(`Stripe (${stripeError ?? "unknown error"})`);
  }
  if (wiseCreds.configured && wiseAvailableCents === null) {
    missingRequired.push(`Wise (${wiseError ?? "unknown error"})`);
  }

  const baseResult = {
    ledgerObligationCents,
    totalOutstandingDebtCents,
    stripeAvailableCents,
    wiseAvailableCents,
    wiseConfigured: wiseCreds.configured,
    paypalConfigured: paypalCreds.configured,
    paypalVerified,
  };

  if (missingRequired.length > 0) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
      code: ALERT_CODES.ESCROW_TREASURY_CHECK_FAILED,
      message:
        `Escrow treasury check could not verify physical balances this run: ` +
        `${missingRequired.join("; ")}. Ledger obligation is $${(ledgerObligationCents / 100).toFixed(2)} — ` +
        `drift was NOT evaluated (neither asserted green nor CRITICAL).`,
      context: { ...baseResult, missingRequired },
    });
    return {
      ...baseResult,
      ok: false,
      skipped: true,
      driftCents: null,
      // Not computed this run — the check was skipped before drift math ran.
      modeledFeeResidueCents: 0,
      effectiveToleranceCents: TREASURY_DRIFT_TOLERANCE_CENTS,
    };
  }

  const physicalTotalCents = (stripeAvailableCents ?? 0) + (wiseAvailableCents ?? 0);
  const driftCents = ledgerObligationCents - physicalTotalCents;
  // (Round 2, M17) Fold the modeled fee/FX estimation-noise allowance into the
  // effective tolerance — see FEE_RESIDUE_MODEL_BPS's doc comment. 0 today.
  const modeledFeeResidueCents = await computeModeledFeeResidueCents();
  const effectiveToleranceCents = TREASURY_DRIFT_TOLERANCE_CENTS + modeledFeeResidueCents;
  const ok = Math.abs(driftCents) <= effectiveToleranceCents;

  if (!ok) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
      code: ALERT_CODES.ESCROW_TREASURY_SHORT,
      message:
        `Escrow treasury drift: ledger obligation $${(ledgerObligationCents / 100).toFixed(2)}` +
        (totalOutstandingDebtCents > 0
          ? ` (already net of $${(totalOutstandingDebtCents / 100).toFixed(2)} recorded brand debt)`
          : "") +
        ` vs Ripple physical balances $${(physicalTotalCents / 100).toFixed(2)} ` +
        `(Stripe $${((stripeAvailableCents ?? 0) / 100).toFixed(2)}, Wise $${((wiseAvailableCents ?? 0) / 100).toFixed(2)}, ` +
        `PayPal excluded — no balance-read primitive, connectivity ${paypalVerified === null ? "not configured" : paypalVerified ? "VERIFIED" : "FAILED"}) — ` +
        `drift $${(driftCents / 100).toFixed(2)}, tolerance $${(TREASURY_DRIFT_TOLERANCE_CENTS / 100).toFixed(2)}` +
        (modeledFeeResidueCents > 0
          ? ` + modeled fee/FX residue allowance $${(modeledFeeResidueCents / 100).toFixed(2)} = effective $${(effectiveToleranceCents / 100).toFixed(2)}`
          : "") +
        `.`,
      context: {
        ...baseResult,
        physicalTotalCents,
        driftCents,
        toleranceCents: TREASURY_DRIFT_TOLERANCE_CENTS,
        modeledFeeResidueCents,
        effectiveToleranceCents,
      },
    });
  }

  return { ...baseResult, ok, skipped: false, driftCents, modeledFeeResidueCents, effectiveToleranceCents };
}

// ─── (c) Reservation hygiene ────────────────────────────────────────────────

export interface EscrowStaleReservation {
  reservationId: string;
  escrowAccountId: string;
  brandId: string;
  payCycleId: string;
  /** Remaining (unconsumed, unreleased) amount still open on the reservation. */
  remainingCents: number;
  ageMs: number;
  payCycleStatus: string;
}

export async function findStaleEscrowReservations(
  now: Date = new Date(),
): Promise<EscrowStaleReservation[]> {
  const cutoff = new Date(now.getTime() - STALE_RESERVATION_THRESHOLD_MS);
  const stale = await prisma.escrowReservation.findMany({
    where: { status: "OPEN", createdAt: { lt: cutoff } },
    select: {
      id: true,
      escrowAccountId: true,
      brandId: true,
      payCycleId: true,
      amountCents: true,
      consumedCents: true,
      releasedCents: true,
      createdAt: true,
      payCycle: { select: { status: true } },
    },
  });

  return stale.map((r) => ({
    reservationId: r.id,
    escrowAccountId: r.escrowAccountId,
    brandId: r.brandId,
    payCycleId: r.payCycleId,
    remainingCents: r.amountCents - r.consumedCents - r.releasedCents,
    ageMs: now.getTime() - r.createdAt.getTime(),
    payCycleStatus: r.payCycle.status,
  }));
}

/**
 * (c2) The MATURITY table's half of reservation hygiene.
 *
 * `findStaleEscrowReservations` above queries `escrowReservation` and nothing
 * else, so a stranded `EscrowMaturityReservation` — a settlement-keyed hold on
 * the SAME real escrowed money pool — produced no signal whatsoever. The money
 * looked committed and nothing would ever consume it.
 *
 * Age threshold is shared with the close-time check deliberately: both are
 * backstops for "this should have resolved by now", and giving the maturity
 * table its own knob would just be a second thing to tune wrong.
 *
 * Each finding carries its CLASSIFICATION (lib/escrow/maturity-leftover.ts),
 * because "reserved cents nobody will claim" and "reserved cents an in-flight
 * payout still needs" look identical on the reservation row and must never be
 * actioned the same way.
 */
export async function findStaleMaturityReservations(
  now: Date = new Date(),
): Promise<MaturityReservationLeftover[]> {
  const leftovers = await findMaturityReservationLeftovers(now);
  return leftovers.filter((l) => l.ageMs >= STALE_RESERVATION_THRESHOLD_MS);
}

// ─── Orchestration ──────────────────────────────────────────────────────────

export interface EscrowReconciliationSummary {
  accountsChecked: number;
  invariantViolations: number;
  /** (Round 2, M11) pendingCents cache vs EscrowDeposit-replay mismatches. */
  pendingMismatches: number;
  invariantCheckErrors: number;
  treasuryOk: boolean;
  treasurySkipped: boolean;
  treasuryDriftCents: number | null;
  staleReservations: number;
  /** (c2) Stranded EscrowMaturityReservation rows, ALL classifications. */
  staleMaturityReservations: number;
  /** Subset of the above that is provably abandoned and safe for an operator
   * to release. Reported separately so "money nobody will ever claim" is never
   * conflated with "money an in-flight payout still needs". */
  releasableMaturityReservations: number;
}

/**
 * Run all three checks and alert on every finding. Read-only end to end — no
 * write to EscrowAccount / EscrowLedgerEntry / EscrowReservation anywhere in
 * this module. Returns a summary that the caller logs/heartbeats even when
 * every field is clean (proof-of-run).
 */
export async function runEscrowReconciliation(
  now: Date = new Date(),
): Promise<EscrowReconciliationSummary> {
  const invariantResult = await sweepEscrowInvariants();
  const treasury = await checkEscrowTreasury();
  const staleReservations = await findStaleEscrowReservations(now);
  const staleMaturityReservations = await findStaleMaturityReservations(now);

  for (const m of staleMaturityReservations) {
    const releasable = m.classification.kind === "RELEASABLE";
    // What an operator should DO differs entirely by classification, so the
    // message says it outright rather than making them infer it.
    const guidance =
      m.classification.kind === "RELEASABLE"
        ? `Its settlement is ${m.classification.settlementStatus} (terminal — no future wave can mint) ` +
          `and no payment under it can still consume, so these cents are owed to nobody. ` +
          `An operator may release them with releaseMaturityReservationLeftover(); nothing releases automatically.`
        : m.classification.kind === "PAYMENT_IN_FLIGHT"
          ? `⛔ DO NOT RELEASE — ${m.classification.inFlightCount} payment(s) under this settlement are ` +
            `${m.classification.inFlightStatuses.join("/")}. A SENT row may be an AMBIGUOUS provider outcome ` +
            `with money genuinely in flight (see lib/escrow/wise-reconcile.ts); a later confirmation posts a ` +
            `deferred consume against this reservation. Resolve the payout first.`
          : m.classification.kind === "SETTLEMENT_ACTIVE"
            ? `Not stranded: the settlement is ${m.classification.settlementStatus} (non-terminal), and the next ` +
              `wave spends this remainder before reserving anything new. No action needed unless it never settles.`
            : `Its PayCycleMaturitySettlement row is MISSING — a referential anomaly, not a release decision. Investigate.`;

    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
      code: ALERT_CODES.ESCROW_MATURITY_RESERVATION_STALE,
      message:
        `EscrowMaturityReservation ${m.reservationId} (brand ${m.brandId}, settlement ${m.settlementId}) has ` +
        `been OPEN for ${(m.ageMs / 3_600_000).toFixed(1)}h holding $${(m.remainingCents / 100).toFixed(2)} ` +
        `un-consumed [${m.classification.kind}]. ${guidance}`,
      entityType: "EscrowMaturityReservation",
      entityId: m.reservationId,
      context: {
        reservationId: m.reservationId,
        escrowAccountId: m.escrowAccountId,
        brandId: m.brandId,
        settlementId: m.settlementId,
        remainingCents: m.remainingCents,
        ageMs: m.ageMs,
        classification: m.classification.kind,
        releasable,
      },
    });
  }

  for (const r of staleReservations) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
      code: ALERT_CODES.ESCROW_RESERVATION_STALE,
      message:
        `EscrowReservation ${r.reservationId} (brand ${r.brandId}, cycle ${r.payCycleId}) has been ` +
        `OPEN for ${(r.ageMs / 3_600_000).toFixed(1)}h with $${(r.remainingCents / 100).toFixed(2)} ` +
        `still unresolved (PayCycle status: ${r.payCycleStatus}). Reserve-at-close is designed to ` +
        `resolve same-day — investigate the disbursement router / kill switches for this cycle.`,
      entityType: "EscrowReservation",
      entityId: r.reservationId,
      context: { ...r },
    });
  }

  return {
    accountsChecked: invariantResult.accountsChecked,
    invariantViolations: invariantResult.violations.length,
    pendingMismatches: invariantResult.pendingMismatches.length,
    invariantCheckErrors: invariantResult.checkErrors,
    treasuryOk: treasury.ok,
    treasurySkipped: treasury.skipped,
    treasuryDriftCents: treasury.driftCents,
    staleReservations: staleReservations.length,
    staleMaturityReservations: staleMaturityReservations.length,
    releasableMaturityReservations: staleMaturityReservations.filter(
      (m) => m.classification.kind === "RELEASABLE",
    ).length,
  };
}

// ─── Escrow deposit release tick (scope addition — U2's releaseDueEscrowDeposits
// had no owned worker path to schedule it; U7 owns worker cron registration) ──

export interface EscrowDepositReleaseTickResult {
  /** true when releaseDueEscrowDeposits() itself threw — the tick is treated
   * as a whole-batch failure (see the file-header / PR notes on the
   * head-of-line-blocking concern flagged for U2: releaseDueEscrowDeposits
   * has no PER-DEPOSIT isolation of its own — a single bad deposit's error
   * propagates out of its `for` loop and aborts the rest of that tick's
   * batch). This wrapper's isolation is at the TICK level: a failure here is
   * caught, alerted, and reported cleanly rather than throwing further up
   * into the cron scheduler (which would otherwise abort/alert via the
   * generic WORKER_UNHANDLED_ERROR path and look identical to every other
   * unrelated crash). Already-committed releases before the failure are NOT
   * lost (each deposit's flip is its own committed transaction); un-released
   * due deposits are retried on the next hourly tick — self-healing as long
   * as the underlying error is transient. */
  failed: boolean;
  released: number;
  depositIds: string[];
}

/**
 * Tick wrapper around U2's `releaseDueEscrowDeposits` — see
 * EscrowDepositReleaseTickResult's doc comment for the isolation contract.
 * Read-only with respect to the escrow LEDGER core (U1) — it only calls U2's
 * already-built, already-tested deposit-release primitive; it does not
 * reimplement or duplicate that logic.
 */
export async function runEscrowDepositReleaseTick(
  now: Date = new Date(),
): Promise<EscrowDepositReleaseTickResult> {
  try {
    const result = await releaseDueEscrowDeposits(now);
    return { failed: false, released: result.released, depositIds: result.depositIds };
  } catch (err) {
    console.error("[escrow-reconcile] deposit release tick failed:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
      code: ALERT_CODES.ESCROW_DEPOSIT_RELEASE_FAILED,
      message:
        `Escrow deposit release tick failed: ${err instanceof Error ? err.message : String(err)} — ` +
        `due deposits may be stranded in SETTLED_HELD until the next hourly tick retries. ` +
        `If this repeats, one deposit may be head-of-line-blocking the rest of the batch ` +
        `(releaseDueEscrowDeposits has no per-deposit isolation of its own — flagged as a ` +
        `cross-unit concern for U2, not fixed here since lib/escrow/deposits.ts is outside U7's owned paths).`,
      error: err,
    });
    return { failed: true, released: 0, depositIds: [] };
  }
}
