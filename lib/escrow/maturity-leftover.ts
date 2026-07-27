/**
 * Leftover EscrowMaturityReservation detection + the ONLY safe way to release
 * one.
 *
 * ── WHAT A LEFTOVER IS ─────────────────────────────────────────────────────
 * A maturity reservation holds `remaining = amountCents - consumedCents -
 * releasedCents` cents of a brand's escrow in `reservedCents`. On the happy
 * path that number is 0 the instant the settle wave commits: the same
 * transaction that creates or grows the reservation immediately consumes the
 * wave's owedCents (lib/pay-cycle-service.ts `settleCycleMaturity`).
 *
 * It becomes non-zero again through exactly one path — a definitive dispatch
 * failure. `reopenMaturityEscrowOnFailure` (lib/escrow/maturity-dispatch.ts)
 * posts a MATURITY_PAYOUT_REVERSAL that credits the failed payment's cents
 * back into the reservation and flips it back to OPEN, so a retry can
 * re-consume them. That is correct and intentional. It becomes a LEFTOVER only
 * when the retry never comes and nothing else can ever claim those cents.
 *
 * ── WHY THE RESERVATION ROW CANNOT ANSWER THIS ─────────────────────────────
 * `remaining > 0` is identical in the healthy case ("a retry is about to draw
 * these") and the stranded case ("nobody will ever draw these"). The row
 * carries no intent. The answer lives in TWO other places, and both must be
 * consulted:
 *   1. the SETTLEMENT's status — a non-terminal settlement can still mint a
 *      future wave, and `evaluateMaturityWaveGate` explicitly spends
 *      `remaining` first (`topUpCents = max(0, owedCents - remaining)`), so
 *      those cents are already earmarked;
 *   2. the PAYMENT rows under it — anything not in a terminal state can still
 *      consume.
 *
 * ── THE IN-FLIGHT RULE, AND WHY IT IS ABSOLUTE ─────────────────────────────
 * A payment in PENDING / APPROVED / SENT is NEVER releasable-past. SENT is the
 * dangerous one and it is dangerous for a documented, already-realised reason:
 * an AMBIGUOUS provider outcome (network error/timeout after a transfer was
 * created) deliberately leaves the row SENT, posts NO reversal, and sometimes
 * persists NO provider payout id at all — see
 * app/api/brand/maturity-payments/[id]/payout/wise/route.ts and the header of
 * lib/escrow/wise-reconcile.ts, which states outright that NOTHING PERSISTED
 * IN THE DATABASE distinguishes "a transfer was created and we lost track of
 * it" from "no transfer was ever created". Money may be moving. That same
 * header records the consequence for us directly: when such a transfer is
 * later confirmed COMPLETED, the deferred consume runs against the
 * reservation, and "if the reservation was already fully consumed/released by
 * OTHER legs in the meantime, this throws". Releasing under a SENT row is
 * precisely how that gets triggered.
 *
 * So the rule is: if we cannot PROVE nothing will claim the cents, we leave
 * them reserved. Reserved-but-idle is a reporting problem an operator can see
 * and fix. Released-then-needed is a money problem.
 *
 * ── WHAT WE DELIBERATELY DO NOT DO ─────────────────────────────────────────
 * Nothing in this module runs automatically. The nightly reconciler only
 * REPORTS leftovers (worker/escrow-reconcile.ts is read-only end to end, by
 * its own file-header contract, and this change does not break that). Actually
 * moving money is an explicit operator action via
 * {@link releaseMaturityReservationLeftover}, which re-derives the whole
 * classification UNDER the escrow-account advisory lock before it writes — so
 * a stale reconciler read can never authorise a release on its own.
 */
import { prisma } from "@/lib/prisma";
import { acquireEscrowAccountLock, ESCROW_TX_OPTIONS, type PrismaTx } from "@/lib/escrow/tx";
import { releaseEscrowMaturityReservationInTx } from "@/lib/escrow/maturity-reservation";

/**
 * Settlement statuses after which NO further wave can ever mint payment rows
 * or consume the reservation. `settleCycleMaturity` fast-fails on SETTLED and
 * throws MaturitySettlementNotReadyError on SKIPPED, and
 * `sweepMaturitySettlements` re-reads under its boundary lock and returns
 * early unless the row is PENDING/PARTIAL — so neither writer can revive one.
 */
export const TERMINAL_MATURITY_SETTLEMENT_STATUSES = ["SETTLED", "SKIPPED"] as const;

/**
 * Payment statuses that can still draw from the reservation.
 *
 * PENDING/APPROVED — not yet dispatched; a dispatch will consume.
 * SENT — in flight OR ambiguous. See the file header: this is the state an
 *   AMBIGUOUS Wise outcome parks a payment in, money may genuinely be moving,
 *   and a later confirmation posts a deferred consume against the reservation.
 *
 * CONFIRMED and FAILED are absent deliberately. CONFIRMED is done (its cents
 * are in consumedCents and stay there). FAILED has ALREADY had its cents
 * handed back by the reversal — a FAILED row is the thing that CREATES the
 * leftover, not a claimant on it.
 */
