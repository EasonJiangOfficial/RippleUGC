/**
 * Leftover EscrowMaturityReservation detection + release.
 *
 * LOCK DISCIPLINE IS ON for every release test in this file
 * (`setLockEnforcement(true)`). That is deliberate and load-bearing: this
 * repo has been burned by escrow tests that passed against a fake Prisma which
 * silently no-opped `acquireEscrowAccountLock`, leaving the lock unproven for a
 * long time. With enforcement on, the fake THROWS `UnlockedEscrowWriteError`
 * from `escrowAccount.updateMany` — the actual bucket mutation — if the
 * surrounding transaction never took `escrow-account:<id>`. So deleting the
 * lock from the release path fails these tests rather than leaving them green;
 * that is proved directly by the "release without the lock" test at the bottom.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";
import { UnlockedEscrowWriteError } from "./fake-prisma";

const fake = createFakePrisma();
vi.mock("@/lib/prisma", () => ({ prisma: fake.client }));

const {
  classifyMaturityReservationLeftover,
  findMaturityReservationLeftovers,
  releaseMaturityReservationLeftover,
} = await import("@/lib/escrow/maturity-leftover");
const { releaseEscrowMaturityReservationInTx } = await import(
  "@/lib/escrow/maturity-reservation"
);
const { acquireEscrowAccountLock } = await import("@/lib/escrow/tx");

/** Seed an account + a settlement + its maturity reservation. */
async function seed(opts: {
  availableCents?: number;
  reservedCents?: number;
  accountStatus?: "ACTIVE" | "FROZEN";
  settlementStatus: string;
  amountCents: number;
  consumedCents?: number;
  releasedCents?: number;
  reservationStatus?: "OPEN" | "CONSUMED" | "RELEASED";
  paymentStatuses?: string[];
}) {
  const account = await fake.client.escrowAccount.create({
    data: {
      brandId: `brand_${Math.random().toString(36).slice(2)}`,
      availableCents: opts.availableCents ?? 0,
      reservedCents: opts.reservedCents ?? opts.amountCents,
      status: opts.accountStatus ?? "ACTIVE",
    },
  });
  const settlementId = `settle_${Math.random().toString(36).slice(2)}`;
  fake.maturitySettlements.set(settlementId, {
    id: settlementId,
    status: opts.settlementStatus,
    heldReason: null,
    heldAt: null,
  });
  const reservation = await fake.client.escrowMaturityReservation.create({
    data: {
      escrowAccountId: account.id,
      brandId: account.brandId,
      settlementId,
      amountCents: opts.amountCents,
    },
  });
  const row = fake.maturityReservations.get(reservation.id)!;
  row.consumedCents = opts.consumedCents ?? 0;
  row.releasedCents = opts.releasedCents ?? 0;
  row.status = opts.reservationStatus ?? "OPEN";

  (opts.paymentStatuses ?? []).forEach((status, i) => {
    fake.maturityPayments.set(`pay_${settlementId}_${i}`, {
      id: `pay_${settlementId}_${i}`,
      settlementId,
      status,
    } as never);
  });

  return { account, settlementId, reservationId: reservation.id };
}

beforeEach(() => {
  fake.reset();
});

