/**
 * Pay stack 3 — maturity payments dispatch: the escrow reversal ledger
 * primitive (postMaturityPayoutReversalLedgerEntryInTx) and the drift-free
 * settle → fail → reverse → retry lifecycle it participates in.
 *
 * The settle-time consume (postMaturityPayoutLedgerEntryInTx) already has
 * indirect coverage via lib/pay-cycle-maturity; this suite adds the DISPATCH
 * counterpart the maturity-payout routes exercise:
 *   - a MATURITY_PAYOUT_REVERSAL credits reservedCents back, DECREMENTS
 *     lifetimePaidOutCents, and REOPENS the (CONSUMED) reservation to OPEN;
 *   - it is idempotency-keyed — a repeat definitive failure never double-credits;
 *   - it refuses to reverse more than was consumed;
 *   - across arbitrarily many failure→reversal→retry cycles the recomputed
 *     balances (deriveEscrowBalances) NEVER drift from the cached account
 *     columns, and reservationConsumed always equals the net ledger payout debit.
 *
 * Uses the stateful in-memory fake-prisma (like reservation.test.ts /
 * ledger.test.ts) so the assertions are on real reconstructed balances, not
 * choreographed mock returns.
 */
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

import { postLedgerEntry, deriveEscrowBalances } from "@/lib/escrow/ledger";
import {
  createEscrowMaturityReservationInTx,
  postMaturityPayoutLedgerEntryInTx,
  postMaturityPayoutReversalLedgerEntryInTx,
  MaturityReservationReversalExceedsConsumedError,
} from "@/lib/escrow/maturity-reservation";
import { InvalidLedgerEntryError } from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

const SETTLEMENT = "settle_1";
const SETTLE_KEY = `maturity-settle:${SETTLEMENT}`;
const REVERSAL_KEY = "maturity-reversal:mp_1";
const RETRY_KEY = "maturity-payout-retry:mp_1";

/** Fund an account, then reserve `amountCents` against a settlement and consume
 * the WHOLE reservation once (exactly what settleCycleMaturity does at settle
 * time), leaving it CONSUMED — the state a maturity payout begins dispatch in. */
async function settledAccount(fundCents: number, reserveCents: number) {
  const account = await fp.client.escrowAccount.create({ data: { brandId: "brand_1" } });
  await postLedgerEntry({
    escrowAccountId: account.id,
    type: "DEPOSIT",
    amountCents: fundCents,
    idempotencyKey: `seed:${account.id}`,
  });
  await createEscrowMaturityReservationInTx(fp.tx, {
    escrowAccountId: account.id,
    settlementId: SETTLEMENT,
    amountCents: reserveCents,
  });
  await postMaturityPayoutLedgerEntryInTx(fp.tx, {
    escrowAccountId: account.id,
    settlementId: SETTLEMENT,
    amountCents: reserveCents,
    idempotencyKey: SETTLE_KEY,
  });
  return account.id;
}

async function reservationRow() {
  const [row] = await fp.client.escrowMaturityReservation.findMany({});
  return row;
}

/** Assert the recomputed-from-history balances match the cached account columns
 * AND that reservation-consumed equals the net ledger payout debit — the two
 * invariants the nightly escrow reconciliation sweep enforces. */
async function expectDriftFree(escrowAccountId: string) {
  const account = await fp.client.escrowAccount.findUnique({ where: { id: escrowAccountId } });
  const derived = await deriveEscrowBalances(escrowAccountId, fp.tx);
  // `+ 0` normalizes IEEE −0 (ledgerPayoutDebitCents is `-netPayoutSigned`, so a
  // zero net yields −0) to +0 — Object.is-based `toBe` otherwise distinguishes
  // them, which is irrelevant for a cents balance.
  expect(derived.availableCents + 0).toBe(account!.availableCents + 0);
  expect(derived.reservedCents + 0).toBe(account!.reservedCents + 0);
  expect(derived.reservationConsumedCents + 0).toBe(derived.ledgerPayoutDebitCents + 0);
}

