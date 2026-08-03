/**
 * Escrow epic (U3) — cycle-close reservation + HOLD gating (spec §3.3/§3.4/D2).
 *
 * This file owns the INTEGRATION between `closePayCycle`'s existing
 * boundary-lock transaction (lib/pay-cycle-service.ts) and U1's reservation
 * primitives (lib/escrow/reservation.ts). U1 explicitly documents this split
 * in schema.prisma's EscrowReservation doc comment: "spec §2.3/§3.3 — U3 owns
 * the close-time write path; [U1] owns only the table + the create/consume/
 * release primitives." Nothing here duplicates U1's bucket-mutation logic —
 * `evaluateEscrowCloseGate` delegates entirely to `createEscrowReservationInTx`
 * and classifies its typed failure modes into a HELD decision.
 *
 * Reserve-at-close (D2, spec §3.4): called ONCE per close attempt, inside the
 * SAME boundary-locked tx that recomputes PayCycleEntry and would otherwise
 * mint Payment rows — so a reservation this function creates and a later
 * throw in that SAME tx roll back together for free (Prisma transaction
 * atomicity). No separate "undo" path is needed for a failed close attempt.
 */
import { Prisma } from "@prisma/client";
import { createHash } from "crypto";
import {
  EscrowAccountFrozenError,
  EscrowAccountNotFoundError,
  InsufficientEscrowError,
} from "@/lib/escrow/errors";
import { getEscrowAccountByBrandId } from "@/lib/escrow/account";
import {
  createEscrowReservationInTx,
  releaseEscrowReservationInTx,
  type CreateEscrowReservationInput,
} from "@/lib/escrow/reservation";
import {
  createEscrowMaturityReservationInTx,
  growEscrowMaturityReservationInTx,
  type CreateEscrowMaturityReservationInput,
} from "@/lib/escrow/maturity-reservation";
import type { PrismaTx } from "@/lib/escrow/tx";
import { decrypt } from "@/lib/encrypt";
import { fingerprintDestination } from "@/lib/payout/creator-payout-info-audit";
import { parseWiseEmail } from "@/lib/payout/wise-eligibility";

/**
 * Round-2 C2 (CRITICAL, era mutual exclusion) — thrown when a cycle's escrow
 * commitment and the brand's CURRENT `escrowEnabled` flag disagree in the
 * dangerous direction: an OPEN or CONSUMED EscrowReservation already exists
 * for this payCycleId (money is or was held/paid via escrow) but the flag is
 * now off. Falling through to the legacy close path here would pull REAL
 * money from the brand's own Connect/Wise/PayPal accounts on top of the
 * escrow hold that already exists for the SAME cycle — a double-pay. The
 * mirror direction (a legacy-funded cycle, PayCycleFunding already exists,
 * whose brand is NOW escrow-enabled) does NOT throw — spec §2.6 says that
 * cycle must keep draining on the old path, so closePayCycle just skips the
 * escrow branch for it silently (see `escrowActiveForThisCycle` in
 * lib/pay-cycle-service.ts).
 */
export class EscrowEraMismatchError extends Error {
  constructor(
    public readonly payCycleId: string,
    public readonly reservationStatus: string,
  ) {
    super(
      `Pay cycle ${payCycleId} has a ${reservationStatus} EscrowReservation but the ` +
        `brand's escrowEnabled flag is now off — refusing the legacy close path ` +
        `(would double-pay). Re-enable escrow for this brand or resolve the ` +
        `reservation first.`,
    );
    this.name = "EscrowEraMismatchError";
  }
}

/**
 * Sum a set of recomputed PayCycleEntry rows' `totalPay` (Decimal dollars,
 * `.db.Decimal(12,2)`) into integer cents — the "owed total" spec §3.3 step 1
 * asks the close to compute. Mirrors `decimalToCents`
 * (lib/stripe/connect-payouts-worker.ts:112, not exported) rather than
 * importing it: summing the Decimals FIRST and rounding ONCE avoids
 * accumulating a penny of per-entry rounding drift across a large roster.
 */
export function computeOwedCents(
  entries: ReadonlyArray<{ totalPay: Prisma.Decimal }>,
): number {
  const totalDollars = entries.reduce(
    (sum, e) => sum.add(e.totalPay),
    new Prisma.Decimal(0),
  );
  return totalDollars.mul(100).toDecimalPlaces(0).toNumber();
}

