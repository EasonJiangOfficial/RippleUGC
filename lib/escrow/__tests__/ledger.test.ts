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
import { createEscrowReservationInTx, releaseEscrowReservationInTx } from "@/lib/escrow/reservation";
import { MAX_ESCROW_AMOUNT_CENTS } from "@/lib/escrow/tx";
import {
  EscrowAccountFrozenError,
  EscrowAmountTooLargeError,
  EscrowConsumptionMismatchError,
  EscrowInvariantViolationError,
  IdempotencyPayloadMismatchError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  ReservationAccountMismatchError,
  ReservationReversalExceedsConsumedError,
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
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:1",
    });
    expect(duplicate).toBe(false);
    expect(entry.balanceAfterCents).toBe(10_000);
    // brandId is server-derived (M4) — never caller-supplied.
    expect(entry.brandId).toBe(account.brandId);
    expect(entry.providerEnvironment).toBe("LIVE");
    expect(after.availableCents).toBe(10_000);
    expect(after.lifetimeDepositedCents).toBe(BigInt(10_000));
    expect(after.version).toBe(1);
  });

  it("DEPOSIT_FEE debits availableCents (fee entry, negative amount)", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:1",
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT_FEE",
      amountCents: -80,
      idempotencyKey: "dep-fee:1",
    });
    expect(after.availableCents).toBe(9_920);
    // Fee entries never touch the lifetime-deposited rollup.
    expect(after.lifetimeDepositedCents).toBe(BigInt(10_000));
  });

  it("rejects a DEPOSIT posted with a non-positive amount", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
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
        type: "DEPOSIT",
        amountCents: 0,
        idempotencyKey: "bad:3",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });
});

describe("postLedgerEntry — currency guard (round 2, M9)", () => {
  it("rejects an entry whose currency diverges from the account's", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: 100,
        currency: "EUR",
        idempotencyKey: "bad-currency",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("defaults to the account's currency when omitted", async () => {
    const account = await seedAccount();
    const { entry } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 100,
      idempotencyKey: "default-currency",
    });
    expect(entry.currency).toBe("USD");
  });
});

describe("postLedgerEntry — MAX_ESCROW_AMOUNT_CENTS ceiling (round 3, P0 #10/M8)", () => {
  it("accepts a DEPOSIT of exactly the ceiling", async () => {
    const account = await seedAccount();
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: MAX_ESCROW_AMOUNT_CENTS,
      idempotencyKey: "at-ceiling",
    });
    expect(after.availableCents).toBe(MAX_ESCROW_AMOUNT_CENTS);
  });

  it("rejects a DEPOSIT one cent above the ceiling, writing nothing", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: MAX_ESCROW_AMOUNT_CENTS + 1,
        idempotencyKey: "over-ceiling",
      }),
    ).rejects.toThrow(EscrowAmountTooLargeError);
    expect(fp.ledgerEntries.size).toBe(0);
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(after!.availableCents).toBe(0);
  });

  it("rejects a debit (ADJUSTMENT) whose MAGNITUDE exceeds the ceiling, regardless of sign", async () => {
    const account = await seedAccount();
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "ADJUSTMENT",
        amountCents: -(MAX_ESCROW_AMOUNT_CENTS + 1),
        idempotencyKey: "over-ceiling-debit",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(EscrowAmountTooLargeError);
  });

  it("is checked BEFORE the account is fetched — rejects even for a nonexistent account", async () => {
    await expect(
      postLedgerEntry({
        escrowAccountId: "does-not-exist",
        type: "DEPOSIT",
        amountCents: MAX_ESCROW_AMOUNT_CENTS + 1,
        idempotencyKey: "no-account",
      }),
    ).rejects.toThrow(EscrowAmountTooLargeError);
  });
});

