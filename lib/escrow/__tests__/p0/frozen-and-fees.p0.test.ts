/**
 * Escrow P0 verification suite — FROZEN enforcement (M1) + PAYOUT_FEE
 * reservation sizing (H3). See ledger-core.p0.test.ts's header for the
 * triage-vs-hardened-branch drift note.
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

import { postLedgerEntry, postLedgerEntryInTx } from "@/lib/escrow/ledger";
import { createEscrowReservationInTx, releaseEscrowReservationInTx } from "@/lib/escrow/reservation";
import { EscrowAccountFrozenError, ReservationOverdrawError, StaleEscrowVersionError } from "@/lib/escrow/errors";
import { computeOwedCents } from "@/lib/escrow/cycle-close";
import { Prisma } from "@prisma/client";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

async function seedAccount(brandId: string) {
  return fp.client.escrowAccount.create({ data: { brandId } });
}

// ─── P0 #8 (M1): FROZEN blocks standalone consume/release + interleave ────
describe("P0 #8 (M1): FROZEN blocks every bucket-mutating write except ADJUSTMENT, race-proof", () => {
  it("PAYOUT (consume) on a FROZEN account throws EscrowAccountFrozenError, reservedCents/lifetimePaidOutCents unchanged", async () => {
    const account = await seedAccount("brand_M1a");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:m1a",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_m1a",
        amountCents: 10_000,
      });
    const frozen = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: frozen!.version, status: "ACTIVE" },
      data: { status: "FROZEN", version: { increment: 1 } },
    });

    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "PAYOUT",
        amountCents: -4_000,
        reservationId: resv.id,
        idempotencyKey: "payout:m1a",
      }),
    ).rejects.toThrow(EscrowAccountFrozenError);

    const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    const finalResv = await fp.client.escrowReservation.findUnique({ where: { id: resv.id } });
    expect(finalAccount!.reservedCents).toBe(10_000);
    expect(finalAccount!.lifetimePaidOutCents).toBe(BigInt(0));
    expect(finalResv!.consumedCents).toBe(0);
  });

  it("standalone release on a FROZEN account throws EscrowAccountFrozenError, buckets unchanged", async () => {
    const account = await seedAccount("brand_M1b");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:m1b",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_m1b",
        amountCents: 10_000,
      });
    const before = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: before!.version, status: "ACTIVE" },
      data: { status: "FROZEN", version: { increment: 1 } },
    });

    await expect(
      releaseEscrowReservationInTx(fp.tx, {
        reservationId: resv.id,
        idempotencyKey: "release:m1b",
      }),
    ).rejects.toThrow(EscrowAccountFrozenError);

    const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(finalAccount!.availableCents).toBe(0);
    expect(finalAccount!.reservedCents).toBe(10_000);
  });

  it("interleave: account flips FROZEN between PAYOUT's read and its guarded write -> rejected, nothing mutates (status is IN the CAS WHERE)", async () => {
    const account = await seedAccount("brand_M1c");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 10_000,
      idempotencyKey: "dep:m1c",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_m1c",
        amountCents: 10_000,
      });

    let hooked = false;
    const originalFindUnique = fp.client.escrowAccount.findUnique;
    fp.client.escrowAccount.findUnique = (async (args: Parameters<typeof originalFindUnique>[0]) => {
      const result = await originalFindUnique(args);
      // Flip AFTER the frozen-status read this call just performed (so the
      // frozen check above already saw ACTIVE and let the call proceed) but
      // BEFORE its guarded accountCas write below.
      if (!hooked && args.where.id === account.id && result?.status === "ACTIVE") {
        hooked = true;
        const row = fp.accounts.get(account.id)!;
        row.status = "FROZEN"; // no version bump — simulates a racing freeze
      }
      return result;
    }) as typeof originalFindUnique;

    await expect(
      postLedgerEntryInTx(fp.tx, {
        escrowAccountId: account.id,
        type: "PAYOUT",
        amountCents: -4_000,
        reservationId: resv.id,
        idempotencyKey: "payout:m1c:race",
      }),
    ).rejects.toThrow(StaleEscrowVersionError);

    const finalResv = await fp.client.escrowReservation.findUnique({ where: { id: resv.id } });
    expect(finalResv!.consumedCents).toBe(0); // nothing mutated
  });
});

// ─── P0 #7 (H3): PAYOUT_FEE vs gross-only reservation overdraws ───────────
describe("P0 #7 (H3): a gross-only reservation cannot absorb PAYOUT_FEE legs — wedges mid-disbursement", () => {
  it("consuming gross + per-leg fees against a gross-only 100000c reservation overdraws before every leg lands", async () => {
    const account = await seedAccount("brand_H3");
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: 100_000,
      idempotencyKey: "dep:h3",
    });
    const resv = await createEscrowReservationInTx(fp.tx, {
        escrowAccountId: account.id,
        payCycleId: "cycle_h3",
        amountCents: 100_000, // Σ gross ONLY — no fee headroom (the H3 gap)
      });

    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT",
      amountCents: -60_000,
      reservationId: resv.id,
      idempotencyKey: "h3:payout1",
    });
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "PAYOUT_FEE",
      amountCents: -175,
      reservationId: resv.id,
      idempotencyKey: "h3:fee1",
    });
    // remaining = 100000 - 60000 - 175 = 39825c; the next gross leg (40000)
    // alone already exceeds it — the sequence wedges mid-disbursement,
    // exactly the partial-send state the spec forbids.
    await expect(
      postLedgerEntry({
        escrowAccountId: account.id,
        type: "PAYOUT",
        amountCents: -40_000,
        reservationId: resv.id,
        idempotencyKey: "h3:payout2",
      }),
    ).rejects.toThrow(ReservationOverdrawError);
  });

  // BLOCKED-BY: H3 — computeOwedCents (lib/escrow/cycle-close.ts) sums Σ
  // gross ONLY; the coordinator's companion fix (close-time reserve = Σ
  // gross + Σ payoutFee + crossBorder + FX estimate, reusing
  // connect-payouts-worker's fee helpers) is NOT implemented anywhere in
  // this merge. `it.fails`: the assertion below IS the desired/correct
  // behavior; it fails today by design.
  it.fails(
    "close-time reserve headroom includes an estimated fee component, not gross alone (H3 — currently unimplemented)",
    () => {
      const grossOnly = computeOwedCents([{ totalPay: new Prisma.Decimal("600.00") }]);
      // The companion fix's contract: the reservation amountCents actually
      // passed to createEscrowReservation must exceed the raw gross sum by
      // some nonzero fee-estimate headroom. computeOwedCents is the ONLY
      // function in cycle-close.ts that computes this figure — today it
      // returns exactly the gross sum, so this equality (which SHOULD be a
      // strict `>`, not `===`) documents the gap by failing.
      expect(grossOnly).toBeGreaterThan(60_000);
    },
  );
});