// ─────────────────────────────────────────────────────────────────────────────
describe("classifyMaturityReservationLeftover", () => {
  it("is NO_LEFTOVER when the reservation holds nothing", () => {
    expect(
      classifyMaturityReservationLeftover({
        reservation: { amountCents: 500, consumedCents: 500, releasedCents: 0, status: "OPEN" },
        settlementStatus: "SETTLED",
        paymentStatuses: ["CONFIRMED"],
      }),
    ).toEqual({ kind: "NO_LEFTOVER" });
  });

  it("RELEASES a reservation whose payment FAILED under a terminal settlement", () => {
    // The canonical leftover: the payout failed definitively, its reversal
    // credited the cents back into the reservation, and no retry ever came.
    expect(
      classifyMaturityReservationLeftover({
        reservation: { amountCents: 500, consumedCents: 0, releasedCents: 0, status: "OPEN" },
        settlementStatus: "SETTLED",
        paymentStatuses: ["FAILED"],
      }),
    ).toEqual({ kind: "RELEASABLE", remainingCents: 500, settlementStatus: "SETTLED" });
  });

  it.each(["SENT", "PENDING", "APPROVED"])(
    "REFUSES to release while a payment is %s (in flight / ambiguous)",
    (status) => {
      const result = classifyMaturityReservationLeftover({
        reservation: { amountCents: 500, consumedCents: 0, releasedCents: 0, status: "OPEN" },
        settlementStatus: "SETTLED",
        paymentStatuses: [status],
      });
      expect(result.kind).toBe("PAYMENT_IN_FLIGHT");
    },
  );

  it("REFUSES when an ambiguous SENT row sits ALONGSIDE a failed one", () => {
    // The dangerous mixed case: a FAILED sibling makes the reservation look
    // like a textbook leftover, but the SENT row may be an AMBIGUOUS Wise
    // outcome whose deferred consume still needs these cents.
    const result = classifyMaturityReservationLeftover({
      reservation: { amountCents: 900, consumedCents: 0, releasedCents: 0, status: "OPEN" },
      settlementStatus: "SETTLED",
      paymentStatuses: ["FAILED", "SENT"],
    });
    expect(result.kind).toBe("PAYMENT_IN_FLIGHT");
    if (result.kind === "PAYMENT_IN_FLIGHT") {
      expect(result.inFlightStatuses).toEqual(["SENT"]);
      expect(result.inFlightCount).toBe(1);
    }
  });

  it.each(["PENDING", "PARTIAL", "READY", "HELD"])(
    "leaves a %s (non-terminal) settlement alone — a future wave spends the remainder",
    (settlementStatus) => {
      const result = classifyMaturityReservationLeftover({
        reservation: { amountCents: 500, consumedCents: 0, releasedCents: 0, status: "OPEN" },
        settlementStatus,
        paymentStatuses: ["FAILED"],
      });
      expect(result.kind).toBe("SETTLEMENT_ACTIVE");
    },
  );

  it("reports a missing settlement as an anomaly, never as releasable", () => {
    const result = classifyMaturityReservationLeftover({
      reservation: { amountCents: 500, consumedCents: 0, releasedCents: 0, status: "OPEN" },
      settlementStatus: null,
      paymentStatuses: [],
    });
    expect(result.kind).toBe("SETTLEMENT_MISSING");
  });

  it("never classifies a non-OPEN reservation as releasable", () => {
    expect(
      classifyMaturityReservationLeftover({
        reservation: { amountCents: 500, consumedCents: 0, releasedCents: 0, status: "RELEASED" },
        settlementStatus: "SETTLED",
        paymentStatuses: [],
      }),
    ).toEqual({ kind: "NO_LEFTOVER" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("findMaturityReservationLeftovers (the reconciler's eyes)", () => {
  it("surfaces a stranded reservation the close-time sweep cannot see", async () => {
    await seed({
      settlementStatus: "SETTLED",
      amountCents: 750,
      paymentStatuses: ["FAILED"],
    });
    const found = await findMaturityReservationLeftovers(new Date());
    expect(found).toHaveLength(1);
    expect(found[0].remainingCents).toBe(750);
    expect(found[0].classification.kind).toBe("RELEASABLE");
  });

  it("surfaces in-flight holds TOO, flagged as non-releasable", async () => {
    await seed({ settlementStatus: "SETTLED", amountCents: 750, paymentStatuses: ["SENT"] });
    const found = await findMaturityReservationLeftovers(new Date());
    expect(found).toHaveLength(1);
    expect(found[0].classification.kind).toBe("PAYMENT_IN_FLIGHT");
  });

  it("ignores fully-consumed reservations", async () => {
    await seed({
      settlementStatus: "SETTLED",
      amountCents: 750,
      consumedCents: 750,
      paymentStatuses: ["CONFIRMED"],
    });
    expect(await findMaturityReservationLeftovers(new Date())).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("releaseMaturityReservationLeftover", () => {
  beforeEach(() => {
    fake.setLockEnforcement(true);
  });

  it("releases an abandoned reservation and moves reserved -> available", async () => {
    const { account, settlementId, reservationId } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 100,
      reservedCents: 600,
      paymentStatuses: ["FAILED"],
    });

    const result = await releaseMaturityReservationLeftover({
      settlementId,
      idempotencyKey: `maturity-release:${settlementId}:1`,
    });

    expect(result).toEqual({ released: true, amountCents: 600, duplicate: false });
    const acct = fake.accounts.get(account.id)!;
    expect(acct.availableCents).toBe(700);
    expect(acct.reservedCents).toBe(0);
    const resv = fake.maturityReservations.get(reservationId)!;
    expect(resv.releasedCents).toBe(600);
    expect(resv.status).toBe("RELEASED");
  });

  it("is a NO-OP on a double release — the second call credits nothing", async () => {
    const { account, settlementId } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 100,
      reservedCents: 600,
      paymentStatuses: ["FAILED"],
    });
    const key = `maturity-release:${settlementId}:1`;

    await releaseMaturityReservationLeftover({ settlementId, idempotencyKey: key });
    const afterFirst = { ...fake.accounts.get(account.id)! };

    // Second call: the reservation is now RELEASED, so the classifier reports
    // NO_LEFTOVER and nothing is written. Either way availableCents must not move.
    const second = await releaseMaturityReservationLeftover({ settlementId, idempotencyKey: key });
    expect(second.released).toBe(false);

    const afterSecond = fake.accounts.get(account.id)!;
    expect(afterSecond.availableCents).toBe(afterFirst.availableCents);
    expect(afterSecond.reservedCents).toBe(afterFirst.reservedCents);
  });

  it("a replayed key on a still-OPEN reservation is a duplicate ack, not a second credit", async () => {
    // Drives the PRIMITIVE directly with a partial release so the row stays
    // OPEN, then replays the same key — exercising the idempotency
    // short-circuit rather than the classifier's NO_LEFTOVER exit.
    const { account, settlementId } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 0,
      reservedCents: 600,
      paymentStatuses: ["FAILED"],
    });
    const key = `maturity-release:${settlementId}:partial`;

    await fake.client.$transaction(async (tx) => {
      await acquireEscrowAccountLock(tx as never, account.id);
      return releaseEscrowMaturityReservationInTx(tx as never, {
        settlementId,
        amountCents: 200,
        idempotencyKey: key,
      });
    });
    expect(fake.accounts.get(account.id)!.availableCents).toBe(200);

    const replay = await fake.client.$transaction(async (tx) => {
      await acquireEscrowAccountLock(tx as never, account.id);
      return releaseEscrowMaturityReservationInTx(tx as never, {
        settlementId,
        amountCents: 200,
        idempotencyKey: key,
      });
    });
    expect(replay.duplicate).toBe(true);
    expect(fake.accounts.get(account.id)!.availableCents).toBe(200);
  });

  it("REFUSES to release while a payment is SENT, leaving the money reserved", async () => {
    const { account, settlementId } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 100,
      reservedCents: 600,
      paymentStatuses: ["SENT"],
    });

    const result = await releaseMaturityReservationLeftover({
      settlementId,
      idempotencyKey: `maturity-release:${settlementId}:1`,
    });

    expect(result.released).toBe(false);
    if (!result.released) expect(result.reason.kind).toBe("PAYMENT_IN_FLIGHT");
    const acct = fake.accounts.get(account.id)!;
    expect(acct.availableCents).toBe(100);
    expect(acct.reservedCents).toBe(600);
  });

  it("REFUSES when the settlement can still run another wave", async () => {
    const { account, settlementId } = await seed({
      settlementStatus: "PARTIAL",
      amountCents: 600,
      availableCents: 100,
      reservedCents: 600,
      paymentStatuses: ["FAILED"],
    });

    const result = await releaseMaturityReservationLeftover({
      settlementId,
      idempotencyKey: `maturity-release:${settlementId}:1`,
    });
    expect(result.released).toBe(false);
    if (!result.released) expect(result.reason.kind).toBe("SETTLEMENT_ACTIVE");
    expect(fake.accounts.get(account.id)!.reservedCents).toBe(600);
  });

  it("REFUSES on a FROZEN account (release is not a drain route)", async () => {
    const { account, settlementId } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 0,
      reservedCents: 600,
      accountStatus: "FROZEN",
      paymentStatuses: ["FAILED"],
    });

    await expect(
      releaseMaturityReservationLeftover({
        settlementId,
        idempotencyKey: `maturity-release:${settlementId}:1`,
      }),
    ).rejects.toThrow(/FROZEN|frozen/i);
    expect(fake.accounts.get(account.id)!.reservedCents).toBe(600);
  });

  it("PROVES the release PRIMITIVE takes its own advisory lock (not just the wrapper's)", async () => {
    // Guards against the fake-Prisma class of failure this repo already hit: a
    // lock that is a silent no-op, so deleting it leaves the suite green.
    //
    // The subtlety that made an earlier version of this test worthless:
    // `releaseMaturityReservationLeftover` ALSO takes the lock, so every test
    // that goes through the wrapper stays green even if the primitive's own
    // acquisition is deleted. This drives the PRIMITIVE directly, inside a
    // transaction that has NOT pre-acquired anything — so the only lock that
    // can be recorded is the one the primitive takes itself. With
    // `setLockEnforcement(true)`, deleting that line makes
    // `escrowAccount.updateMany` throw UnlockedEscrowWriteError and fails this
    // test. (Verified by mutation: removing the lock kills this test.)
    const { account, settlementId } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 0,
      reservedCents: 600,
      paymentStatuses: ["FAILED"],
    });

    const scopesBefore = fake.txLockScopes.length;
    await fake.client.$transaction(async (tx) =>
      releaseEscrowMaturityReservationInTx(tx as never, {
        settlementId,
        amountCents: 600,
        idempotencyKey: "primitive-own-lock",
      }),
    );

    // The primitive acquired the account lock within THIS transaction's scope…
    const scope = fake.txLockScopes[scopesBefore];
    expect(scope).toContain(`escrow-account:${account.id}`);
    // …BEFORE the bucket write, which enforcement would otherwise have refused.
    expect(fake.accounts.get(account.id)!.reservedCents).toBe(0);
    expect(fake.accounts.get(account.id)!.availableCents).toBe(600);
  });

  it("refuses a bucket write in a transaction where no lock was ever recorded", async () => {
    // Complements the test above from the other direction: proves enforcement
    // is genuinely armed in this suite, so a green run means something.
    const { account } = await seed({
      settlementStatus: "SETTLED",
      amountCents: 600,
      availableCents: 0,
      reservedCents: 600,
      paymentStatuses: ["FAILED"],
    });

    await expect(
      fake.client.$transaction(async (tx) =>
        tx.escrowAccount.updateMany({
          where: { id: account.id },
          data: { availableCents: 999_999 },
        }),
      ),
    ).rejects.toBeInstanceOf(UnlockedEscrowWriteError);

    expect(fake.accounts.get(account.id)!.availableCents).toBe(0);
  });
});