export type EscrowCloseGateResult =
  | {
      /** Nothing to reserve (owedCents <= 0) or the reservation was created
       * successfully — the caller proceeds to close the cycle normally. */
      outcome: "PROCEED";
      owedCents: number;
      reservation: Awaited<ReturnType<typeof createEscrowReservationInTx>> | null;
    }
  | {
      /** availableCents can't cover owedCents (or the account is FROZEN / has
       * never been created). The caller must HOLD the cycle instead of
       * closing it — no Payment rows, no reservation, no money moves. */
      outcome: "HELD";
      owedCents: number;
      availableCents: number;
      shortfallCents: number;
      /** Why: "NO_ACCOUNT" (brand escrow-enabled but never deposited),
       * "FROZEN" (negative-balance guard tripped — needs owner attention, not
       * just a top-up), or "INSUFFICIENT" (the ordinary short-balance case). */
      reason: "NO_ACCOUNT" | "FROZEN" | "INSUFFICIENT";
    };

/**
 * Spec §3.3 steps 1-4, called from INSIDE closePayCycle's boundary-lock tx
 * with the entries just recomputed under that lock. Idempotent on
 * `payCycleId` (delegated to `createEscrowReservationInTx`): a retried close
 * for a cycle that already has an OPEN reservation returns that SAME row
 * rather than double-reserving — this is what makes "top up, retry close"
 * safe even if a caller somehow re-enters PROCEED for an already-reserved
 * cycle.
 */
export async function evaluateEscrowCloseGate(
  tx: PrismaTx,
  input: {
    brandId: string;
    payCycleId: string;
    owedCents: number;
  },
): Promise<EscrowCloseGateResult> {
  const { brandId, payCycleId, owedCents } = input;

  if (owedCents <= 0) {
    return { outcome: "PROCEED", owedCents, reservation: null };
  }

  const account = await getEscrowAccountByBrandId(brandId, tx);
  if (!account) {
    return {
      outcome: "HELD",
      owedCents,
      availableCents: 0,
      shortfallCents: owedCents,
      reason: "NO_ACCOUNT",
    };
  }

  // Round 2 (U1 H14/M4): brandId is server-derived from the account inside
  // createEscrowReservationInTx now, not a caller input — and the idempotency
  // short-circuit there REJECTS (ReservationNotOpenError /
  // ReservationAmountMismatchError) a non-OPEN or amount-mismatched existing
  // row instead of silently returning it, so this function no longer needs
  // its own post-hoc "is it really OPEN" guard — a returned reservation is
  // guaranteed OPEN or the call already threw.
  const reservationInput: CreateEscrowReservationInput = {
    escrowAccountId: account.id,
    payCycleId,
    amountCents: owedCents,
  };

  try {
    const reservation = await createEscrowReservationInTx(tx, reservationInput);
    return { outcome: "PROCEED", owedCents, reservation };
  } catch (err) {
    if (err instanceof InsufficientEscrowError) {
      return {
        outcome: "HELD",
        owedCents,
        availableCents: err.haveCents,
        shortfallCents: err.requestedCents - err.haveCents,
        reason: "INSUFFICIENT",
      };
    }
    if (err instanceof EscrowAccountFrozenError) {
      return {
        outcome: "HELD",
        owedCents,
        availableCents: account.availableCents,
        shortfallCents: owedCents,
        reason: "FROZEN",
      };
    }
    if (err instanceof EscrowAccountNotFoundError) {
      // Unreachable in practice (we just read `account` above under this same
      // tx), kept as a defensive fallback rather than letting a TOCTOU throw
      // an unhandled error out of the close tx.
      return {
        outcome: "HELD",
        owedCents,
        availableCents: 0,
        shortfallCents: owedCents,
        reason: "NO_ACCOUNT",
      };
    }
    // StaleEscrowVersionError, ReservationNotOpenError (an existing row for
    // this payCycleId is CONSUMED/RELEASED — a genuinely stale/terminal
    // reservation, not a fresh retry), ReservationAmountMismatchError (the
    // recomputed owedCents no longer matches an existing OPEN reservation's
    // amount — a legitimate resize U1's primitives don't support), and
    // anything else are DELIBERATELY not caught here — each propagates out
    // of this function, out of closePayCycle's tx callback, and rolls the
    // ENTIRE close back (Prisma transaction atomicity: no Payment rows, no
    // status flip, nothing partially committed). This is the "fails closed"
    // half of spec §3.3's guarantee: "the reserve step is a guarded decrement
    // (fails closed on a stale version), so two concurrent closes can't both
    // reserve the same dollars" — generalized here to every case where
    // silently reusing/resizing an existing reservation would risk acting on
    // the WRONG figure. On real Postgres the per-account advisory lock
    // (acquireEscrowAccountLock, taken as createEscrowReservationInTx's
    // FIRST statement) fully serializes two closes against the SAME
    // EscrowAccount, so the version race should be unreachable there; it is
    // the verified fallback for whatever narrow window remains (see
    // cycle-close.test.ts's concurrent-calls case, which forces the race
    // directly against the lock-less unit-test fake). The caller (the pay-
    // cycles close route) surfaces any of these as a plain 500 — safe to
    // retry, since nothing committed.
    throw err;
  }
}