export const CLAIMANT_MATURITY_PAYMENT_STATUSES = ["PENDING", "APPROVED", "SENT"] as const;

/**
 * Why a leftover is or is not safe to release. A discriminated union rather
 * than a boolean so every refusal reports its OWN cause — an operator staring
 * at a stranded balance needs to know whether to chase a payout, wait for a
 * wave, or release.
 */
export type MaturityLeftoverClassification =
  /** `remaining === 0` — the reservation holds nothing. Not a leftover. */
  | { kind: "NO_LEFTOVER" }
  /**
   * The settlement can still run another wave, and that wave will spend
   * `remaining` BEFORE reserving anything new (`evaluateMaturityWaveGate`).
   * These cents are earmarked, not stranded. Releasing them would force the
   * next wave to re-reserve from `availableCents` — and HOLD the settlement
   * outright if the balance had dropped in the meantime.
   */
  | { kind: "SETTLEMENT_ACTIVE"; settlementStatus: string; remainingCents: number }
  /**
   * ⛔ A payment under this settlement is in flight or ambiguous. NEVER
   * release. See the file header on the AMBIGUOUS/SENT class.
   */
  | {
      kind: "PAYMENT_IN_FLIGHT";
      remainingCents: number;
      inFlightCount: number;
      inFlightStatuses: string[];
    }
  /**
   * Provably abandoned: the settlement is terminal (no future wave) and no
   * payment under it can still consume. Safe to release.
   */
  | { kind: "RELEASABLE"; remainingCents: number; settlementStatus: string }
  /** The settlement row is missing entirely — a data-integrity anomaly, not a
   * release decision. Report, never act. */
  | { kind: "SETTLEMENT_MISSING"; remainingCents: number };

/** The reservation fields classification needs. Structural so tests and the
 * reconciler can pass plain objects without a Prisma row. */
export interface MaturityLeftoverReservationInput {
  amountCents: number;
  consumedCents: number;
  releasedCents: number;
  status: string;
}

/**
 * PURE claimability decision — no I/O, no clock, no policy beyond the two
 * questions in the file header. Exported so the release path and the
 * reconciler share ONE implementation; a second copy of this reasoning is
 * exactly how the two would drift into disagreeing about whether money is
 * safe to move.
 */
export function classifyMaturityReservationLeftover(params: {
  reservation: MaturityLeftoverReservationInput;
  /** null when the settlement row could not be found. */
  settlementStatus: string | null;
  /** Statuses of every PayCycleMaturityPayment under the settlement. */
  paymentStatuses: readonly string[];
}): MaturityLeftoverClassification {
  const { reservation, settlementStatus, paymentStatuses } = params;

  const remainingCents =
    reservation.amountCents - reservation.consumedCents - reservation.releasedCents;

  // Not a leftover: nothing held, or the row is already terminal. A
  // CONSUMED/RELEASED row is not releasable even if arithmetic said otherwise
  // — releaseEscrowMaturityReservationInTx requires OPEN, and disagreeing with
  // it here would produce a candidate that always throws.
  if (remainingCents <= 0) return { kind: "NO_LEFTOVER" };
  if (reservation.status !== "OPEN") return { kind: "NO_LEFTOVER" };

  if (settlementStatus === null) return { kind: "SETTLEMENT_MISSING", remainingCents };

  // ORDER MATTERS. The in-flight check runs BEFORE the terminal-settlement
  // check, because a terminal settlement can still have a SENT payment under
  // it (the settle wave mints rows PENDING and terminalises the settlement in
  // the SAME transaction — dispatch happens later, so "terminal" says nothing
  // about whether money is moving). Checking terminality first and returning
  // RELEASABLE would release out from under an in-flight payout.
  const inFlight = paymentStatuses.filter((s) =>
    (CLAIMANT_MATURITY_PAYMENT_STATUSES as readonly string[]).includes(s),
  );
  if (inFlight.length > 0) {
    return {
      kind: "PAYMENT_IN_FLIGHT",
      remainingCents,
      inFlightCount: inFlight.length,
      inFlightStatuses: [...new Set(inFlight)].sort(),
    };
  }

  if (!(TERMINAL_MATURITY_SETTLEMENT_STATUSES as readonly string[]).includes(settlementStatus)) {
    return { kind: "SETTLEMENT_ACTIVE", settlementStatus, remainingCents };
  }

  return { kind: "RELEASABLE", remainingCents, settlementStatus };
}

/** A leftover as surfaced by the reconciler. Aggregate/ids only — no amounts
 * tied to a named person. */
export interface MaturityReservationLeftover {
  reservationId: string;
  escrowAccountId: string;
  brandId: string;
  settlementId: string;
  remainingCents: number;
  ageMs: number;
  classification: MaturityLeftoverClassification;
}

