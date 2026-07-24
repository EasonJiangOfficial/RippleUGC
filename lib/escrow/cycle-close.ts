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
import type { PrismaTx } from "@/lib/escrow/tx";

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

  const reservationInput: CreateEscrowReservationInput = {
    escrowAccountId: account.id,
    // P0 verification suite (merge-coherence fix): U1's round-2 hardening
    // (M4) dropped `brandId` from CreateEscrowReservationInput — the
    // reservation's brandId is ALWAYS server-derived from account.brandId
    // inside createEscrowReservationInTx now, never caller-supplied. This
    // branch's `brandId` local var is unused here as a result (still used
    // above for the account lookup) — U3 was written against a pre-hardening
    // snapshot of U1's API; this call site did not compile against the
    // hardened tip until this fix.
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
    // StaleEscrowVersionError (and anything else) is DELIBERATELY not caught
    // here — it propagates out of this function, out of closePayCycle's tx
    // callback, and rolls the ENTIRE close back (Prisma transaction
    // atomicity: no Payment rows, no status flip, nothing partially
    // committed). This is the "fails closed" half of spec §3.3's guarantee:
    // "the reserve step is a guarded decrement (fails closed on a stale
    // version), so two concurrent closes can't both reserve the same
    // dollars." On real Postgres the per-account advisory lock
    // (acquireEscrowAccountLock, taken as createEscrowReservationInTx's
    // FIRST statement) fully serializes two closes against the SAME
    // EscrowAccount, so this should be unreachable there; it is the
    // verified fallback for whatever narrow window remains (see
    // cycle-close.test.ts's concurrent-calls case, which forces the race
    // directly against the lock-less unit-test fake). The caller (the pay-
    // cycles close route) surfaces it as a plain 500 — safe to retry, since
    // nothing committed.
    throw err;
  }
}

/**
 * Spec: "Reservation release on cycle cancel/failure." No code path in the
 * current codebase cancels an already-CLOSED pay cycle (grep confirms no
 * DELETE/cancel route exists under app/api/brand/pay-cycles/[id]/ — the close
 * flow's OWN reservation-then-mint attempt is protected for free by the
 * boundary-lock tx's atomicity: a throw anywhere after `evaluateEscrowCloseGate`
 * returns PROCEED rolls the reservation create back with everything else, and
 * a HELD outcome never creates one to begin with).
 *
 * This is the ready primitive for whichever FUTURE unit adds that cancel path
 * (or the disbursement router's whole-cycle failure case) — a thin,
 * payCycleId-scoped wrapper over U1's `releaseEscrowReservationInTx` so a
 * caller never needs to know the reservation's id, just the cycle's.
 * tx-composable BY DESIGN (unlike a stand-alone wrapper that opens its own
 * transaction) so a future "cancel this cycle" caller can release the
 * reservation in the SAME transaction as whatever else cancelling entails
 * (e.g. flipping the PayCycle's own status) — one atomic unit, not two.
 * No-ops (returns null) when the cycle has no OPEN reservation (never
 * reserved, or already CONSUMED/RELEASED) rather than throwing, so a caller
 * can call it unconditionally on "cancel this cycle" without pre-checking
 * state.
 */
export async function releasePayCycleReservation(
  tx: PrismaTx,
  payCycleId: string,
): Promise<Awaited<ReturnType<typeof releaseEscrowReservationInTx>> | null> {
  const reservation = await tx.escrowReservation.findUnique({
    where: { payCycleId },
    select: { id: true, status: true },
  });
  if (!reservation || reservation.status !== "OPEN") return null;
  // P0 verification suite (merge-coherence fix): U1's round-2 hardening (M2)
  // made `idempotencyKey` REQUIRED on ReleaseEscrowReservationInput (release
  // has no ledger entry to dedupe against, so it needs its own idempotency
  // mechanism — see reservation.ts's EscrowReservationReleaseEvent). This
  // call site (still unreachable in production today — no caller cancels an
  // already-CLOSED cycle; see this function's doc comment) predates that
  // hardening and did not compile against it. `payCycleId` is a stable,
  // natural key for "release the WHOLE cycle's reservation" — a retried call
  // for the same cycle is a safe no-op ack via the SAME mechanism every other
  // release call site uses.
  return releaseEscrowReservationInTx(tx, {
    reservationId: reservation.id,
    idempotencyKey: `release:paycycle:${payCycleId}:full`,
  });
}