describe("postLedgerEntry — idempotent double-post", () => {
  it("a retried DEPOSIT with the same idempotencyKey is a no-op ack (bucket unchanged)", async () => {
    const account = await seedAccount();
    const input = {
      escrowAccountId: account.id,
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
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "shared-key",
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: b.id,
        type: "DEPOSIT",
        amountCents: 1_000,
        idempotencyKey: "shared-key",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("round 2 (M3): a replayed key with a DIFFERENT payload throws IdempotencyPayloadMismatchError, never a stale duplicate", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "reused-key",
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: 2_000, // different amount, same key
        idempotencyKey: "reused-key",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "ADJUSTMENT", // different type, same key
        amountCents: 1_000,
        idempotencyKey: "reused-key",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);
  });
});

describe("postLedgerEntry — concurrent posting (interactive tx semantics + version guard)", () => {
  it("uses prisma.$transaction (an interactive transaction), not a raw call", async () => {
    const account = await seedAccount();
    const spy = vi.spyOn(fp.client, "$transaction");
    await postLedgerEntry({
      escrowAccountId: account.id,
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
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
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
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 500,
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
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
        type: "ADJUSTMENT",
        amountCents: 250,
        idempotencyKey: "adj-no-actor",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);

    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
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
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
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
        type: "DEPOSIT",
        amountCents: 100,
        idempotencyKey: "frozen-deposit",
      }),
    ).rejects.toThrow(EscrowAccountFrozenError);

    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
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
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 400,
    });
    const afterReserve = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(afterReserve!.availableCents).toBe(600);
    expect(afterReserve!.reservedCents).toBe(400);

    const { entry, account: afterPayout } = await postLedgerEntry({
      escrowAccountId: account.id,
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
    expect(afterPayout.lifetimePaidOutCents).toBe(BigInt(150));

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
        type: "PAYOUT",
        amountCents: -10,
        idempotencyKey: "payout-no-resv",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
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
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 200,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -190,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT_FEE",
      amountCents: -10,
      idempotencyKey: "payout-fee:1",
      reservationId: reservation.id,
    });
    expect(after.reservedCents).toBe(0);
    expect(after.lifetimePaidOutCents).toBe(BigInt(200));
    const finalReservation = await fp.client.escrowReservation.findUnique({
      where: { id: reservation.id },
    });
    expect(finalReservation!.status).toBe("CONSUMED");
    expect(finalReservation!.resolvedAt).not.toBeNull();
  });

  it("round 1 (C2): rejects a PAYOUT whose reservation belongs to a DIFFERENT account", async () => {
    const a = await seedAccount("brand_a");
    const b = await seedAccount("brand_b");
    await postLedgerEntry({
      escrowAccountId: a.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed-a",
    });
    const reservationOnA = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: a.id,
      payCycleId: "cycle_a",
      amountCents: 500,
    });
    await postLedgerEntry({
      escrowAccountId: b.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed-b",
    });

    await expect(
      postLedgerEntry({
        escrowAccountId: b.id, // claims to be B...
        type: "PAYOUT",
        amountCents: -100,
        idempotencyKey: "cross-account-payout",
        reservationId: reservationOnA.id, // ...but the reservation is A's
      }),
    ).rejects.toThrow(ReservationAccountMismatchError);

    // Neither account's reservedCents moved.
    const freshA = await fp.client.escrowAccount.findUnique({ where: { id: a.id } });
    const freshB = await fp.client.escrowAccount.findUnique({ where: { id: b.id } });
    expect(freshA!.reservedCents).toBe(500);
    expect(freshB!.reservedCents).toBe(0);
  });
});

describe("postLedgerEntry — PAYOUT_REVERSAL (round 2, H1: reopen/un-consume)", () => {
  it("reverses a fully CONSUMED reservation back to OPEN and credits reservedCents", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 300,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -300,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    const consumed = await fp.client.escrowReservation.findUnique({ where: { id: reservation.id } });
    expect(consumed!.status).toBe("CONSUMED");

    const { entry, account: afterReversal } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT_REVERSAL",
      amountCents: 300,
      idempotencyKey: "reversal:payout:1",
      reservationId: reservation.id,
      refType: "PAYOUT_TRANSFER",
      refId: "transfer_1",
    });
    expect(entry.amountCents).toBe(300);
    expect(afterReversal.reservedCents).toBe(300);
    expect(afterReversal.lifetimePaidOutCents).toBe(BigInt(0)); // net zero after full reversal

    const reopened = await fp.client.escrowReservation.findUnique({ where: { id: reservation.id } });
    expect(reopened!.status).toBe("OPEN");
    expect(reopened!.consumedCents).toBe(0);
    expect(reopened!.resolvedAt).toBeNull();

    // The reopened reservation can be consumed again (a retry through the
    // SAME reservation — the whole point of H1).
    const retried = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -300,
      idempotencyKey: "payout:1-retry",
      reservationId: reservation.id,
    });
    expect(retried.account.reservedCents).toBe(0);
  });

  it("supports a PARTIAL reversal, staying OPEN with the un-reversed portion still consumed", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 500,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -500,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    const { account: after } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT_REVERSAL",
      amountCents: 200,
      idempotencyKey: "reversal:partial",
      reservationId: reservation.id,
    });
    expect(after.reservedCents).toBe(200);
    const reservationAfter = await fp.client.escrowReservation.findUnique({
      where: { id: reservation.id },
    });
    expect(reservationAfter!.status).toBe("OPEN");
    expect(reservationAfter!.consumedCents).toBe(300);
  });

  it("rejects reversing more than was ever consumed", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 300,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -100,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "PAYOUT_REVERSAL",
        amountCents: 101,
        idempotencyKey: "reversal:too-much",
        reservationId: reservation.id,
      }),
    ).rejects.toThrow(ReservationReversalExceedsConsumedError);
  });

  it("rejects a non-positive PAYOUT_REVERSAL amount", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 100,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 100,
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "PAYOUT_REVERSAL",
        amountCents: -1,
        idempotencyKey: "bad-reversal",
        reservationId: reservation.id,
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("is idempotent — a redelivered reversal webhook with the same key is a no-op", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "seed",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 300,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -300,
      idempotencyKey: "payout:1",
      reservationId: reservation.id,
    });
    const input = {
      escrowAccountId: account.id,
      type: "PAYOUT_REVERSAL" as const,
      amountCents: 300,
      idempotencyKey: "reversal:1",
      reservationId: reservation.id,
    };
    const first = await postLedgerEntry(input);
    const second = await postLedgerEntry(input);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.account.reservedCents).toBe(300); // not double-credited
  });
});

