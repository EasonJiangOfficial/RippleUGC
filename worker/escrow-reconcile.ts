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
 */
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { assertEscrowInvariant } from "@/lib/escrow/ledger";
import { EscrowInvariantViolationError } from "@/lib/escrow/errors";
import {
  getPlatformWiseCredentials,
  getPlatformPayPalCredentials,
  verifyPlatformPayPalCredentials,
} from "@/lib/payout/platform-credentials";
import { wiseGetBalances, sumAvailableBalance } from "@/lib/payout/wise-client";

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

// ─── (a) Internal invariant sweep ───────────────────────────────────────────

export interface EscrowInvariantViolation {
  escrowAccountId: string;
  brandId: string;
  cached: { availableCents: number; reservedCents: number };
  derived: { availableCents: number; reservedCents: number };
}

export interface EscrowInvariantSweepResult {
  accountsChecked: number;
  violations: EscrowInvariantViolation[];
  /** Accounts whose check itself errored (DB blip, etc.) — distinct from a
   * genuine invariant violation; also alerted, at ERROR not CRITICAL. */
  checkErrors: number;
}

export async function sweepEscrowInvariants(): Promise<EscrowInvariantSweepResult> {
  const accounts = await prisma.escrowAccount.findMany({
    select: { id: true, brandId: true },
  });

  const violations: EscrowInvariantViolation[] = [];
  let checkErrors = 0;

  for (const account of accounts) {
    try {
      await assertEscrowInvariant(account.id);
    } catch (err) {
      if (err instanceof EscrowInvariantViolationError) {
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

  return { accountsChecked: accounts.length, violations, checkErrors };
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
  stripeAvailableCents: number | null;
  wiseAvailableCents: number | null;
  wiseConfigured: boolean;
  paypalConfigured: boolean;
  /** null when PayPal platform creds aren't configured (nothing to verify). */
  paypalVerified: boolean | null;
  driftCents: number | null;
}

export async function checkEscrowTreasury(): Promise<EscrowTreasuryCheckResult> {
  const agg = await prisma.escrowAccount.aggregate({
    _sum: { availableCents: true, reservedCents: true },
  });
  // Spec §7: pendingCents (uncredited/unsettled ACH) is explicitly EXCLUDED —
  // it is not yet Ripple's obligation to any brand.
  const ledgerObligationCents =
    (agg._sum.availableCents ?? 0) + (agg._sum.reservedCents ?? 0) + OPERATING_FLOAT_CENTS;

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
    return { ...baseResult, ok: false, skipped: true, driftCents: null };
  }

  const physicalTotalCents = (stripeAvailableCents ?? 0) + (wiseAvailableCents ?? 0);
  const driftCents = ledgerObligationCents - physicalTotalCents;
  const ok = Math.abs(driftCents) <= TREASURY_DRIFT_TOLERANCE_CENTS;

  if (!ok) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
      code: ALERT_CODES.ESCROW_TREASURY_SHORT,
      message:
        `Escrow treasury drift: ledger obligation $${(ledgerObligationCents / 100).toFixed(2)} vs ` +
        `Ripple physical balances $${(physicalTotalCents / 100).toFixed(2)} ` +
        `(Stripe $${((stripeAvailableCents ?? 0) / 100).toFixed(2)}, Wise $${((wiseAvailableCents ?? 0) / 100).toFixed(2)}, ` +
        `PayPal excluded — no balance-read primitive, connectivity ${paypalVerified === null ? "not configured" : paypalVerified ? "VERIFIED" : "FAILED"}) — ` +
        `drift $${(driftCents / 100).toFixed(2)}, tolerance $${(TREASURY_DRIFT_TOLERANCE_CENTS / 100).toFixed(2)}.`,
      context: { ...baseResult, physicalTotalCents, driftCents, toleranceCents: TREASURY_DRIFT_TOLERANCE_CENTS },
    });
  }

  return { ...baseResult, ok, skipped: false, driftCents };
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

// ─── Orchestration ──────────────────────────────────────────────────────────

export interface EscrowReconciliationSummary {
  accountsChecked: number;
  invariantViolations: number;
  invariantCheckErrors: number;
  treasuryOk: boolean;
  treasurySkipped: boolean;
  treasuryDriftCents: number | null;
  staleReservations: number;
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
    invariantCheckErrors: invariantResult.checkErrors,
    treasuryOk: treasury.ok,
    treasurySkipped: treasury.skipped,
    treasuryDriftCents: treasury.driftCents,
    staleReservations: staleReservations.length,
  };
}
