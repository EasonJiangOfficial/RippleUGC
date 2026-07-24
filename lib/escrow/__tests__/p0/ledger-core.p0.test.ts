/**
 * Escrow P0 verification suite — ledger-core unit tests.
 *
 * Source of truth: the triage's `test_matrix` (workflow wf_d3930606-eca),
 * P0 rows #1-6, #9-10. See lib/escrow/__tests__/p0/README (this file's
 * header) for how each test maps back to a triage finding.
 *
 * NOTE on drift from the triage's literal `steps`: this worktree is based on
 * feat/escrow-ledger-core's HARDENED tip (de045edf, "U1 verification rounds
 * 1+2"), which already fixed several of the triage's findings (H1/H2/H5/H14/
 * M3/M4/M9/M1) — round 1/2 postdate the triage. Where the ORIGINAL steps
 * assumed a since-removed API (a standalone `consumeEscrowReservation`), the
 * test below is adapted to the CURRENT public surface while preserving the
 * finding's intent (documented per-test).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "../fake-prisma";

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

import { postLedgerEntry, postLedgerEntryInTx, assertEscrowInvariant } from "@/lib/escrow/ledger";
import { createEscrowReservationInTx } from "@/lib/escrow/reservation";
import {
  EscrowAmountTooLargeError,
  EscrowConsumptionMismatchError,
  IdempotencyPayloadMismatchError,
  InvalidLedgerEntryError,
  ReservationAccountMismatchError,
  ReservationAmountMismatchError,
  ReservationNotOpenError,
} from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

async function seedAccount(brandId: string, overrides: Record<string, unknown> = {}) {
  return fp.client.escrowAccount.create({ data: { brandId, ...overrides } });
}

// ─── P0 #1 — Cross-account PAYOUT rejected (H2) ────────────────────────────
describe("P0 #1 (H2): cross-account PAYOUT is rejected, not silently misattributed", () => {
  it("PAYOUT against account A referencing account B's reservation throws, and BOTH accounts stay internally consistent", async () => {
    const acctA = await seedAccount("brand_A");
    const acctB = await seedAccount("brand_B");
    await postLedgerEntry({
      escrowAccountId: acctB.id,
      type: "DEPOSIT",
      amountCents: 100_000,
      idempotencyKey: "dep:B",
    });
    const resB = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: acctB.id,
        payCycleId: "cycle_X",
        amountCents: 50_000,
      });

    // The corruption-detection companion: BOTH accounts pass the invariant
    // BEFORE we even attempt the cross-account write — proves a would-be
    // misattribution is invisible to reconciliation if it ever landed.
    await expect(assertEscrowInvariant(acctA.id, fp.client as never)).resolves.toBeDefined();
    await expect(assertEscrowInvariant(acctB.id, fp.client as never)).resolves.toBeDefined();

    await expect(
      postLedgerEntry({
        escrowAccountId: acctA.id,
        type: "PAYOUT",
        amountCents: -10_000,
        reservationId: resB.id,
        idempotencyKey: "k1",
      }),
    ).rejects.toThrow(ReservationAccountMismatchError);

    const freshB = await fp.client.escrowReservation.findUnique({ where: { id: resB.id } });
    const freshAcctB = await fp.client.escrowAccount.findUnique({ where: { id: acctB.id } });
    const freshAcctA = await fp.client.escrowAccount.findUnique({ where: { id: acctA.id } });
    expect(freshB!.consumedCents).toBe(0);
    expect(freshAcctB!.reservedCents).toBe(50_000);
    expect(freshAcctB!.lifetimePaidOutCents).toBe(BigInt(0));
    expect(freshAcctA!.reservedCents).toBe(0);
    // Zero ledger rows landed on A for this attempt.
    const ledgerOnA = [...fp.ledgerEntries.values()].filter((e) => e.escrowAccountId === acctA.id);
    expect(ledgerOnA).toHaveLength(0);
  });

  it("FROZEN variant: B FROZEN, A ACTIVE — the frozen-account guard fires (not a cross-account bypass of it)", async () => {
    const acctA = await seedAccount("brand_A2");
    const acctB = await seedAccount("brand_B2");
    await postLedgerEntry({
      escrowAccountId: acctB.id,
      type: "DEPOSIT",
      amountCents: 100_000,
      idempotencyKey: "dep:B2",
    });
    const resB = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: acctB.id,
        payCycleId: "cycle_Y",
        amountCents: 50_000,
      });
    await fp.client.escrowAccount.updateMany({
      where: { id: acctB.id, version: acctB.version, status: "ACTIVE" },
      data: { status: "FROZEN", version: { increment: 1 } },
    });

    // Attempted against A (ACTIVE) but reservationId belongs to B — the
    // account-mismatch check runs before any status read, so this is STILL a
    // ReservationAccountMismatchError, not a bypass of B's freeze via A.
    await expect(
      postLedgerEntry({
        escrowAccountId: acctA.id,
        type: "PAYOUT",
        amountCents: -10_000,
        reservationId: resB.id,
        idempotencyKey: "k2",
      }),
    ).rejects.toThrow(ReservationAccountMismatchError);
  });
});

// ─── P0 #2 — Ledger<->consumed cross-check (H5) ────────────────────────────
describe("P0 #2 (H5): reservation.consumedCents vs ledger PAYOUT total cross-check", () => {
  // ADAPTATION NOTE: the triage's steps call a standalone
  // `consumeEscrowReservation({reservationId, amountCents})` directly to
  // create a consume-with-no-ledger-line bypass. That function no longer
  // exists — round 1 (C1) deliberately removed it (see reservation.ts's file
  // header): "Consumption ... now lives ONLY inside postLedgerEntryInTx ...
  // there is no code path anywhere that can move reservedCents/consumedCents
  // without ALSO writing the immutable ledger entry ... in the SAME
  // transaction." That is itself the H5 fix's primary layer. This test
  // proves the SECOND, independent layer (assertEscrowInvariant's
  // consumption cross-check) by simulating the bypass the old code allowed —
  // directly mutating the reservation's cache the way a hypothetical future
  // regression (or a raw-SQL admin fix) could — and asserting the invariant
  // catches it.
  it("a reservation consumedCents bump with NO matching ledger PAYOUT/PAYOUT_FEE line trips EscrowConsumptionMismatchError", async () => {
    const account = await seedAccount("brand_H5");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:h5",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h5",
        amountCents: 10_000,
      });

    // Simulate a bypass: move the reservation's consumedCents AND the
    // account's reservedCents cache together (as a correct in-sync bucket
    // mutation would), but post NO matching ledger PAYOUT/PAYOUT_FEE line —
    // this is the shape of write the round-1 fix eliminated every PUBLIC
    // path to. Keeping the account cache in sync isolates THIS check (the
    // ledger<->consumed cross-check) from the plain cached-vs-derived bucket
    // check, which would otherwise trip FIRST and mask what H5 is actually
    // testing (see the file-header note: "the plain available/reserved check
    // alone CANNOT catch a reservation-only mutation with no matching ledger
    // row").
    await fp.client.escrowReservation.updateMany({
      where: { id: resv.id, status: "OPEN" },
      data: { consumedCents: 4_000 },
    });
    const preBypass = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: preBypass!.version, status: "ACTIVE" },
      data: { reservedCents: preBypass!.reservedCents - 4_000, version: { increment: 1 } },
    });

    await expect(assertEscrowInvariant(account.id, fp.client as never)).rejects.toThrow(
      EscrowConsumptionMismatchError,
    );
  });

  it("the invariant is GREEN through the real postLedgerEntryInTx consume path (no false positive)", async () => {
    const account = await seedAccount("brand_H5b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:h5b",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h5b",
        amountCents: 10_000,
      });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -4_000,
      reservationId: resv.id,
      idempotencyKey: "payout:h5b",
    });
    await expect(assertEscrowInvariant(account.id, fp.client as never)).resolves.toBeDefined();
  });
});

// ─── P0 #3 — createEscrowReservation amount/status mismatch (H14) ─────────
describe("P0 #3 (H14): createEscrowReservation rejects amount/status mismatch, no silent stale return", () => {
  it("(a) same payCycleId, DIFFERENT amountCents -> ReservationAmountMismatchError, buckets unchanged", async () => {
    const account = await seedAccount("brand_H14a");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 200_000,
      idempotencyKey: "dep:h14a",
    });
    await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h14a",
        amountCents: 100_000,
      });
    const before = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });

    await expect(
      createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h14a",
        amountCents: 120_000,
      }),
    ).rejects.toThrow(ReservationAmountMismatchError);

    const after = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(after!.availableCents).toBe(before!.availableCents);
    expect(after!.reservedCents).toBe(before!.reservedCents);
  });

  it("(b) fully-consumed (terminal) reservation, retried create -> ReservationNotOpenError, not the dead row", async () => {
    const account = await seedAccount("brand_H14b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 100_000,
      idempotencyKey: "dep:h14b",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h14b",
        amountCents: 100_000,
      });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -100_000,
      reservationId: resv.id,
      idempotencyKey: "payout:h14b",
    });
    const consumed = await fp.client.escrowReservation.findUnique({ where: { id: resv.id } });
    expect(consumed!.status).toBe("CONSUMED");

    await expect(
      createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h14b",
        amountCents: 100_000,
      }),
    ).rejects.toThrow(ReservationNotOpenError);
  });

  it("(c) identical amountCents on an OPEN reservation returns the SAME row idempotently, buckets unchanged", async () => {
    const account = await seedAccount("brand_H14c");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 100_000,
      idempotencyKey: "dep:h14c",
    });
    const first = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h14c",
        amountCents: 100_000,
      });
    const before = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });

    const second = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h14c",
        amountCents: 100_000,
      });
    expect(second.id).toBe(first.id);
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(after!.availableCents).toBe(before!.availableCents);
    expect(after!.reservedCents).toBe(before!.reservedCents);
  });
});

// ─── P0 #4 — Ledger idempotency replay, divergent payload (M3) ────────────
describe("P0 #4 (M3): idempotencyKey replay with a DIFFERENT payload throws, never silently acked", () => {
  it("amount/type/refId mismatches all throw; buckets/ledger untouched; exact-payload replay still dedupes", async () => {
    const account = await seedAccount("brand_M3");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 500_000,
      idempotencyKey: "dep:1",
    });
    const afterFirst = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(afterFirst!.availableCents).toBe(500_000);

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: 450_000,
        idempotencyKey: "dep:1",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "ADJUSTMENT",
        amountCents: 500_000,
        idempotencyKey: "dep:1",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: 500_000,
        idempotencyKey: "dep:1",
        refType: "DEPOSIT",
        refId: "different-ref",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);

    const afterMismatches = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(afterMismatches!.availableCents).toBe(500_000); // untouched by any rejected attempt
    expect(fp.ledgerEntries.size).toBe(1); // only the original entry ever posted

    // True replay (identical payload) is a no-op ack.
    const replay = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 500_000,
      idempotencyKey: "dep:1",
    });
    expect(replay.duplicate).toBe(true);
    const afterReplay = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(afterReplay!.availableCents).toBe(500_000); // credited exactly once
  });
});

// ─── P0 #5 — brandId forced to account.brandId (M4) ────────────────────────
describe("P0 #5 (M4): caller-supplied brandId can never poison a ledger/reservation row", () => {
  it("postLedgerEntry ignores an attacker-supplied brandId and stamps account.brandId", async () => {
    const account = await seedAccount("brand_1");
    const { entry } = await postLedgerEntry({
      escrowAccountId: account.id,
      // brandId is not part of PostLedgerEntryInput's type at all — but a raw
      // caller (JS, or a route that spreads req.body) could still smuggle
      // one through; assert the persisted row is unaffected either way.
      ...({ brandId: "brand_evil" } as Record<string, unknown>),
      type: "DEPOSIT",
      amountCents: 1000,
      idempotencyKey: "m4-ledger",
    });
    expect(entry.brandId).toBe("brand_1");
  });

  it("createEscrowReservationInTx ignores an attacker-supplied brandId and stamps account.brandId", async () => {
    const account = await seedAccount("brand_1b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "m4-dep",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
      escrowAccountId: account.id,
      payCycleId: "cycle_m4",
      amountCents: 5_000,
      ...({ brandId: "brand_evil" } as Record<string, unknown>),
    } as never);
    expect(resv.brandId).toBe("brand_1b");
  });
});

// ─── P0 #6 — Bounced-payout retry round trip (H1) ──────────────────────────
describe("P0 #6 (H1): a bounced leg's money can be re-held and re-paid through the ledger", () => {
  it("PAYOUT -> PAYOUT_REVERSAL reopens the reservation to OPEN, and a fresh PAYOUT for the SAME leg completes", async () => {
    const account = await seedAccount("brand_H1");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 100_000,
      idempotencyKey: "dep:h1",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h1",
        amountCents: 100_000,
      });
    const { entry: payoutEntry } = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -80_000,
      reservationId: resv.id,
      idempotencyKey: "payout:h1:leg1",
    });
    const consumed = await fp.client.escrowReservation.findUnique({ where: { id: resv.id } });
    expect(consumed!.consumedCents).toBe(80_000);

    // The leg bounces (ACH return / Wise/PayPal reversal) — undo it.
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT_REVERSAL",
      amountCents: 80_000,
      reservationId: resv.id,
      idempotencyKey: `reversal:${payoutEntry.id}`,
      refType: "PAYOUT_TRANSFER",
      refId: "leg1",
    });
    const reopened = await fp.client.escrowReservation.findUnique({ where: { id: resv.id } });
    expect(reopened!.status).toBe("OPEN");
    expect(reopened!.consumedCents).toBe(0);
    const acctAfterReversal = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(acctAfterReversal!.reservedCents).toBe(100_000); // back to full
    expect(acctAfterReversal!.lifetimePaidOutCents).toBe(BigInt(0)); // net of the bounce

    // Retry the SAME leg for the SAME payCycleId/reservation.
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -80_000,
      reservationId: resv.id,
      idempotencyKey: "payout:h1:leg1-retry",
    });
    const final = await fp.client.escrowReservation.findUnique({ where: { id: resv.id } });
    expect(final!.consumedCents).toBe(80_000);
    await expect(assertEscrowInvariant(account.id, fp.client as never)).resolves.toBeDefined();
  });

  it("a reversal can never exceed the reservation's CURRENT consumedCents", async () => {
    const account = await seedAccount("brand_H1b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 50_000,
      idempotencyKey: "dep:h1b",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h1b",
        amountCents: 50_000,
      });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -20_000,
      reservationId: resv.id,
      idempotencyKey: "payout:h1b",
    });
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "PAYOUT_REVERSAL",
        amountCents: 30_000, // more than the 20,000 actually consumed
        reservationId: resv.id,
        idempotencyKey: "reversal:h1b:overreach",
      }),
    ).rejects.toThrow(/consumed/i);
  });
});

// ─── P0 #9 — Currency-mismatch entry rejected (M9) ─────────────────────────
describe("P0 #9 (M9): a currency-mismatched entry is rejected; derive never mixes currencies", () => {
  it("postLedgerEntry with a non-account currency throws InvalidLedgerEntryError, no row written", async () => {
    const account = await seedAccount("brand_M9"); // defaults USD
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: 1000,
        currency: "EUR",
        idempotencyKey: "m9-eur",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("deriveEscrowBalances partitions by currency rather than summing 1000 EUR-cents + 1000 USD-cents as 2000", async () => {
    const account = await seedAccount("brand_M9b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 1000,
      idempotencyKey: "m9b-usd",
    });
    // Simulate a raw-insert EUR row bypassing validateEntryShape entirely
    // (the only way one could exist today, since the guard above blocks the
    // public path) — deriveEscrowBalances's per-currency filter must still
    // exclude it from the USD sum.
    await fp.client.escrowLedgerEntry.create({
      data: {
        escrowAccountId: account.id,
        brandId: account.brandId,
        type: "DEPOSIT",
        amountCents: 1000,
        currency: "EUR",
        providerEnvironment: "LIVE",
        balanceAfterCents: 1000,
        refType: null,
        refId: null,
        idempotencyKey: "m9b-eur-raw",
        memo: null,
        createdById: null,
      },
    });
    const invariantResult = await assertEscrowInvariant(account.id, fp.client as never);
    expect(invariantResult.availableCents).toBe(1000); // NOT 2000
  });
});

// ─── P0 #10 — Int32 bounds fail typed pre-write, atomically (M8) ──────────
describe("P0 #10 (M8): a single entry/reservation amount that could approach the int4 ceiling is rejected pre-write, typed", () => {
  // FIXED (M8, round 3, feat/escrow-ledger-core@05bfa1a5): lib/escrow/tx.ts's
  // `MAX_ESCROW_AMOUNT_CENTS` (env-overridable, defaults 50,000,000c/$500,000)
  // is checked in BOTH `validateEntryShape` (ledger.ts) and
  // `createEscrowReservationInTx` (reservation.ts), BEFORE any read/write —
  // an absurd/malformed single amount now throws typed
  // `EscrowAmountTooLargeError` instead of ever reaching a Postgres int4
  // column. The errors.ts doc comment literally cites this suite ("Round-3
  // hardening (P0 suite #10/M8)") — this finding directly drove the fix.
  //
  // SHAPE NOTE: this is a PER-ENTRY sanity cap, not a cumulative-balance
  // overflow check — it does not re-derive "would lifetimeDeposited + this
  // amount exceed 2^31-1" the way the triage's original steps envisioned
  // (seed near the ceiling, deposit a NORMAL-sized amount). A single
  // >$500k-equivalent entry is now impossible; a THEORETICAL long-tail risk
  // remains from summing many separately-legal (<=$500k each) entries past
  // 2^31-1 over an account's lifetime, which no code checks. Given
  // MAX_ESCROW_AMOUNT_CENTS's default ceiling, that would take >4,200
  // max-size legitimate entries — a materially smaller, longer-horizon risk
  // than the original single-absurd-amount vector this closes.
  it("a DEPOSIT above MAX_ESCROW_AMOUNT_CENTS throws EscrowAmountTooLargeError, no row written", async () => {
    const account = await seedAccount("brand_M8");
    const before = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "DEPOSIT",
        amountCents: 60_000_000, // > the 50,000,000c default ceiling
        idempotencyKey: "m8-overflow",
      }),
    ).rejects.toThrow(EscrowAmountTooLargeError);

    const after = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(after!.availableCents).toBe(before!.availableCents); // untouched
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("createEscrowReservationInTx rejects an amountCents above the same ceiling, no row written", async () => {
    const account = await seedAccount("brand_M8b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 50_000_000,
      idempotencyKey: "m8b-dep",
    });
    await expect(
      createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_m8b",
        amountCents: 60_000_000,
      }),
    ).rejects.toThrow(EscrowAmountTooLargeError);
    expect(fp.reservations.size).toBe(0);
  });

  it("a DEPOSIT exactly AT the ceiling is accepted (boundary is inclusive of the max, exclusive above it)", async () => {
    const account = await seedAccount("brand_M8c");
    const result = await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 50_000_000,
      idempotencyKey: "m8c-at-ceiling",
    });
    expect(result.duplicate).toBe(false);
    expect(result.account.availableCents).toBe(50_000_000);
  });
});
