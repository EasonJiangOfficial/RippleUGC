import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

import {
  createEscrowReservation,
  createEscrowReservationInTx,
  releaseEscrowReservation,
  releaseEscrowReservationInTx,
} from "@/lib/escrow/reservation";
import { postLedgerEntry } from "@/lib/escrow/ledger";
import { MAX_ESCROW_AMOUNT_CENTS } from "@/lib/escrow/tx";
import {
  EscrowAccountFrozenError,
  EscrowAmountTooLargeError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  ReservationAmountMismatchError,
  ReservationNotOpenError,
  ReservationOverdrawError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

async function seedFundedAccount(availableCents: number, brandId = "brand_1") {
  const account = await fp.client.escrowAccount.create({ data: { brandId } });
  await postLedgerEntry({
    escrowAccountId: account.id,
    type: "DEPOSIT",
    amountCents: availableCents,
    idempotencyKey: `seed:${account.id}`,
  });
  return fp.client.escrowAccount.findUnique({ where: { id: account.id } });
}

describe("createEscrowReservation — create at close", () => {
  it("moves amountCents from available to reserved, brandId is server-derived, and is idempotent on payCycleId", async () => {
    const account = await seedFundedAccount(1_000);
    const first = await createEscrowReservation({
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    expect(first.status).toBe("OPEN");
    expect(first.amountCents).toBe(400);
    expect(first.brandId).toBe(account!.brandId); // M4: server-derived

    const afterFirst = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(afterFirst!.availableCents).toBe(600);
    expect(afterFirst!.reservedCents).toBe(400);

    // Retry (e.g. a re-close after a top-up attempt) is a no-op — same row,
    // no second reserve.
    const second = await createEscrowReservation({
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    expect(second.id).toBe(first.id);
    const afterSecond = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(afterSecond!.availableCents).toBe(600);
    expect(afterSecond!.reservedCents).toBe(400);
  });

  it("round 2 (H14): rejects a retry whose amountCents diverges from the existing OPEN reservation", async () => {
    const account = await seedFundedAccount(1_000);
    await createEscrowReservation({
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await expect(
      createEscrowReservation({
        escrowAccountId: account!.id,
        payCycleId: "cycle_1",
        amountCents: 450, // recomputed total changed
      }),
    ).rejects.toThrow(ReservationAmountMismatchError);
    // Nothing changed.
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.reservedCents).toBe(400);
  });

  it("round 2 (H14): rejects re-reserving a cycle whose existing reservation is already terminal (CONSUMED/RELEASED)", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await releaseEscrowReservationInTx(fp.tx, {
      reservationId: reservation.id,
      idempotencyKey: "release:full",
    });
    await expect(
      createEscrowReservation({
        escrowAccountId: account!.id,
        payCycleId: "cycle_1",
        amountCents: 400, // even an IDENTICAL amount must not silently succeed
      }),
    ).rejects.toThrow(ReservationNotOpenError);
  });

  it("rejects a reservation larger than availableCents — the short-balance / HOLD gate (spec §3.3)", async () => {
    const account = await seedFundedAccount(500);
    await expect(
      createEscrowReservation({
        escrowAccountId: account!.id,
        payCycleId: "cycle_1",
        amountCents: 501,
      }),
    ).rejects.toThrow(InsufficientEscrowError);

    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.availableCents).toBe(500);
    expect(after!.reservedCents).toBe(0);
    expect(fp.reservations.size).toBe(0);
  });

  it("rejects a non-positive amountCents", async () => {
    const account = await seedFundedAccount(500);
    await expect(
      createEscrowReservation({
        escrowAccountId: account!.id,
        payCycleId: "cycle_1",
        amountCents: 0,
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("rejects reserving against a FROZEN account", async () => {
    const account = await seedFundedAccount(500);
    await fp.client.escrowAccount.updateMany({
      where: { id: account!.id, version: account!.version },
      data: { status: "FROZEN", version: { increment: 1 } },
    });
    await expect(
      createEscrowReservation({
        escrowAccountId: account!.id,
        payCycleId: "cycle_1",
        amountCents: 100,
      }),
    ).rejects.toThrow(EscrowAccountFrozenError);
  });

  it("two concurrent create-at-close calls for the SAME cycle can never double-reserve", async () => {
    const account = await seedFundedAccount(1_000);

    let hooked = false;
    // Not `.bind()` — our fake's methods close over their Maps (never use
    // `this`), and an unbound reference keeps full parameter-type inference.
    const originalFindUnique = fp.client.escrowAccount.findUnique;
    fp.client.escrowAccount.findUnique = (async (
      args: Parameters<typeof originalFindUnique>[0],
    ) => {
      const result = await originalFindUnique(args);
      if (!hooked && args.where.id === account!.id) {
        hooked = true;
        // A second closer wins the race first and reserves the whole balance.
        await createEscrowReservationInTx(fp.tx, {
          escrowAccountId: account!.id,
          payCycleId: "cycle_racer",
          amountCents: 1_000,
        });
      }
      return result;
    }) as typeof originalFindUnique;

    await expect(
      createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account!.id,
        payCycleId: "cycle_mine",
        amountCents: 1_000,
      }),
    ).rejects.toThrow(StaleEscrowVersionError);

    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.reservedCents).toBe(1_000); // only the racer's reservation landed
    expect(fp.reservations.size).toBe(1);
  });
});

describe("createEscrowReservation — MAX_ESCROW_AMOUNT_CENTS ceiling (round 3, P0 #10/M8)", () => {
  it("accepts a reservation of exactly the ceiling, given sufficient available", async () => {
    const account = await seedFundedAccount(MAX_ESCROW_AMOUNT_CENTS);
    const reservation = await createEscrowReservation({
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: MAX_ESCROW_AMOUNT_CENTS,
    });
    expect(reservation.amountCents).toBe(MAX_ESCROW_AMOUNT_CENTS);
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.reservedCents).toBe(MAX_ESCROW_AMOUNT_CENTS);
    expect(after!.availableCents).toBe(0);
  });

  it("rejects a reservation one cent above the ceiling — checked BEFORE any read/write, even with no funded account", async () => {
    await expect(
      createEscrowReservationInTx(fp.tx, {
        escrowAccountId: "does-not-exist",
        payCycleId: "cycle_1",
        amountCents: MAX_ESCROW_AMOUNT_CENTS + 1,
      }),
    ).rejects.toThrow(EscrowAmountTooLargeError);
    expect(fp.reservations.size).toBe(0);
  });
});

describe("consume via postLedgerEntry PAYOUT — create -> consume (consume itself lives in ledger.ts, round 1 C1)", () => {
  it("fully consuming a reservation flips it CONSUMED and moves the leg out of reservedCents", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const { account: afterAccount } = await postLedgerEntry({
      escrowAccountId: account!.id,
      type: "PAYOUT",
      amountCents: -400,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    const after = await fp.client.escrowReservation.findUnique({ where: { id: reservation.id } });
    expect(after!.status).toBe("CONSUMED");
    expect(after!.consumedCents).toBe(400);
    expect(after!.resolvedAt).not.toBeNull();
    expect(afterAccount.reservedCents).toBe(0);
    expect(afterAccount.lifetimePaidOutCents).toBe(BigInt(400));
  });

  it("supports partial consumption leg-by-leg, staying OPEN until fully resolved", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const leg1 = await postLedgerEntry({
      escrowAccountId: account!.id,
      type: "PAYOUT",
      amountCents: -150,
      idempotencyKey: "leg1",
      reservationId: reservation.id,
    });
    expect(leg1.account.reservedCents).toBe(250);
    const midway = await fp.client.escrowReservation.findUnique({ where: { id: reservation.id } });
    expect(midway!.status).toBe("OPEN");

    const leg2 = await postLedgerEntry({
      escrowAccountId: account!.id,
      type: "PAYOUT",
      amountCents: -250,
      idempotencyKey: "leg2",
      reservationId: reservation.id,
    });
    expect(leg2.account.reservedCents).toBe(0);
    const final = await fp.client.escrowReservation.findUnique({ where: { id: reservation.id } });
    expect(final!.status).toBe("CONSUMED");
  });

  it("rejects consuming more than the reservation's remaining balance", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account!.id,
        type: "PAYOUT",
        amountCents: -401,
        idempotencyKey: "over",
        reservationId: reservation.id,
      }),
    ).rejects.toThrow(ReservationOverdrawError);
  });

  it("rejects consuming a reservation that is not OPEN", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await postLedgerEntry({
      escrowAccountId: account!.id,
      type: "PAYOUT",
      amountCents: -400,
      idempotencyKey: "full",
      reservationId: reservation.id,
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account!.id,
        type: "PAYOUT",
        amountCents: -1,
        idempotencyKey: "after-terminal",
        reservationId: reservation.id,
      }),
    ).rejects.toThrow(ReservationNotOpenError);
  });
});

