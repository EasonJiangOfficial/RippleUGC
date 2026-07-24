import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => {
  // vi.hoisted runs before imports, so the fake-prisma module can't be
  // imported here yet — inline the tiny bit needed: a mutable holder whose
  // `.current` the mock re-reads on every property access via a Proxy, so
  // `beforeEach` can swap in a freshly-reset fake without re-mocking.
  return { current: null as unknown };
});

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
  assertEscrowInvariant,
  deriveEscrowBalances,
  postLedgerEntry,
  postLedgerEntryInTx,
} from "@/lib/escrow/ledger";
import { createEscrowReservationInTx } from "@/lib/escrow/reservation";
import {
  EscrowAccountFrozenError,
  EscrowInvariantViolationError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

async function seedAccount(brandId = "brand_1") {
  return fp.client.escrowAccount.create({ data: { brandId } });
}

describe("postLedgerEntry — DEPOSIT / fees / available bucket", () => {
  it("credits availableCents and stamps balanceAfterCents + lifetimeDepositedCents", async () => {
    const account = await seedAccount();
    const { entry, account: after, duplicate } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:1",
    });
    expect(duplicate).toBe(false);
    expect(entry.balanceAfterCents).toBe(10_000);
    expect(after.availableCents).toBe(10_000);
    expect(after.lifetimeDepositedCents).toBe(10_000);
    expect(after.version).toBe(1);
  });

  it("DEPOSIT_FEE debits availableCents (fee entry, negative amount)", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:1",
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT_FEE",
      amountCents: -80,
      idempotencyKey: "dep-fee:1",
    });
    expect(after.availableCents).toBe(9_920);
    // Fee entries never touch the lifetime-deposited rollup.
    expect(after.lifetimeDepositedCents).toBe(10_000);
  });

  it("rejects a DEPOSIT posted with a non-positive amount", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "DEPOSIT",
        amountCents: -1,
        idempotencyKey: "bad:1",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("rejects a DEPOSIT_FEE posted with a non-negative amount", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "DEPOSIT_FEE",
        amountCents: 5,
        idempotencyKey: "bad:2",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("rejects a zero-amount entry", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "DEPOSIT",
        amountCents: 0,
        idempotencyKey: "bad:3",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });
});