describe("deriveEscrowBalances / assertEscrowInvariant — derive-vs-cache", () => {
  it("derived buckets match cached buckets through a deposit -> fee -> reserve -> payout -> release sequence", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "d1",
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT_FEE",
      amountCents: -80,
      idempotencyKey: "f1",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 3_000,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -2_000,
      idempotencyKey: "p1",
      reservationId: reservation.id,
    });

    const derivedMidway = await deriveEscrowBalances(account.id, fp.tx);
    const cachedMidway = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(derivedMidway.availableCents).toEqual(cachedMidway!.availableCents);
    expect(derivedMidway.reservedCents).toEqual(cachedMidway!.reservedCents);

    // Release the remaining 1,000c of the reservation back to available.
    await releaseEscrowReservationInTx(fp.tx, {
      reservationId: reservation.id,
      idempotencyKey: "release:1",
    });

    const derivedFinal = await assertEscrowInvariant(account.id, fp.tx);
    const cachedFinal = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(derivedFinal.availableCents).toBe(cachedFinal!.availableCents);
    expect(derivedFinal.reservedCents).toBe(cachedFinal!.reservedCents);
    expect(cachedFinal!.availableCents).toBe(10_000 - 80 - 3_000 + 1_000);
    expect(cachedFinal!.reservedCents).toBe(0);
  });

  it("still holds after a PAYOUT_REVERSAL (round 2, H1)", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "d1",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 500,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -400,
      idempotencyKey: "p1",
      reservationId: reservation.id,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT_REVERSAL",
      amountCents: 150,
      idempotencyKey: "r1",
      reservationId: reservation.id,
    });
    const derived = await assertEscrowInvariant(account.id, fp.tx);
    const cached = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(derived.availableCents).toBe(cached!.availableCents);
    expect(derived.reservedCents).toBe(cached!.reservedCents);
  });

  it("throws EscrowInvariantViolationError when the cache has drifted from history", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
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

  it("round 2 (C1a): throws EscrowConsumptionMismatchError when a reservation's consumedCents diverges from the ledger's net payout total", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "d1",
    });
    const reservation = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_1",
      amountCents: 500,
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -300,
      idempotencyKey: "p1",
      reservationId: reservation.id,
    });
    // Directly corrupt consumedCents WITHOUT a matching ledger entry — the
    // exact bypass class this cross-check exists to catch. Also move the
    // account's cached reservedCents by the SAME delta so the plain
    // available/reserved cache-vs-derived check STAYS green (both sides
    // agree reservedCents is now 150) — isolating this to ONLY the
    // consumption cross-check, which compares against the LEDGER (still
    // only ever debited 300, never 350).
    await fp.client.escrowReservation.updateMany({
      where: { id: reservation.id, status: "OPEN" },
      data: { consumedCents: 350 },
    });
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id },
      data: { reservedCents: 150 }, // 500 - 0(released) - 350(consumed) = 150
    });
    await expect(assertEscrowInvariant(account.id, fp.tx)).rejects.toThrow(
      EscrowConsumptionMismatchError,
    );
  });

  it("derives zero balances for a freshly created account with no history", async () => {
    const account = await seedAccount();
    const derived = await deriveEscrowBalances(account.id, fp.tx);
    expect(derived.availableCents).toBe(0);
    expect(derived.reservedCents).toBe(0);
  });

  it("round 2 (M7): the stand-alone entrypoint (no explicit client) opens its own RepeatableRead transaction under the account's lock", async () => {
    const account = await seedAccount();
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 500,
      idempotencyKey: "d1",
    });
    const spy = vi.spyOn(fp.client, "$transaction");
    const derived = await assertEscrowInvariant(account.id); // no second arg
    expect(derived.availableCents).toBe(500);
    expect(spy).toHaveBeenCalledTimes(1);
    const [, options] = spy.mock.calls[0];
    expect((options as { isolationLevel?: string } | undefined)?.isolationLevel).toBe(
      "RepeatableRead",
    );
  });
});
