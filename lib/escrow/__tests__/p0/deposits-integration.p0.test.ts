/**
 * Escrow P0 verification suite — P0 #16 (C1, H4), P0 #17 (M11/H11 partial),
 * P0 #18a (M10, handler level). Drives lib/escrow/deposits.ts's exported
 * webhook handlers directly against createDepositsFakePrisma() (U2's own
 * test helper) — the actual epic-owned integration seam. The route-level
 * dispatch-ORDER half of P0 #18 (proving the escrow match short-circuits
 * BEFORE the generic plan/portfolio alert) lives in its own file,
 * m10-dispatch-order.p0.test.ts, which needs a different (route-level) mock
 * shape.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDepositsFakePrisma } from "../deposits-fake-prisma";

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

const mockRecordAlert = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: mockRecordAlert }));

const mockRecordBrandDebt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/debt", () => ({ recordBrandDebt: (...a: unknown[]) => mockRecordBrandDebt(...a) }));

import {
  handleEscrowDepositChargeRefunded,
  handleEscrowDepositChargeDisputeCreated,
  handleEscrowDepositPaymentIntentProcessing,
  handleEscrowDepositPaymentIntentSucceeded,
} from "@/lib/escrow/deposits";

let fp: ReturnType<typeof createDepositsFakePrisma>;

beforeEach(() => {
  fp = createDepositsFakePrisma();
  fake.current = fp.client;
  mockRecordAlert.mockClear();
  mockRecordBrandDebt.mockClear();
});

// ─── P0 #16 (C1, H4): ACH return after settlement+payout — freeze + record loss ──
describe("P0 #16 (C1, H4): a post-payout clawback freezes the account, but the shortfall is NOT recorded as debt", () => {
  it("account FROZEN + ESCROW_NEGATIVE_GUARD CRITICAL fires when the clawback cannot be fully absorbed", async () => {
      const account = fp.seedAccount({ brandId: "brand_c1", availableCents: 0 });
      // Simulate "settled, then fully paid out downstream" — the deposit's
      // full netCreditedCents already left availableCents via U3/U4's
      // reservation+PAYOUT machinery (out of this file's scope to rebuild;
      // the observable precondition this test cares about is availableCents
      // == 0 at the moment the clawback arrives).
      const deposit = await fp.client.escrowDeposit.create({
        data: {
          escrowAccountId: account.id,
          brandId: "brand_c1",
          method: "ACH_DEBIT",
          grossCents: 500_000,
          feeCents: 0,
          netCreditedCents: 500_000,
          status: "SUCCEEDED",
          stripePaymentIntentId: "pi_c1",
          idempotencyKey: "dep:c1",
        },
      });
      expect(deposit.status).toBe("SUCCEEDED");

      const result = await handleEscrowDepositChargeRefunded(
        { id: "ch_c1", payment_intent: "pi_c1" } as never,
      );
      expect(result.matched).toBe(true);

      const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
      const finalDeposit = await fp.client.escrowDeposit.findUnique({ where: { id: deposit.id } });
      expect(finalAccount!.status).toBe("FROZEN");
      expect(finalDeposit!.status).toBe("REVERSED");
      expect(mockRecordAlert).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_NEGATIVE_GUARD" }),
      );
    },
  );

  // BLOCKED-BY: H4 — lib/escrow/deposits.ts's reverseSettledEscrowDeposit
  // catches InsufficientEscrowError and calls ONLY a local, private
  // freezeEscrowAccount() (a raw ACTIVE->FROZEN updateMany) + recordAlert —
  // it never imports or calls lib/escrow/debt.ts's recordBrandDebt, so the
  // clawback shortfall is recorded NOWHERE queryable (no EscrowBrandDebt
  // row, no outstandingDebtCents bump). debt.ts (H4's primitive) exists and
  // is fully tested in isolation (lib/escrow/__tests__/debt.test.ts) but is
  // NOT wired into the one consumer this triage finding (C1/H4) is actually
  // about. `it.fails`: the assertion below is the CORRECT/desired behavior
  // per the test matrix's acceptance criteria ("the shortfall persisted
  // somewhere queryable"); it fails today by design.
  it.fails(
    "the uncovered clawback shortfall is recorded via recordBrandDebt (H4 — currently unwired)",
    async () => {
      const account = fp.seedAccount({ brandId: "brand_c1_debt", availableCents: 0 });
      await fp.client.escrowDeposit.create({
        data: {
          escrowAccountId: account.id,
          brandId: "brand_c1_debt",
          method: "ACH_DEBIT",
          grossCents: 500_000,
          feeCents: 0,
          netCreditedCents: 500_000,
          status: "SUCCEEDED",
          stripePaymentIntentId: "pi_c1_debt",
          idempotencyKey: "dep:c1_debt",
        },
      });
      await handleEscrowDepositChargeRefunded({ id: "ch_c1_debt", payment_intent: "pi_c1_debt" } as never);
      expect(mockRecordBrandDebt).toHaveBeenCalledWith(
        expect.objectContaining({ escrowAccountId: account.id, totalOwedCents: 500_000 }),
      );
    },
  );

  it("characterization: a clawback the account CAN fully absorb posts a normal REFUND_TO_BRAND, no freeze", async () => {
    const account = fp.seedAccount({ brandId: "brand_c1b", availableCents: 500_000 });
    const deposit = await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_c1b",
        method: "CARD",
        grossCents: 500_000,
        feeCents: 0,
        netCreditedCents: 500_000,
        status: "SUCCEEDED",
        stripePaymentIntentId: "pi_c1b",
        idempotencyKey: "dep:c1b",
      },
    });

    await handleEscrowDepositChargeRefunded({ id: "ch_c1b", payment_intent: "pi_c1b" } as never);

    const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(finalAccount!.status).toBe("ACTIVE");
    expect(finalAccount!.availableCents).toBe(0);
    const finalDeposit = await fp.client.escrowDeposit.findUnique({ where: { id: deposit.id } });
    expect(finalDeposit!.status).toBe("REVERSED");
  });
});

// ─── P0 #17 (M11, H11 partial): ACH processing/succeeded idempotency + ordering ──
describe("P0 #17 (M11): duplicate + out-of-order PaymentIntent webhook delivery never double-credits pendingCents", () => {
  it("duplicate payment_intent.processing delivery credits pendingCents exactly once", async () => {
    const account = fp.seedAccount({ brandId: "brand_m11", availableCents: 0, pendingCents: 0 });
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_m11",
        method: "ACH_DEBIT",
        grossCents: 100_000,
        feeCents: 800,
        netCreditedCents: 99_200,
        status: "CREATED",
        stripePaymentIntentId: "pi_m11",
        idempotencyKey: "dep:m11",
      },
    });

    const pi = { id: "pi_m11" } as never;
    const first = await handleEscrowDepositPaymentIntentProcessing(pi);
    const second = await handleEscrowDepositPaymentIntentProcessing(pi); // Stripe redelivery
    expect(first.matched).toBe(true);
    expect(second.matched).toBe(true);

    const afterAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(afterAccount!.pendingCents).toBe(100_000); // credited exactly once, not 200,000
  });

  it(
    "succeeded (-> SETTLED_HELD, C1's hold) THEN a LATE redelivered `processing` after settlement is a pure no-op — " +
      "pendingCents unaffected, status stays SETTLED_HELD (never regresses)",
    async () => {
      const account = fp.seedAccount({ brandId: "brand_m11b", availableCents: 0, pendingCents: 0 });
      await fp.client.escrowDeposit.create({
        data: {
          escrowAccountId: account.id,
          brandId: "brand_m11b",
          method: "ACH_DEBIT",
          grossCents: 100_000,
          feeCents: 800,
          netCreditedCents: 99_200,
          status: "CREATED",
          stripePaymentIntentId: "pi_m11b",
          idempotencyKey: "dep:m11b",
        },
      });
      const pi = { id: "pi_m11b" } as never;

      await handleEscrowDepositPaymentIntentProcessing(pi);
      await handleEscrowDepositPaymentIntentSucceeded(pi);
      const afterSucceeded = await fp.client.escrowDeposit.findUnique({ where: { stripePaymentIntentId: "pi_m11b" } });
      expect(afterSucceeded!.status).toBe("SETTLED_HELD"); // C1 hold, not instantly available

      // Late/out-of-order redelivery of the EARLIER `processing` event.
      const lateResult = await handleEscrowDepositPaymentIntentProcessing(pi);
      expect(lateResult.matched).toBe(true); // still a matched escrow PI...

      const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
      const finalDeposit = await fp.client.escrowDeposit.findUnique({ where: { stripePaymentIntentId: "pi_m11b" } });
      expect(finalAccount!.pendingCents).toBe(100_000); // credited exactly once total
      expect(finalDeposit!.status).toBe("SETTLED_HELD"); // never regressed to PENDING_SETTLEMENT
    },
  );

  it("duplicate payment_intent.succeeded delivery is a terminal-for-this-event no-op (SETTLED_HELD is idempotent)", async () => {
    const account = fp.seedAccount({ brandId: "brand_m11c", availableCents: 0, pendingCents: 0 });
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_m11c",
        method: "ACH_DEBIT",
        grossCents: 50_000,
        feeCents: 400,
        netCreditedCents: 49_600,
        status: "CREATED",
        stripePaymentIntentId: "pi_m11c",
        idempotencyKey: "dep:m11c",
      },
    });
    const pi = { id: "pi_m11c" } as never;
    await handleEscrowDepositPaymentIntentProcessing(pi);
    await handleEscrowDepositPaymentIntentSucceeded(pi);
    await handleEscrowDepositPaymentIntentSucceeded(pi); // redelivery

    const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(finalAccount!.pendingCents).toBe(50_000);
  });
});

// ─── P0 #18a (M10, handler level) ──────────────────────────────────────────
describe("P0 #18a (M10): a card dispute on a SUCCEEDED escrow deposit reaches the escrow REVERSE+FREEZE path", () => {
  it("handleEscrowDepositChargeDisputeCreated matches, REVERSES the deposit, and (insufficient funds) FREEZEs the account", async () => {
    const account = fp.seedAccount({ brandId: "brand_m10", availableCents: 0 });
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_m10",
        method: "CARD",
        grossCents: 200_000,
        feeCents: 0,
        netCreditedCents: 200_000,
        status: "SUCCEEDED",
        stripePaymentIntentId: "pi_m10",
        idempotencyKey: "dep:m10",
      },
    });

    const result = await handleEscrowDepositChargeDisputeCreated({
      id: "dp_1",
      charge: { id: "ch_m10", payment_intent: "pi_m10" },
    } as never);
    expect(result.matched).toBe(true);

    const finalDeposit = await fp.client.escrowDeposit.findUnique({ where: { stripePaymentIntentId: "pi_m10" } });
    const finalAccount = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(finalDeposit!.status).toBe("REVERSED");
    expect(finalAccount!.status).toBe("FROZEN");
  });

  it("a dispute on a charge with NO matching EscrowDeposit is a clean non-match (matched:false) — falls through for the generic path to handle", async () => {
    const result = await handleEscrowDepositChargeDisputeCreated({
      id: "dp_2",
      charge: { id: "ch_unrelated", payment_intent: "pi_not_escrow" },
    } as never);
    expect(result.matched).toBe(false);
  });
});