describe("releaseEscrowReservation — create -> release", () => {
  it("fully releasing a reservation flips it RELEASED and returns the money to availableCents", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const { reservation: after, account: afterAccount, duplicate } = await releaseEscrowReservation({
      reservationId: reservation.id,
      idempotencyKey: "release:full",
    });
    expect(duplicate).toBe(false);
    expect(after.status).toBe("RELEASED");
    expect(after.releasedCents).toBe(400);
    expect(afterAccount.availableCents).toBe(1_000); // fully back
    expect(afterAccount.reservedCents).toBe(0);
  });

  it("round 2 (M2): a retried release with the SAME idempotencyKey is a no-op ack, never a double-credit", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const input = { reservationId: reservation.id, idempotencyKey: "release:retry" };
    const first = await releaseEscrowReservation(input);
    const second = await releaseEscrowReservation(input);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.account.availableCents).toBe(1_000); // NOT double-credited
    expect(fp.releaseEvents.size).toBe(1);
  });

  it("round 2 (M2): a release key reused for a DIFFERENT reservation is rejected", async () => {
    const account = await seedFundedAccount(2_000);
    const r1 = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const r2 = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_2",
      amountCents: 400,
    });
    await releaseEscrowReservation({ reservationId: r1.id, idempotencyKey: "shared-key" });
    await expect(
      releaseEscrowReservation({ reservationId: r2.id, idempotencyKey: "shared-key" }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("supports partial release (some legs paid, the unfundable remainder freed) and terminalizes RELEASED even though some was consumed", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await postLedgerEntry({
      escrowAccountId: account!.id,
      type: "PAYOUT",
      amountCents: -150,
      idempotencyKey: "leg1",
      reservationId: reservation.id,
    });
    const { reservation: after, account: afterAccount } = await releaseEscrowReservationInTx(fp.tx, {
      reservationId: reservation.id,
      amountCents: 250,
      idempotencyKey: "release:remainder",
    });
    expect(after.status).toBe("RELEASED");
    expect(after.consumedCents).toBe(150);
    expect(after.releasedCents).toBe(250);
    expect(afterAccount.availableCents).toBe(850); // 600 untouched + 250 released back
    expect(afterAccount.reservedCents).toBe(0);
  });

  it("rejects releasing more than the reservation's remaining balance", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await expect(
      releaseEscrowReservation({
        reservationId: reservation.id,
        amountCents: 401,
        idempotencyKey: "over-release",
      }),
    ).rejects.toThrow(ReservationOverdrawError);
  });

  it("rejects releasing a reservation that is not OPEN", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await releaseEscrowReservation({ reservationId: reservation.id, idempotencyKey: "release:1" });
    await expect(
      releaseEscrowReservation({
        reservationId: reservation.id,
        amountCents: 1,
        idempotencyKey: "release:2",
      }),
    ).rejects.toThrow(ReservationNotOpenError);
  });

  it("round 2 (C3): rejects releasing against a FROZEN account", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const fresh = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    await fp.client.escrowAccount.updateMany({
      where: { id: account!.id, version: fresh!.version },
      data: { status: "FROZEN", version: { increment: 1 } },
    });
    await expect(
      releaseEscrowReservation({ reservationId: reservation.id, idempotencyKey: "frozen-release" }),
    ).rejects.toThrow(EscrowAccountFrozenError);
    // Nothing moved.
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.availableCents).toBe(600);
    expect(after!.reservedCents).toBe(400);
  });
});
