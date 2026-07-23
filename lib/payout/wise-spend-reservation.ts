/**
 * Durable per-brand Wise SPEND reservation (spec 3.3/§5, gap G5/G8).
 *
 * A `WiseSpendReservation` is the cross-process ledger entry that makes per-brand Wise
 * spend all-or-nothing. Under the per-brand advisory lock (`wise-brand-lock.ts`) a
 * writer — the automatic batch OR the manual "Pay Now" — sums every OTHER active
 * (PENDING|COMMITTED) reservation for the brand, and only reserves the whole batch when
 * the preflighted available balance covers `existingReserved + thisBatch`. Because the
 * decision + the write happen atomically under the lock, a peer that later takes the
 * lock sees this durable reservation and declines rather than passing the SAME balance
 * snapshot a second time (the G5 partial-cycle race).
 *
 * Lifecycle:
 *   - `acquireBatchSpendReservation` — take the lock, compare balance vs the ledger,
 *     create/refresh a PENDING reservation covering the WHOLE batch (or decline).
 *   - `commitReservation` — after the send pass moved (or may have moved) money: the
 *     reservation stays as a durable COMMITTED hold so a concurrent process can't
 *     re-spend the same balance and so it is provable which spend was claimed.
 *   - `releaseReservation` — the reservation is unused (nothing sent / declined): free
 *     the hold immediately so the brand's next cycle sees the balance again.
 *
 * COMMITTED holds are RELEASED by the reconciliation sweep once the underlying transfers
 * CONFIRM (the real Wise balance then reflects the debit) — that lives in the separate
 * cursor-based reconciliation unit, not here.
 *
 * Never imported into the Next.js app? — NO: unlike `wise-batch.ts` this module is
 * deliberately app-safe (imports only prisma + the lock), so the manual Pay-Now route
 * can share the SAME reservation primitive as the worker batch.
 */
import { prisma } from "@/lib/prisma";
import { acquireWiseBrandSpendLock } from "@/lib/payout/wise-brand-lock";

export interface AcquireBatchReservationArgs {
  brandId: string;
  /** The cycle whose WHOLE eligible spend this reservation covers. */
  payCycleId: string;
  /** Integer cents — the whole batch total. Never a float. */
  amountCents: number;
  /**
   * The preflighted AVAILABLE USD balance in integer cents, or `null` when the balance
   * probe failed. A null balance FAILS CLOSED (unknown → reserve nothing) so an
   * unreadable balance can never authorize a spend.
   */
  availableBalanceCents: number | null;
}

export type AcquireBatchReservationResult =
  | {
      ok: true;
      reservationId: string;
      availableCents: number;
      reservedByOthersCents: number;
    }
  | {
      ok: false;
      reason: "insufficient" | "unknown_balance";
      availableCents: number | null;
      requiredCents: number;
      reservedByOthersCents: number;
    };

/** Active reservation states that HOLD balance (a RELEASED one frees it). */
const ACTIVE_STATES = ["PENDING", "COMMITTED"] as const;

/**
 * Take the per-brand advisory lock and, atomically inside that txn, decide whether the
 * whole batch can be reserved against the preflighted balance MINUS every other active
 * reservation for the brand. On success a PENDING reservation covering `amountCents` is
 * created (or the cycle's own prior reservation refreshed — idempotent on re-run). On
 * failure NOTHING is written: the caller sends nothing, alerts, and leaves the rows
 * retry-eligible.
 */
export async function acquireBatchSpendReservation(
  args: AcquireBatchReservationArgs,
): Promise<AcquireBatchReservationResult> {
  const { brandId, payCycleId, amountCents, availableBalanceCents } = args;

  return prisma.$transaction(async (tx) => {
    // FIRST statement — serialize every spend decision for this brand across processes.
    await acquireWiseBrandSpendLock(tx, brandId);

    // Sum every OTHER active reservation for the brand (manual Pay-Now rows carry a null
    // payCycleId, so filter in JS on the exact payCycleId to include them as "others" and
    // exclude only THIS cycle's own reservation — a re-run refreshes, never double-counts).
    const active = await tx.wiseSpendReservation.findMany({
      where: { brandId, state: { in: [...ACTIVE_STATES] } },
      select: { id: true, payCycleId: true, amountCents: true, state: true },
    });
    const reservedByOthersCents = active
      .filter((r) => r.payCycleId !== payCycleId)
      .reduce((sum, r) => sum + Number(r.amountCents), 0);

    // Unknown balance → fail closed. Reserve nothing; the caller leaves rows PENDING.
    if (availableBalanceCents === null) {
      return {
        ok: false,
        reason: "unknown_balance",
        availableCents: null,
        requiredCents: amountCents,
        reservedByOthersCents,
      };
    }

    const effectiveAvailableCents = availableBalanceCents - reservedByOthersCents;
    if (effectiveAvailableCents < amountCents) {
      return {
        ok: false,
        reason: "insufficient",
        availableCents: availableBalanceCents,
        requiredCents: amountCents,
        reservedByOthersCents,
      };
    }

    // Sufficient — create or refresh THIS cycle's reservation (idempotent per cycle).
    const existing = active.find(
      (r) => r.payCycleId === payCycleId && r.state === "PENDING",
    );
    let reservationId: string;
    if (existing) {
      await tx.wiseSpendReservation.update({
        where: { id: existing.id },
        data: {
          amountCents: BigInt(amountCents),
          state: "PENDING",
          releasedAt: null,
        },
      });
      reservationId = existing.id;
    } else {
      const created = await tx.wiseSpendReservation.create({
        data: {
          brandId,
          payCycleId,
          amountCents: BigInt(amountCents),
          state: "PENDING",
        },
        select: { id: true },
      });
      reservationId = created.id;
    }

    return {
      ok: true,
      reservationId,
      availableCents: availableBalanceCents,
      reservedByOthersCents,
    };
  });
}