describe("postLedgerEntry — idempotent double-post", () => {
  it("a retried DEPOSIT with the same idempotencyKey is a no-op ack (bucket unchanged)", async () => {
    const account = await seedAccount();
    const input = {
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT" as const,
      amountCents: 5_000,
      idempotencyKey: "dep:replay",
    };
    const first = await postLedgerEntry(input);
    const second = await postLedgerEntry(input);

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.entry.id).toBe(first.entry.id);
    // The account was NOT double-credited.
    expect(second.account.availableCents).toBe(5_000);
    expect(second.account.version).toBe(1);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("a duplicate post for a DIFFERENT account under the same key is rejected, not silently reassigned", async () => {
    const a = await seedAccount("brand_a");
    const b = await seedAccount("brand_b");
    await postLedgerEntry({
      escrowAccountId: a.id,
      brandId: a.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "shared-key",
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: b.id,
        brandId: b.brandId,
        type: "DEPOSIT",
        amountCents: 1_000,
        idempotencyKey: "shared-key",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });
});

describe("postLedgerEntry — concurrent posting (interactive tx semantics + version guard)", () => {
  it("uses prisma.$transaction (an interactive transaction), not a raw call", async () => {
    const account = await seedAccount();
    const spy = vi.spyOn(fp.client, "$transaction");
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 100,
      idempotencyKey: "tx-check",
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(typeof spy.mock.calls[0][0]).toBe("function");
  });

  it("a debit whose account version moved underneath it (a concurrent writer won first) throws StaleEscrowVersionError and posts nothing", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "seed-deposit",
    });

    // Simulate two transactions racing on the SAME account: hook the first
    // read inside call A's flow to run call B to full completion first (a
    // genuine interleaving, not just a canned return value) — B commits and
    // bumps the account's version out from under A before A's guarded write.
    let hooked = false;
    // Not `.bind()` — our fake's methods close over their Maps (never use
    // `this`), and an unbound reference keeps full parameter-type inference.
    const originalFindUnique = fp.client.escrowAccount.findUnique;
    fp.client.escrowAccount.findUnique = (async (args: Parameters<typeof originalFindUnique>[0]) => {
      const result = await originalFindUnique(args);
      if (!hooked && args.where.id === account.id) {
        hooked = true;
        await postLedgerEntryInTx(fp.tx, {
          escrowAccountId: account.id,
          brandId: account.brandId,
          type: "ADJUSTMENT",
          amountCents: 500,
          idempotencyKey: "racer-B",
          createdById: "admin_1",
        });
      }
      return result;
    }) as typeof originalFindUnique;

    await expect(
      postLedgerEntryInTx(fp.tx, {
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "ADJUSTMENT",
        amountCents: -200,
        idempotencyKey: "racer-A",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(StaleEscrowVersionError);

    // B's write landed; A's did not (no ledger row, no bucket change beyond B's).
    expect(fp.ledgerEntries.size).toBe(2); // seed-deposit + racer-B only
    const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(finalAccount!.availableCents).toBe(10_500);
    expect(finalAccount!.version).toBe(2);
  });
});

describe("postLedgerEntry — negative-balance rejection", () => {
  it("rejects a REFUND_TO_BRAND that would overdraw availableCents, writing nothing", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "REFUND_TO_BRAND",
        amountCents: -1_001,
        idempotencyKey: "over-refund",
      }),
    ).rejects.toThrow(InsufficientEscrowError);

    const after = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(after!.availableCents).toBe(1_000);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("rejects a negative ADJUSTMENT that would overdraw availableCents", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "ADJUSTMENT",
        amountCents: -1,
        idempotencyKey: "adj-over",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(InsufficientEscrowError);
  });

  it("rejects a PAYOUT that would overdraw reservedCents beyond the reservation's remaining", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      brandId: account.brandId,
      payCycleId: "cycle_1",
      amountCents: 500,
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "PAYOUT",
        amountCents: -501,
        idempotencyKey: "payout-over",
        reservationId: reservation.id,
      }),
    ).rejects.toThrow();
  });
});

describe("postLedgerEntry — ADJUSTMENT signed both ways", () => {
  it("a positive ADJUSTMENT credits available and requires createdById", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "ADJUSTMENT",
        amountCents: 250,
        idempotencyKey: "adj-no-actor",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);

    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "ADJUSTMENT",
      amountCents: 250,
      idempotencyKey: "adj-credit",
      createdById: "admin_1",
      memo: "manual top-up correction",
    });
    expect(after.availableCents).toBe(250);
  });

  it("a negative ADJUSTMENT debits available", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "ADJUSTMENT",
      amountCents: -300,
      idempotencyKey: "adj-debit",
      createdById: "admin_1",
    });
    expect(after.availableCents).toBe(700);
  });

  it("ADJUSTMENT is the ONLY type allowed against a FROZEN account", async () => {
    const account = await seedAccount();
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: account.version },
      data: { status: "FROZEN", version: { increment: 1 } },
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "DEPOSIT",
        amountCents: 100,
        idempotencyKey: "frozen-deposit",
      }),
    ).rejects.toThrow(EscrowAccountFrozenError);

    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "ADJUSTMENT",
      amountCents: 100,
      idempotencyKey: "frozen-adjustment",
      createdById: "admin_1",
    });
    expect(after.availableCents).toBe(100);
  });
});