export type MaturitySettlementGateResult =
  | {
      /** Nothing to reserve (owedCents <= 0) or the reservation was created
       * successfully — the caller proceeds to settle normally. */
      outcome: "PROCEED";
      owedCents: number;
      reservation: Awaited<ReturnType<typeof createEscrowMaturityReservationInTx>> | null;
    }
  | {
      /** Mirrors EscrowCloseGateResult's HELD branch exactly, for the SAME 3
       * reasons — a maturity settlement can be HELD independently of the
       * cycle's own close-time reservation (which was released/consumed long
       * ago): the brand's escrow balance at settle time is what matters, not
       * what it was at close. */
      outcome: "HELD";
      owedCents: number;
      availableCents: number;
      shortfallCents: number;
      reason: "NO_ACCOUNT" | "FROZEN" | "INSUFFICIENT";
    };

/**
 * Pay stack 3 (cycle payout maturity window) — the settlement-track mirror
 * of {@link evaluateEscrowCloseGate}, called from INSIDE
 * settleCycleMaturity's boundary-lock tx once a PayCycleMaturitySettlement's
 * computed totalDeltaCents is known. Idempotent on `settlementId` (delegated
 * to createEscrowMaturityReservationInTx): a retried settle for a settlement
 * that already has an OPEN maturity reservation for the SAME amount returns
 * that same row rather than double-reserving.
 *
 * No clawback (owner ruling, brief §edge-cases): a HELD outcome here never
 * reduces owedCents — the caller (settleCycleMaturity) must flip the
 * settlement to HELD and leave it for a retry once the brand's escrow
 * balance recovers, exactly like a HELD pay-cycle close leaves the cycle
 * OPEN for a retried close. It never pays a partial amount either.
 */
export async function evaluateMaturitySettlementGate(
  tx: PrismaTx,
  input: {
    brandId: string;
    settlementId: string;
    owedCents: number;
  },
): Promise<MaturitySettlementGateResult> {
  const { brandId, settlementId, owedCents } = input;

  if (owedCents <= 0) {
    return { outcome: "PROCEED", owedCents, reservation: null };
  }

  const account = await getEscrowAccountByBrandId(brandId, tx);
  if (!account) {
    return {
      outcome: "HELD",
      owedCents,
      availableCents: 0,
      shortfallCents: owedCents,
      reason: "NO_ACCOUNT",
    };
  }

  const reservationInput: CreateEscrowMaturityReservationInput = {
    escrowAccountId: account.id,
    settlementId,
    amountCents: owedCents,
  };

  try {
    const reservation = await createEscrowMaturityReservationInTx(tx, reservationInput);
    return { outcome: "PROCEED", owedCents, reservation };
  } catch (err) {
    if (err instanceof InsufficientEscrowError) {
      return {
        outcome: "HELD",
        owedCents,
        availableCents: err.haveCents,
        shortfallCents: err.requestedCents - err.haveCents,
        reason: "INSUFFICIENT",
      };
    }
    if (err instanceof EscrowAccountFrozenError) {
      return {
        outcome: "HELD",
        owedCents,
        availableCents: account.availableCents,
        shortfallCents: owedCents,
        reason: "FROZEN",
      };
    }
    if (err instanceof EscrowAccountNotFoundError) {
      // Unreachable in practice (we just read `account` above under this same
      // tx) — same defensive fallback as evaluateEscrowCloseGate.
      return {
        outcome: "HELD",
        owedCents,
        availableCents: 0,
        shortfallCents: owedCents,
        reason: "NO_ACCOUNT",
      };
    }
    // Everything else (StaleEscrowVersionError,
    // MaturityReservationNotOpenError, MaturityReservationAmountMismatchError,
    // etc.) propagates and rolls the settle tx back — same "fails closed"
    // posture evaluateEscrowCloseGate documents above.
    throw err;
  }
}