/**
 * Every OPEN maturity reservation with un-consumed cents, classified. READ
 * ONLY — this is what the nightly reconciler surfaces. It returns in-flight
 * and still-active ones TOO (they are the states an operator most needs to
 * know are holding money), so callers must filter on
 * `classification.kind === "RELEASABLE"` before proposing any action.
 */
export async function findMaturityReservationLeftovers(
  now: Date = new Date(),
  client: PrismaTx | typeof prisma = prisma,
): Promise<MaturityReservationLeftover[]> {
  const open = await client.escrowMaturityReservation.findMany({
    where: { status: "OPEN" },
    select: {
      id: true,
      escrowAccountId: true,
      brandId: true,
      settlementId: true,
      amountCents: true,
      consumedCents: true,
      releasedCents: true,
      status: true,
      createdAt: true,
      settlement: { select: { status: true, payments: { select: { status: true } } } },
    },
  });

  const out: MaturityReservationLeftover[] = [];
  for (const r of open) {
    const classification = classifyMaturityReservationLeftover({
      reservation: r,
      settlementStatus: r.settlement?.status ?? null,
      paymentStatuses: (r.settlement?.payments ?? []).map((p) => String(p.status)),
    });
    if (classification.kind === "NO_LEFTOVER") continue;
    out.push({
      reservationId: r.id,
      escrowAccountId: r.escrowAccountId,
      brandId: r.brandId,
      settlementId: r.settlementId,
      remainingCents: r.amountCents - r.consumedCents - r.releasedCents,
      ageMs: now.getTime() - r.createdAt.getTime(),
      classification,
    });
  }
  return out;
}

/** Refusal detail from {@link releaseMaturityReservationLeftover}. */
export type MaturityLeftoverReleaseResult =
  | { released: true; amountCents: number; duplicate: boolean }
  | { released: false; reason: MaturityLeftoverClassification };

/**
 * The ONLY safe entry point for releasing a leftover.
 *
 * Re-derives the classification INSIDE the transaction and AFTER taking the
 * escrow-account advisory lock, then releases only on `RELEASABLE`. That
 * ordering is the entire safety argument: the reconciler's read is a snapshot
 * that may be minutes or hours old, and a payment can move PENDING → SENT in
 * between. Re-checking under the same lock every consume/reverse path takes
 * means a release and a dispatch can never both believe they own the cents.
 *
 * Idempotent: a repeated call with the same `idempotencyKey` is acked as a
 * duplicate without mutating a bucket (see
 * `releaseEscrowMaturityReservationInTx`), so a double release is a no-op
 * rather than a second credit.
 *
 * Fails toward LEAVING MONEY RESERVED — every non-RELEASABLE classification,
 * including the "settlement row missing" anomaly, returns `released: false`
 * with the cause rather than throwing or guessing.
 */
export async function releaseMaturityReservationLeftover(params: {
  settlementId: string;
  idempotencyKey: string;
  refType?: string | null;
  refId?: string | null;
}): Promise<MaturityLeftoverReleaseResult> {
  return prisma.$transaction(async (tx) => {
    const reservation = await tx.escrowMaturityReservation.findUnique({
      where: { settlementId: params.settlementId },
      select: {
        id: true,
        escrowAccountId: true,
        amountCents: true,
        consumedCents: true,
        releasedCents: true,
        status: true,
      },
    });
    if (!reservation) return { released: false as const, reason: { kind: "NO_LEFTOVER" as const } };

    // Lock FIRST, then re-read everything the decision depends on. Taking the
    // lock before the authoritative read is what makes this atomic against a
    // concurrent consume/reversal.
    await acquireEscrowAccountLock(tx, reservation.escrowAccountId);

    const locked = await tx.escrowMaturityReservation.findUniqueOrThrow({
      where: { id: reservation.id },
      select: {
        amountCents: true,
        consumedCents: true,
        releasedCents: true,
        status: true,
        settlement: { select: { status: true, payments: { select: { status: true } } } },
      },
    });

    const classification = classifyMaturityReservationLeftover({
      reservation: locked,
      settlementStatus: locked.settlement?.status ?? null,
      paymentStatuses: (locked.settlement?.payments ?? []).map((p) => String(p.status)),
    });
    if (classification.kind !== "RELEASABLE") {
      return { released: false as const, reason: classification };
    }

    const result = await releaseEscrowMaturityReservationInTx(tx, {
      settlementId: params.settlementId,
      amountCents: classification.remainingCents,
      idempotencyKey: params.idempotencyKey,
      refType: params.refType ?? "PayCycleMaturitySettlement",
      refId: params.refId ?? params.settlementId,
    });
    return {
      released: true as const,
      amountCents: classification.remainingCents,
      duplicate: result.duplicate,
    };
  }, ESCROW_TX_OPTIONS);
}