export interface AcquireManualReservationArgs {
  brandId: string;
  /** The single Payment this manual "Pay Now" reservation covers. */
  paymentId: string;
  /** Integer cents — the single payment total. Never a float. */
  amountCents: number;
  /**
   * The preflighted AVAILABLE USD balance in integer cents, or `null` when the balance
   * probe failed. A null balance FAILS CLOSED (unknown → reserve nothing) so an
   * unreadable balance can never authorize a spend — same semantics as the batch lane.
   */
  availableBalanceCents: number | null;
}

/** Manual reservations share the batch result shape (ok/insufficient/unknown_balance). */
export type AcquireManualReservationResult = AcquireBatchReservationResult;

/**
 * G5 closure — the MANUAL-lane analogue of {@link acquireBatchSpendReservation}.
 *
 * A single manual "Pay Now" is a cross-process Wise SPEND exactly like an automatic
 * batch, so it must be serialized against every OTHER active reservation for the brand
 * (batch reservations AND other manual rows). Under the SAME per-brand advisory lock it
 * sums every reservation NOT keyed on THIS `paymentId`, and only reserves when the
 * preflighted balance covers `existingReserved + thisPayment`. The reservation carries
 * `paymentId` (and a null `payCycleId`) so a concurrent batch preflight counts it as an
 * "other" hold and cannot pass the same balance snapshot a second time (the G5 manual-vs-
 * batch partial-cycle race).
 *
 * On success a PENDING reservation is created (or THIS payment's own prior reservation is
 * refreshed — idempotent per paymentId). On failure NOTHING is written: the caller sends
 * nothing, releases (there is no hold), and returns a truthful decline.
 */
export async function acquireManualSpendReservation(
  args: AcquireManualReservationArgs,
): Promise<AcquireManualReservationResult> {
  const { brandId, paymentId, amountCents, availableBalanceCents } = args;

  return prisma.$transaction(async (tx) => {
    // FIRST statement — serialize every spend decision for this brand across processes.
    await acquireWiseBrandSpendLock(tx, brandId);

    // Sum every OTHER active reservation for the brand: a batch reservation (paymentId
    // null, payCycleId set) and any manual row for a DIFFERENT payment both count. Only
    // THIS payment's own reservation is excluded (a re-run refreshes, never double-counts).
    const active = await tx.wiseSpendReservation.findMany({
      where: { brandId, state: { in: [...ACTIVE_STATES] } },
      select: { id: true, paymentId: true, amountCents: true, state: true },
    });
    const reservedByOthersCents = active
      .filter((r) => r.paymentId !== paymentId)
      .reduce((sum, r) => sum + Number(r.amountCents), 0);

    // Unknown balance → fail closed. Reserve nothing; the caller sends nothing.
    if (availableBalanceCents === null) {
      return {
        ok: false,
        reason: "unknown_balance",
        availableCents: null,
        requiredCents: amountCents,
        reservedByOthersCents,
      };
    }

    const effectiveAvailableCents = availableBalanceCents - reservedByOthersCents;
    if (effectiveAvailableCents < amountCents) {
      return {
        ok: false,
        reason: "insufficient",
        availableCents: availableBalanceCents,
        requiredCents: amountCents,
        reservedByOthersCents,
      };
    }

    // Sufficient — create or refresh THIS payment's reservation (idempotent per paymentId).
    const existing = active.find(
      (r) => r.paymentId === paymentId && r.state === "PENDING",
    );
    let reservationId: string;
    if (existing) {
      await tx.wiseSpendReservation.update({
        where: { id: existing.id },
        data: {
          amountCents: BigInt(amountCents),
          state: "PENDING",
          releasedAt: null,
        },
      });
      reservationId = existing.id;
    } else {
      const created = await tx.wiseSpendReservation.create({
        data: {
          brandId,
          paymentId,
          amountCents: BigInt(amountCents),
          state: "PENDING",
        },
        select: { id: true },
      });
      reservationId = created.id;
    }

    return {
      ok: true,
      reservationId,
      availableCents: availableBalanceCents,
      reservedByOthersCents,
    };
  });
}

/**
 * Mark a reservation COMMITTED after the batch actually moved (or may have moved) money.
 * The durable hold persists so a concurrent process can't re-spend the same balance and
 * so the claimed spend is provable; the reconciliation sweep RELEASES it once the
 * transfers confirm. Idempotent — only a still-PENDING reservation transitions.
 */
export async function commitReservation(reservationId: string): Promise<void> {
  await prisma.wiseSpendReservation.updateMany({
    where: { id: reservationId, state: "PENDING" },
    data: { state: "COMMITTED" },
  });
}

/**
 * Release an UNUSED reservation (nothing was sent, or the decision was later reversed):
 * free the hold so the brand's next cycle sees the balance again. Idempotent — a row
 * already RELEASED is untouched.
 */
export async function releaseReservation(reservationId: string): Promise<void> {
  await prisma.wiseSpendReservation.updateMany({
    where: { id: reservationId, state: { in: [...ACTIVE_STATES] } },
    data: { state: "RELEASED", releasedAt: new Date() },
  });
}