/**
 * Rolling settlement — the WAVE-aware escrow gate. A settlement is now settled
 * in successive waves (a partial wave each time a later cycle closes while the
 * window is open, then a final wave once it ends), but the reservation is
 * UNIQUE on settlementId. So the FIRST wave delegates to
 * {@link evaluateMaturitySettlementGate} (create-at-settle); a SUBSEQUENT wave
 * GROWS the existing reservation by only the shortfall between this wave's
 * owedCents and whatever the reservation still has un-consumed (a prior wave's
 * dispatch reversal may have re-opened some), then returns the grown row so the
 * caller consumes owedCents under a wave-scoped ledger key.
 *
 * Fails closed identically: a NO_ACCOUNT / FROZEN / INSUFFICIENT condition
 * returns HELD (the caller flips the settlement HELD and leaves it for a
 * retry), never a partial pay. HELD numbers stay coherent — availableCents is
 * reported as the total USABLE toward this wave (un-consumed remaining + free
 * balance) so availableCents + shortfallCents == owedCents.
 */
export async function evaluateMaturityWaveGate(
  tx: PrismaTx,
  input: {
    brandId: string;
    settlementId: string;
    owedCents: number;
  },
): Promise<MaturitySettlementGateResult> {
  const { brandId, settlementId, owedCents } = input;

  if (owedCents <= 0) {
    return { outcome: "PROCEED", owedCents, reservation: null };
  }

  const existing = await tx.escrowMaturityReservation.findUnique({ where: { settlementId } });
  if (!existing) {
    // First wave — create-at-settle, byte-for-byte the pre-rolling behaviour.
    return evaluateMaturitySettlementGate(tx, input);
  }

  const account = await getEscrowAccountByBrandId(brandId, tx);
  if (!account) {
    return {
      outcome: "HELD",
      owedCents,
      availableCents: 0,
      shortfallCents: owedCents,
      reason: "NO_ACCOUNT",
    };
  }

  const remaining = existing.amountCents - existing.consumedCents - existing.releasedCents;
  const topUpCents = Math.max(0, owedCents - remaining);
  if (topUpCents === 0) {
    // The reservation already holds enough un-consumed to cover this wave
    // (invariant: remaining > 0 ⟹ status OPEN) — no growth needed.
    return { outcome: "PROCEED", owedCents, reservation: existing };
  }

  try {
    const grown = await growEscrowMaturityReservationInTx(tx, {
      escrowAccountId: account.id,
      settlementId,
      additionalCents: topUpCents,
    });
    return { outcome: "PROCEED", owedCents, reservation: grown };
  } catch (err) {
    if (err instanceof InsufficientEscrowError) {
      const usable = remaining + err.haveCents;
      return {
        outcome: "HELD",
        owedCents,
        availableCents: usable,
        shortfallCents: owedCents - usable,
        reason: "INSUFFICIENT",
      };
    }
    if (err instanceof EscrowAccountFrozenError) {
      const usable = remaining + account.availableCents;
      return {
        outcome: "HELD",
        owedCents,
        availableCents: usable,
        shortfallCents: owedCents - usable,
        reason: "FROZEN",
      };
    }
    if (err instanceof EscrowAccountNotFoundError) {
      return {
        outcome: "HELD",
        owedCents,
        availableCents: remaining,
        shortfallCents: owedCents - remaining,
        reason: "NO_ACCOUNT",
      };
    }
    throw err;
  }
}