describe("postLedgerEntry — PAYOUT / PAYOUT_FEE draw from reservedCents, not availableCents", () => {
  it("a PAYOUT debits reservedCents and leaves availableCents untouched (already carved out at reserve time)", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      brandId: account.brandId,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const afterReserve = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(afterReserve!.availableCents).toBe(600);
    expect(afterReserve!.reservedCents).toBe(400);

    const { entry, account: afterPayout } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "PAYOUT",
      amountCents: -150,
      idempotencyKey: "payout:creator1",
      reservationId: reservation.id,
      refType: "PAYOUT_TRANSFER",
      refId: "transfer_1",
    });

    expect(afterPayout.availableCents).toBe(600); // unchanged
    expect(afterPayout.reservedCents).toBe(250); // 400 - 150
    expect(entry.balanceAfterCents).toBe(250); // the AFFECTED bucket (reserved)
    expect(afterPayout.lifetimePaidOutCents).toBe(150);

    const updatedReservation = await fp.client.escrowReservation.findUnique({
      where: { id: reservation.id },
    });
    expect(updatedReservation!.consumedCents).toBe(150);
    expect(updatedReservation!.status).toBe("OPEN"); // not fully consumed yet
  });

  it("PAYOUT requires reservationId; a non-reserved type forbids it", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "PAYOUT",
        amountCents: -10,
        idempotencyKey: "payout-no-resv",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "DEPOSIT",
        amountCents: 10,
        idempotencyKey: "deposit-with-resv",
        reservationId: "resv_bogus",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("PAYOUT_FEE also draws from reservedCents and fully consuming the reservation flips it CONSUMED", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      brandId: account.brandId,
      payCycleId: "cycle_1",
      amountCents: 200,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "PAYOUT",
      amountCents: -190,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "PAYOUT_FEE",
      amountCents: -10,
      idempotencyKey: "payout-fee:1",
      reservationId: reservation.id,
    });
    expect(after.reservedCents).toBe(0);
    expect(after.lifetimePaidOutCents).toBe(200);
    const finalReservation = await fp.client.escrowReservation.findUnique({
      where: { id: reservation.id },
    });
    expect(finalReservation!.status).toBe("CONSUMED");
    expect(finalReservation!.resolvedAt).not.toBeNull();
  });
});

describe("deriveEscrowBalances / assertEscrowInvariant — derive-vs-cache", () => {
  it("derived buckets match cached buckets through a deposit -> fee -> reserve -> payout -> release sequence", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "d1",
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT_FEE",
      amountCents: -80,
      idempotencyKey: "f1",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      brandId: account.brandId,
      payCycleId: "cycle_1",
      amountCents: 3_000,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "PAYOUT",
      amountCents: -2_000,
      idempotencyKey: "p1",
      reservationId: reservation.id,
    });

    const derivedMidway = await deriveEscrowBalances(account.id, fp.tx);
    const cachedMidway = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(derivedMidway).toEqual({
      availableCents: cachedMidway!.availableCents,
      reservedCents: cachedMidway!.reservedCents,
    });

    // Release the remaining 1,000c of the reservation back to available.
    const { releaseEscrowReservationInTx } = await import("@/lib/escrow/reservation");
    await releaseEscrowReservationInTx(fp.tx, { reservationId: reservation.id });

    const derivedFinal = await assertEscrowInvariant(account.id, fp.tx);
    const cachedFinal = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(derivedFinal.availableCents).toBe(cachedFinal!.availableCents);
    expect(derivedFinal.reservedCents).toBe(cachedFinal!.reservedCents);
    expect(cachedFinal!.availableCents).toBe(10_000 - 80 - 3_000 + 1_000);
    expect(cachedFinal!.reservedCents).toBe(0);
  });

  it("throws EscrowInvariantViolationError when the cache has drifted from history", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      brandId: account.brandId,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "d1",
    });
    // Corrupt the cache directly (bypassing postLedgerEntry) to simulate drift.
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: 1 },
      data: { availableCents: 999_999, version: { increment: 1 } },
    });
    await expect(assertEscrowInvariant(account.id, fp.tx)).rejects.toThrow(
      EscrowInvariantViolationError,
    );
  });

  it("derives zero balances for a freshly created account with no history", async () => {
    const account = await seedAccount();
    const derived = await deriveEscrowBalances(account.id, fp.tx);
    expect(derived).toEqual({ availableCents: 0, reservedCents: 0 });
  });
});
