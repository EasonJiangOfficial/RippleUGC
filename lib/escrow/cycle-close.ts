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
import type { PrismaTx } from "@/lib/escrow/tx";
import { decrypt } from "@/lib/encrypt";
import { fingerprintDestination } from "@/lib/payout/creator-payout-info-audit";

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
 * Round-2 (found while implementing C2) — U1's `createEscrowReservationInTx`
 * idempotency check returns ANY existing row for `payCycleId`, regardless of
 * status (lib/escrow/reservation.ts: `if (existing) { ...; return existing; }`).
 * A RELEASED or CONSUMED row returned that way is NOT a valid "PROCEED"
 * signal — the money it once held is gone (paid out) or back in
 * availableCents (released), so treating it as an open hold would let
 * closePayCycle mint Payment rows against a reservation that isn't actually
 * reserving anything. Thrown by `evaluateEscrowCloseGate` when this happens;
 * fails the WHOLE close closed (see the StaleEscrowVersionError note below)
 * rather than silently mis-treating stale state as fresh. This is exactly
 * the gap U1's round-2 "reopen" primitive is meant to close (re-open a
 * RELEASED reservation with a freshly-recomputed amount instead of bailing);
 * until that primitive lands, this is the safe fail-closed placeholder.
 */
export class StaleReservationStateError extends Error {
  constructor(
    public readonly payCycleId: string,
    public readonly reservationStatus: string,
  ) {
    super(
      `Pay cycle ${payCycleId} has a ${reservationStatus} EscrowReservation (not OPEN) ` +
        `on a retried close — this needs U1's reopen primitive (not yet available) to ` +
        `safely resume. Refusing to proceed rather than mis-treat stale state as a ` +
        `fresh reserve.`,
    );
    this.name = "StaleReservationStateError";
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

  const reservationInput: CreateEscrowReservationInput = {
    escrowAccountId: account.id,
    brandId,
    payCycleId,
    amountCents: owedCents,
  };

  try {
    const reservation = await createEscrowReservationInTx(tx, reservationInput);
    // See StaleReservationStateError's doc comment: the idempotency
    // short-circuit inside createEscrowReservationInTx returns ANY existing
    // row for this payCycleId, not just an OPEN one. Only OPEN is a valid
    // PROCEED signal.
    if (reservation.status !== "OPEN") {
      throw new StaleReservationStateError(payCycleId, reservation.status);
    }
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
  return releaseEscrowReservationInTx(tx, { reservationId: reservation.id });
}

export interface PayoutDestinationDigestInput {
  brandId: string;
  creatorIds: readonly string[];
  /** Creators resolved to the Connect lane THIS close — looked up via
   * ConnectedPayoutAccount.stripeAccountId instead of CreatorPayoutInfo. */
  connectLaneCreatorIds: ReadonlySet<string>;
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