/**
 * Thrown by {@link releasePayCycleReservation} when the reservation has
 * un-reversed CONSUMED legs (round 2, coordinator directive: "reservation-
 * release semantics on cycle cancel must not release a reservation with
 * un-reversed consumed legs"). `consumedCents > 0` means at least one
 * PAYOUT/PAYOUT_FEE ledger debit already fired against this reservation —
 * real money left the account for those creators. A caller here must first
 * reverse every leg it wants un-done via a PAYOUT_REVERSAL ledger entry
 * (lib/escrow/ledger.ts's `postLedgerEntryInTx`, round 2 H1 — the disbursement
 * router's tool, not this file's), THEN release whatever remains un-consumed.
 * Refusing here rather than silently releasing only the untouched remainder
 * keeps the caller from mistaking "cancelled" for "nothing was ever paid."
 */
export class ReservationHasConsumedLegsError extends Error {
  constructor(
    public readonly reservationId: string,
    public readonly consumedCents: number,
  ) {
    super(
      `EscrowReservation ${reservationId} has ${consumedCents}c already CONSUMED ` +
        `(paid out) — reverse those legs via a PAYOUT_REVERSAL ledger entry before ` +
        `releasing the reservation, so a cancel can never silently discard the record ` +
        `of money that already left the account.`,
    );
    this.name = "ReservationHasConsumedLegsError";
  }
}

/**
 * Spec: "Reservation release on cycle cancel/failure." No code path in the
 * current codebase cancels an already-CLOSED pay cycle (grep confirms no
 * DELETE/cancel route exists under app/api/brand/pay-cycles/[id]/ — the close
 * flow's OWN reservation-then-mint attempt is protected for free by the
 * boundary-lock tx's atomicity: a throw anywhere after `evaluateEscrowCloseGate`
 * returns PROCEED rolls the reservation create back with everything else, and
 * a HELD outcome never creates one to begin with). `cancelHeldPayCycle`
 * (lib/pay-cycle-service.ts, round 2) is the one caller today — a HELD cycle
 * never has a reservation in this unit's design (HELD is reached BEFORE one
 * is ever created), so this is a no-op there in practice; it stays a general,
 * defensively-guarded primitive for whichever FUTURE unit's cancel/failure
 * path needs it against an ALREADY-reserved (possibly partially consumed)
 * cycle.
 *
 * A thin, payCycleId-scoped wrapper over U1's `releaseEscrowReservationInTx`
 * so a caller never needs to know the reservation's id, just the cycle's.
 * tx-composable BY DESIGN (unlike a stand-alone wrapper that opens its own
 * transaction) so a future "cancel this cycle" caller can release the
 * reservation in the SAME transaction as whatever else cancelling entails
 * (e.g. flipping the PayCycle's own status) — one atomic unit, not two.
 * No-ops (returns null) when the cycle has no OPEN reservation (never
 * reserved, or already fully CONSUMED/RELEASED) rather than throwing, so a
 * caller can call it unconditionally on "cancel this cycle" without
 * pre-checking state. Throws {@link ReservationHasConsumedLegsError} instead
 * of releasing when the reservation has ANY consumed cents — see that
 * error's doc comment.
 */
export async function releasePayCycleReservation(
  tx: PrismaTx,
  payCycleId: string,
): Promise<Awaited<ReturnType<typeof releaseEscrowReservationInTx>> | null> {
  const reservation = await tx.escrowReservation.findUnique({
    where: { payCycleId },
    select: { id: true, status: true, consumedCents: true },
  });
  if (!reservation || reservation.status !== "OPEN") return null;
  if (reservation.consumedCents > 0) {
    throw new ReservationHasConsumedLegsError(reservation.id, reservation.consumedCents);
  }
  return releaseEscrowReservationInTx(tx, {
    reservationId: reservation.id,
    // Round 2 (U1 M2): release now requires its OWN idempotency key (no
    // ledger line to dedupe against). Deterministic per reservation — a
    // "cancel the whole cycle" release is a single, one-shot, full-remaining
    // release, so there is only ever ONE such event per reservation to key.
    idempotencyKey: `escrow-cycle-release:${reservation.id}:cancel`,
  });
}

export interface PayoutDestinationDigestInput {
  brandId: string;
  creatorIds: readonly string[];
  /** Creators resolved to the Connect lane THIS close — looked up via
   * ConnectedPayoutAccount.stripeAccountId instead of CreatorPayoutInfo.
   * ALWAYS produce this with {@link resolveConnectLaneCreatorIds}; see its
   * doc comment for why any second definition is a permanent hold. */
  connectLaneCreatorIds: ReadonlySet<string>;
}