describe("postMaturityPayoutReversalLedgerEntryInTx — reopen on definitive failure", () => {
  it("credits reservedCents back, decrements lifetimePaidOut, and REOPENS the CONSUMED reservation to OPEN", async () => {
    const accountId = await settledAccount(100_000, 100_000);

    // Precondition: settle consumed the whole reservation.
    const beforeAccount = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(beforeAccount!.reservedCents).toBe(0);
    expect(beforeAccount!.availableCents).toBe(0);
    expect(beforeAccount!.lifetimePaidOutCents).toBe(BigInt(100_000));
    expect((await reservationRow()).status).toBe("CONSUMED");

    const { account, duplicate } = await postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: SETTLEMENT,
      amountCents: 100_000,
      idempotencyKey: REVERSAL_KEY,
      refType: "PayCycleMaturityPayment",
      refId: "mp_1",
    });

    expect(duplicate).toBe(false);
    // Money credited back into the reserved bucket; nothing has NET left.
    expect(account.reservedCents).toBe(100_000);
    expect(account.lifetimePaidOutCents).toBe(BigInt(0));

    const reservation = await reservationRow();
    expect(reservation.status).toBe("OPEN");
    expect(reservation.consumedCents).toBe(0);
    expect(reservation.resolvedAt).toBeNull();

    // A MATURITY_PAYOUT_REVERSAL was written as a POSITIVE credit.
    const entry = await fp.client.escrowLedgerEntry.findUnique({
      where: { idempotencyKey: REVERSAL_KEY },
    });
    expect(entry!.type).toBe("MATURITY_PAYOUT_REVERSAL");
    expect(entry!.amountCents).toBe(100_000);

    await expectDriftFree(accountId);
  });

  it("is idempotency-keyed — a repeat definitive failure with the SAME key is a no-op, never a double-credit", async () => {
    const accountId = await settledAccount(100_000, 100_000);

    const first = await postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: SETTLEMENT,
      amountCents: 100_000,
      idempotencyKey: REVERSAL_KEY,
    });
    const second = await postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: SETTLEMENT,
      amountCents: 100_000,
      idempotencyKey: REVERSAL_KEY,
    });

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    // Reserved was credited exactly ONCE.
    expect(second.account.reservedCents).toBe(100_000);
    expect(second.account.lifetimePaidOutCents).toBe(BigInt(0));
    // Exactly one reversal entry on the ledger.
    const reversals = [...fp.ledgerEntries.values()].filter(
      (e) => e.type === "MATURITY_PAYOUT_REVERSAL",
    );
    expect(reversals).toHaveLength(1);
    await expectDriftFree(accountId);
  });

  it("refuses to reverse MORE than was consumed (nothing that much ever left to reverse)", async () => {
    const accountId = await settledAccount(100_000, 100_000);
    await expect(
      postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
        escrowAccountId: accountId,
        settlementId: SETTLEMENT,
        amountCents: 100_001, // consumed was only 100,000
        idempotencyKey: REVERSAL_KEY,
      }),
    ).rejects.toThrow(MaturityReservationReversalExceedsConsumedError);
    // Nothing moved.
    const account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(account!.reservedCents).toBe(0);
    expect((await reservationRow()).status).toBe("CONSUMED");
  });

  it("rejects a reversal keyed for a DIFFERENT EscrowAccount (key reuse across accounts)", async () => {
    const accountId = await settledAccount(100_000, 100_000);
    // Post the reversal against the real account first.
    await postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: SETTLEMENT,
      amountCents: 100_000,
      idempotencyKey: REVERSAL_KEY,
    });
    const other = await fp.client.escrowAccount.create({ data: { brandId: "brand_2" } });
    await expect(
      postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
        escrowAccountId: other.id,
        settlementId: SETTLEMENT,
        amountCents: 100_000,
        idempotencyKey: REVERSAL_KEY, // same key, different account
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });
});

describe("maturity dispatch lifecycle — no ledger drift across settle → fail → reverse → retry", () => {
  it("stays drift-free after a reversal AND a subsequent successful retry re-consume", async () => {
    const accountId = await settledAccount(100_000, 100_000);
    await expectDriftFree(accountId); // after settle

    // Definitive failure → reversal reopens the reservation.
    await postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: SETTLEMENT,
      amountCents: 100_000,
      idempotencyKey: REVERSAL_KEY,
    });
    await expectDriftFree(accountId); // after reversal
    expect((await reservationRow()).status).toBe("OPEN");

    // Retry succeeds → re-consume under a FRESH key.
    await postMaturityPayoutLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: SETTLEMENT,
      amountCents: 100_000,
      idempotencyKey: RETRY_KEY,
    });
    await expectDriftFree(accountId); // after retry re-consume

    const reservation = await reservationRow();
    expect(reservation.status).toBe("CONSUMED");
    expect(reservation.consumedCents).toBe(100_000);

    // Net one payout's worth of money has left over the whole lifecycle.
    const account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(account!.lifetimePaidOutCents).toBe(BigInt(100_000));
    expect(account!.reservedCents).toBe(0);
    expect(account!.availableCents).toBe(0);
  });

  it("stays drift-free across TWO full fail→reverse→retry cycles (each under its own keys)", async () => {
    const accountId = await settledAccount(100_000, 100_000);

    for (const cycle of [1, 2]) {
      await postMaturityPayoutReversalLedgerEntryInTx(fp.tx, {
        escrowAccountId: accountId,
        settlementId: SETTLEMENT,
        amountCents: 100_000,
        idempotencyKey: `maturity-reversal:mp_1:c${cycle}`,
      });
      await expectDriftFree(accountId);
      await postMaturityPayoutLedgerEntryInTx(fp.tx, {
        escrowAccountId: accountId,
        settlementId: SETTLEMENT,
        amountCents: 100_000,
        idempotencyKey: `maturity-payout-retry:mp_1:c${cycle}`,
      });
      await expectDriftFree(accountId);
    }

    const account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    // Terminal state is a single consumed payout, no drift.
    expect(account!.lifetimePaidOutCents).toBe(BigInt(100_000));
    expect(account!.reservedCents).toBe(0);
    expect((await reservationRow()).status).toBe("CONSUMED");
  });
});
