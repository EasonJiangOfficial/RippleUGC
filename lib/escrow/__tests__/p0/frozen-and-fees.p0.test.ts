/**
 * Escrow P0 verification suite — FROZEN enforcement (M1) + PAYOUT_FEE
 * reservation sizing (H3). See ledger-core.p0.test.ts's header for the
 * triage-vs-hardened-branch drift note.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

  // FIXED for the CONNECT lane (H3, U3 round 2, 1d84055f): computeOwedCents
  // itself stays gross-only BY DESIGN (it's the raw "owed" figure shown to
  // the brand — spec §3.3 step 4's estimate). The fee-inclusive RESERVE
  // headroom is added one call site up, in lib/pay-cycle-service.ts's
  // escrow branch: `owedCents = grossOwedCents + connectFeeEstimateCents`,
  // where `connectFeeEstimateCents` is
  // `connectFeeBreakdown.payoutFeesCents + .crossBorderFeesCents +
  // .fxEstimateCents` — the SAME `computeFundingPlan` fee breakdown the
  // legacy Connect funding path already used, reused verbatim (not
  // re-derived) — ONLY when the Connect lane is active for this close
  // (`connectLaneActive`). This is a source-presence check (not a full
  // closePayCycle+Connect-lane integration run, which would need a much
  // larger harness than this file's) — it directly verifies the fix
  // landed at its actual call site with the correct arithmetic shape.
  it("lib/pay-cycle-service.ts sizes the Connect-lane escrow reservation to gross + payoutFee + crossBorder + FX estimate, not gross alone", () => {
    const source = readFileSync(
      join(__dirname, "../../../pay-cycle-service.ts"),
      "utf8",
    );
    expect(source).toMatch(
      /connectFeeEstimateCents\s*=\s*connectFeeBreakdown\s*\?\s*connectFeeBreakdown\.payoutFeesCents\s*\+\s*connectFeeBreakdown\.crossBorderFeesCents\s*\+\s*connectFeeBreakdown\.fxEstimateCents/,
    );
    expect(source).toMatch(/owedCents\s*=\s*grossOwedCents\s*\+\s*connectFeeEstimateCents/);
  });

  // RESIDUAL GAP (documented, not this suite's to fix): the Wise/manual
  // lanes have no codified rail-fee estimator (unlike Connect's
  // computeFundingPlan breakdown), so a Wise-routed escrow close still
  // reserves gross-only — the SAME overdraw this describe block's first
  // test proves at the ledger level remains reachable for a Wise-lane
  // cycle. U3's own comment names U7's actuals true-up as the documented
  // backstop, not a fix at reservation time.
  it("computeOwedCents itself (the brand-visible ESTIMATE) is intentionally gross-only — the fee headroom lives at the call site, not here", () => {
    const grossOnly = computeOwedCents([{ totalPay: new Prisma.Decimal("600.00") }]);
    expect(grossOnly).toBe(60_000);
  });
});