/** Mirrors the inline parser in app/api/brand/payments/[id]/payout/paypal and
 * lib/escrow/disburse.ts — no shared export exists for it (only Wise's
 * parseWiseEmail is exported), so it is kept local and structurally identical. */
function parsePaypalEmail(encryptedDetails: string): string | undefined {
  try {
    const parsed = JSON.parse(decrypt(encryptedDetails));
    if (parsed && typeof parsed === "object") {
      const email = (parsed as { paypalEmail?: unknown }).paypalEmail;
      if (typeof email === "string" && email.trim().length > 0) {
        return email.trim();
      }
    }
  } catch {
    /* corrupted / undecryptable details -> treat as no email */
  }
  return undefined;
}

/**
 * THE definition of "this creator is on the Connect lane" for
 * {@link computePayoutDestinationDigest} — the ONE function BOTH sides of the
 * freeze/verify pair must call.
 *
 * ── WHY THIS IS SHARED RATHER THAN COMPUTED PER CALLER ──────────────────────
 * The digest is a verify-by-recompute mechanism: `closePayCycle` freezes it
 * onto `PayCycle.escrowDestinationDigest`, and `disburseEscrowCycle` recomputes
 * it from current state and refuses to pay on a mismatch. That only works if
 * the two computations are the SAME computation. They were not.
 *
 * Close used to pass `new Set(partition.connect)` from `partitionCreatorsByRail`
 * (lib/payout/rail-resolution.ts) — a purely MEMBERSHIP-driven decision: the
 * creator's `rail` override plus their auto-payout toggle, which never consults
 * `ConnectedPayoutAccount` at all. Disburse resolved the lane the way the escrow
 * router ACTUALLY routes money (`partitionByRail` in lib/escrow/disburse.ts):
 * a `CreatorPayoutInfo` naming WISE/PAYPAL with a usable email wins, otherwise a
 * READY `ConnectedPayoutAccount` puts the creator on Connect.
 *
 * For a creator who has onboarded Stripe Connect but has no rail override, the
 * two disagree, and the digest emits a materially different line per side
 * (`<id>:CONNECT:sha256(CONNECT:acct)` vs `<id>:NONE:NONE`). The hashes then
 * cannot match, `verifyDestinationDigest` returns not-ok, and every disburse
 * tick skips with DESTINATION_DRIFT — deterministically, so forever. It fails
 * CLOSED (money held plus a CRITICAL alert) rather than toward a wrong payment,
 * but it is a permanent, self-inflicted hold on the first escrow cycle that has
 * a Connect-onboarded creator.
 *
 * The escrow router's definition is the correct one, because it is the one that
 * decides where the money actually goes.
 *
 * Deliberately independent of current `Payment` status: the digest covers EVERY
 * payable creator frozen at close, including ones already paid, not just the
 * unpaid candidates `partitionByRail` happens to see on this tick.
 *
 * `db` accepts a transaction client so close can resolve the lane inside its
 * boundary-locked tx (same DB snapshot as the digest it stamps) and disburse can
 * pass the plain client.
 */
export async function resolveConnectLaneCreatorIds(
  db: PrismaTx,
  input: { brandId: string; creatorIds: readonly string[] },
): Promise<Set<string>> {
  const ids = [...input.creatorIds];
  if (ids.length === 0) return new Set();
  const [payoutInfos, connectedAccounts] = await Promise.all([
    db.creatorPayoutInfo.findMany({
      where: { brandId: input.brandId, creatorId: { in: ids } },
      select: { creatorId: true, method: true, details: true },
    }),
    db.connectedPayoutAccount.findMany({
      where: { userId: { in: ids }, status: "READY" },
      select: { userId: true },
    }),
  ]);
  const infoByCreator = new Map(payoutInfos.map((i) => [i.creatorId, i]));
  const readyConnect = new Set(connectedAccounts.map((a) => a.userId));
  const connectLane = new Set<string>();
  for (const creatorId of ids) {
    const info = infoByCreator.get(creatorId);
    if (info?.method === "WISE" && parseWiseEmail(info.details)) continue;
    if (info?.method === "PAYPAL" && parsePaypalEmail(info.details)) continue;
    if (readyConnect.has(creatorId)) connectLane.add(creatorId);
  }
  return connectLane;
}

