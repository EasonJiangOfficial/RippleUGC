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
  consumeEscrowReservation,
  consumeEscrowReservationInTx,
  createEscrowReservation,
  createEscrowReservationInTx,
  releaseEscrowReservation,
  releaseEscrowReservationInTx,
} from "@/lib/escrow/reservation";
import { postLedgerEntry } from "@/lib/escrow/ledger";
import {
  EscrowAccountFrozenError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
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
    brandId,
    type: "DEPOSIT",
    amountCents: availableCents,
    idempotencyKey: `seed:${account.id}`,
  });
  return fp.client.escrowAccount.findUnique({ where: { id: account.id } });
}

describe("createEscrowReservation — create at close", () => {
  it("moves amountCents from available to reserved and is idempotent on payCycleId", async () => {
    const account = await seedFundedAccount(1_000);
    const first = await createEscrowReservation({
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    expect(first.status).toBe("OPEN");
    expect(first.amountCents).toBe(400);

    const afterFirst = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(afterFirst!.availableCents).toBe(600);
    expect(afterFirst!.reservedCents).toBe(400);

    // Retry (e.g. a re-close after a top-up attempt) is a no-op — same row,
    // no second reserve.
    const second = await createEscrowReservation({
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    expect(second.id).toBe(first.id);
    const afterSecond = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(afterSecond!.availableCents).toBe(600);
    expect(afterSecond!.reservedCents).toBe(400);
  });

  it("rejects a reservation larger than availableCents — the short-balance / HOLD gate (spec §3.3)", async () => {
    const account = await seedFundedAccount(500);
    await expect(
      createEscrowReservation({
        escrowAccountId: account!.id,
        brandId: account!.brandId,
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
        brandId: account!.brandId,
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
        brandId: account!.brandId,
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
          brandId: account!.brandId,
          payCycleId: "cycle_racer",
          amountCents: 1_000,
        });
      }
      return result;
    }) as typeof originalFindUnique;

    await expect(
      createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account!.id,
        brandId: account!.brandId,
        payCycleId: "cycle_mine",
        amountCents: 1_000,
      }),
    ).rejects.toThrow(StaleEscrowVersionError);

    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.reservedCents).toBe(1_000); // only the racer's reservation landed
    expect(fp.reservations.size).toBe(1);
  });
});

describe("consumeEscrowReservation — create -> consume", () => {
  it("fully consuming a reservation flips it CONSUMED and moves the leg out of reservedCents", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const { reservation: after, account: afterAccount } = await consumeEscrowReservation({
      reservationId: reservation.id,
      amountCents: 400,
    });
    expect(after.status).toBe("CONSUMED");
    expect(after.consumedCents).toBe(400);
    expect(after.resolvedAt).not.toBeNull();
    expect(afterAccount.reservedCents).toBe(0);
    expect(afterAccount.lifetimePaidOutCents).toBe(400);
  });

  it("supports partial consumption leg-by-leg, staying OPEN until fully resolved", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const leg1 = await consumeEscrowReservationInTx(fp.tx, {
      reservationId: reservation.id,
      amountCents: 150,
    });
    expect(leg1.reservation.status).toBe("OPEN");
    expect(leg1.account.reservedCents).toBe(250);

    const leg2 = await consumeEscrowReservationInTx(fp.tx, {
      reservationId: reservation.id,
      amountCents: 250,
    });
    expect(leg2.reservation.status).toBe("CONSUMED");
    expect(leg2.account.reservedCents).toBe(0);
  });

  it("rejects consuming more than the reservation's remaining balance", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await expect(
      consumeEscrowReservation({ reservationId: reservation.id, amountCents: 401 }),
    ).rejects.toThrow(ReservationOverdrawError);
  });

  it("rejects consuming a reservation that is not OPEN", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await consumeEscrowReservation({ reservationId: reservation.id, amountCents: 400 });
    await expect(
      consumeEscrowReservation({ reservationId: reservation.id, amountCents: 1 }),
    ).rejects.toThrow(ReservationNotOpenError);
  });
});

describe("releaseEscrowReservation — create -> release", () => {
  it("fully releasing a reservation flips it RELEASED and returns the money to availableCents", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const { reservation: after, account: afterAccount } = await releaseEscrowReservation({
      reservationId: reservation.id,
    });
    expect(after.status).toBe("RELEASED");
    expect(after.releasedCents).toBe(400);
    expect(afterAccount.availableCents).toBe(1_000); // fully back
    expect(afterAccount.reservedCents).toBe(0);
  });

  it("supports partial release (some legs paid, the unfundable remainder freed) and terminalizes RELEASED even though some was consumed", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await consumeEscrowReservationInTx(fp.tx, {
      reservationId: reservation.id,
      amountCents: 150,
    });
    const { reservation: after, account: afterAccount } = await releaseEscrowReservationInTx(
      fp.tx,
      { reservationId: reservation.id, amountCents: 250 },
    );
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
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await expect(
      releaseEscrowReservation({ reservationId: reservation.id, amountCents: 401 }),
    ).rejects.toThrow(ReservationOverdrawError);
  });

  it("rejects releasing a reservation that is not OPEN", async () => {
    const account = await seedFundedAccount(1_000);
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account!.id,
      brandId: account!.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    await releaseEscrowReservation({ reservationId: reservation.id });
    await expect(
      releaseEscrowReservation({ reservationId: reservation.id, amountCents: 1 }),
    ).rejects.toThrow(ReservationNotOpenError);
  });
});