/**
 * Round-2 H13 — per-creator payout DESTINATION, frozen at close time into a
 * single digest (persisted on `PayCycle.escrowDestinationDigest`) so U4 (the
 * disbursement router, a later unit) can verify at ACTUAL send time that no
 * creator's destination drifted between close and send: recompute this SAME
 * digest from the CURRENT DB state and compare; a mismatch means at least
 * one creator's destination changed post-close, and U4 must refuse the
 * drifted leg(s) rather than pay a destination nobody verified at close.
 *
 * Verify-by-recompute (never store-a-copy of the raw destination): mirrors
 * the EXISTING connectPlanDigest / wiseEligibleSetDigest pattern already in
 * lib/pay-cycle-service.ts. Per-creator fingerprints for Wise/PayPal reuse
 * the EXISTING keyed-HMAC primitive verbatim
 * (lib/payout/creator-payout-info-audit.ts's `fingerprintDestination`, built
 * on lib/payout/recipient-fingerprint.ts) — this function never touches
 * either shared module, just calls them. Connect has no equivalent existing
 * fingerprint (its "destination" is a plaintext `stripeAccountId` column, not
 * an encrypted blob) — it gets a plain SHA-256 of the account id, opaque
 * output either way, never a raw destination in the digest input.
 *
 * A creator with NO destination on file yet (no CreatorPayoutInfo /
 * ConnectedPayoutAccount row) still gets a stable "NONE" fingerprint — so a
 * creator who ADDS payout info between close and send is ALSO detected as
 * drift (U4 must not silently start paying a destination that didn't exist
 * at close either).
 */
export async function computePayoutDestinationDigest(
  tx: PrismaTx,
  input: PayoutDestinationDigestInput,
): Promise<string> {
  const { brandId, creatorIds, connectLaneCreatorIds } = input;
  if (creatorIds.length === 0) {
    return createHash("sha256").update("v1\nEMPTY").digest("hex");
  }

  const connectIds = creatorIds.filter((id) => connectLaneCreatorIds.has(id));
  const otherIds = creatorIds.filter((id) => !connectLaneCreatorIds.has(id));

  const [connectAccounts, payoutInfos] = await Promise.all([
    connectIds.length > 0
      ? tx.connectedPayoutAccount.findMany({
          where: { userId: { in: connectIds } },
          select: { userId: true, stripeAccountId: true },
        })
      : Promise.resolve([] as Array<{ userId: string; stripeAccountId: string }>),
    otherIds.length > 0
      ? tx.creatorPayoutInfo.findMany({
          where: { creatorId: { in: otherIds }, brandId },
          select: { creatorId: true, method: true, details: true },
        })
      : Promise.resolve(
          [] as Array<{ creatorId: string; method: string; details: string }>,
        ),
  ]);

  const connectByCreator = new Map(connectAccounts.map((a) => [a.userId, a.stripeAccountId]));
  const infoByCreator = new Map(payoutInfos.map((p) => [p.creatorId, p]));

  const lines: string[] = [];
  for (const creatorId of connectIds) {
    const stripeAccountId = connectByCreator.get(creatorId);
    const fp = stripeAccountId
      ? createHash("sha256").update(`CONNECT:${stripeAccountId}`).digest("hex")
      : "NONE";
    lines.push(`${creatorId}:CONNECT:${fp}`);
  }
  for (const creatorId of otherIds) {
    const info = infoByCreator.get(creatorId);
    let details: { paypalEmail?: string; wiseEmail?: string; wisePaymentLink?: string } | undefined;
    if (info?.details) {
      try {
        details = JSON.parse(decrypt(info.details));
      } catch {
        // Corrupt/undecryptable → treated as "no destination" below, same as
        // a missing CreatorPayoutInfo row.
        details = undefined;
      }
    }
    const fp = fingerprintDestination(info?.method ?? null, details) ?? "NONE";
    lines.push(`${creatorId}:${info?.method ?? "NONE"}:${fp}`);
  }

  const canonical = ["v1", ...lines.sort()].join("|");
  return createHash("sha256").update(canonical).digest("hex");
}
