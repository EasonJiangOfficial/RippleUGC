import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDepositsFakePrisma } from "./deposits-fake-prisma";

const fake = vi.hoisted(() => ({ current: null as unknown }));
const stripeMock = vi.hoisted(() => ({
  current: {
    paymentIntents: {
      create: vi.fn(),
      retrieve: vi.fn(),
    },
    charges: {
      retrieve: vi.fn(),
    },
    customers: {
      retrieve: vi.fn(),
      create: vi.fn(),
    },
  },
}));
const recordAlertMock = vi.hoisted(() => vi.fn());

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

vi.mock("@/lib/stripe", () => ({
  getStripe: () => stripeMock.current,
  stripe: new Proxy(
    {},
    {
      get(_target, prop) {
        return (stripeMock.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
  }),
);

import {
  achHoldBusinessDays,
  addBusinessDays,
  computeAchDepositFeeCents,
  computeCardDepositFeeCents,
  computeDepositFeeCents,
  createEscrowDeposit,
  DepositIdempotencyKeyReusedError,
  deriveEscrowPendingCentsFromDeposits,
  getEscrowDepositForBrand,
  handleEscrowDepositChargeDisputeCreated,
  handleEscrowDepositChargeRefunded,
  handleEscrowDepositPaymentIntentFailed,
  handleEscrowDepositPaymentIntentProcessing,
  handleEscrowDepositPaymentIntentSucceeded,
  InvalidDepositAmountError,
  MIN_ESCROW_DEPOSIT_CENTS,
  NoActiveFundingSourceError,
  previewEscrowDeposit,
  releaseDueEscrowDeposits,
} from "@/lib/escrow/deposits";

let fp: ReturnType<typeof createDepositsFakePrisma>;

beforeEach(() => {
  fp = createDepositsFakePrisma();
  fake.current = fp.client;
  stripeMock.current.paymentIntents.create.mockReset();
  stripeMock.current.paymentIntents.retrieve.mockReset();
  stripeMock.current.charges.retrieve.mockReset();
  stripeMock.current.customers.retrieve.mockReset();
  stripeMock.current.customers.create.mockReset();
  recordAlertMock.mockReset();

  fp.seedUser({
    id: "brand_1",
    email: "brand@example.com",
    name: "Brand One",
    stripeCustomerId: null,
    escrowEnabled: true,
  });
  stripeMock.current.customers.create.mockResolvedValue({ id: "cus_new" });
});

// ─── Fee math ────────────────────────────────────────────────────────────────

describe("fee math", () => {
  it("ACH: 0.8% capped at $5 (reused verbatim from connect-payouts-worker)", () => {
    expect(computeAchDepositFeeCents(10_000)).toBe(80); // 0.8% of $100 = $0.80
    expect(computeAchDepositFeeCents(1_000_000)).toBe(500); // capped at $5
    expect(computeAchDepositFeeCents(0)).toBe(0);
  });

  it("CARD: 2.9% + $0.30 (documented assumption)", () => {
    // 2.9% of $100 (10000c) = 290c, +30c fixed = 320c
    expect(computeCardDepositFeeCents(10_000)).toBe(320);
    expect(computeCardDepositFeeCents(0)).toBe(0);
  });

  it("computeDepositFeeCents dispatches on method", () => {
    expect(computeDepositFeeCents("ACH_DEBIT", 10_000)).toBe(80);
    expect(computeDepositFeeCents("CARD", 10_000)).toBe(320);
  });

  // Coordinator blocker M18: fee formula boundary cases.
  it("boundary: ACH at 1c — fee formula does not blow up or go negative", () => {
    // ceil(1 * 80 / 10000) = ceil(0.008) = 1c — the fee can equal (or exceed)
    // the gross at extreme micro-amounts. Pure math, no throw.
    expect(computeAchDepositFeeCents(1)).toBe(1);
  });

  it("boundary: CARD at amounts where the fixed 30c component dominates (<=30c gross)", () => {
    // Fixed 30c alone already exceeds a 1-29c gross amount.
    expect(computeCardDepositFeeCents(1)).toBe(31); // ceil(1*290/10000)+30 = 1+30
    expect(computeCardDepositFeeCents(29)).toBe(31); // ceil(29*290/10000)+30 = 1+30
    expect(computeCardDepositFeeCents(30)).toBe(31); // ceil(30*290/10000)+30 = 1+30
  });
});

describe("previewEscrowDeposit", () => {
  it("computes gross/fee/net correctly for ACH", () => {
    const preview = previewEscrowDeposit({ method: "ACH_DEBIT", amountCents: 10_000 });
    expect(preview).toMatchObject({
      method: "ACH_DEBIT",
      grossCents: 10_000,
      feeCents: 80,
      netCreditedCents: 9_920,
      belowMinimum: false,
      minimumCents: MIN_ESCROW_DEPOSIT_CENTS,
    });
  });

  it("flags belowMinimum without throwing", () => {
    const preview = previewEscrowDeposit({ method: "CARD", amountCents: 1_000 });
    expect(preview.belowMinimum).toBe(true);
  });

  it("rejects non-positive / non-integer amounts", () => {
    expect(() => previewEscrowDeposit({ method: "CARD", amountCents: 0 })).toThrow(
      InvalidDepositAmountError,
    );
    expect(() => previewEscrowDeposit({ method: "CARD", amountCents: -100 })).toThrow(
      InvalidDepositAmountError,
    );
    expect(() => previewEscrowDeposit({ method: "CARD", amountCents: 100.5 })).toThrow(
      InvalidDepositAmountError,
    );
  });

  // Coordinator blocker M18: never allow a zero/negative net credit, even
  // bypassing the route's MIN_ESCROW_DEPOSIT_CENTS floor.
  it("rejects an amount whose fee would leave a zero/negative net credit", () => {
    expect(() => previewEscrowDeposit({ method: "CARD", amountCents: 1 })).toThrow(
      InvalidDepositAmountError,
    );
    expect(() => previewEscrowDeposit({ method: "CARD", amountCents: 30 })).toThrow(
      InvalidDepositAmountError,
    );
  });
});

// ─── createEscrowDeposit ───────────────────────────────────────────────────────

describe("createEscrowDeposit — CARD", () => {
  it("creates a deposit row + PaymentIntent, returns a clientSecret", async () => {
    stripeMock.current.paymentIntents.create.mockResolvedValue({
      id: "pi_card_1",
      client_secret: "pi_card_1_secret",
      status: "requires_payment_method",
    });

    const result = await createEscrowDeposit({
      brandId: "brand_1",
      method: "CARD",
      amountCents: 10_000,
      idempotencyKey: "idem-1",
    });

    expect(result.clientSecret).toBe("pi_card_1_secret");
    expect(result.deposit.status).toBe("PROCESSING");
    expect(result.deposit.grossCents).toBe(10_000);
    expect(result.deposit.feeCents).toBe(320);
    expect(result.deposit.netCreditedCents).toBe(9_680);
    expect(result.deposit.stripePaymentIntentId).toBe("pi_card_1");

    // Lazily created the EscrowAccount.
    expect(fp.accounts.size).toBe(1);

    // PI created with the deposit's OWN deterministic idempotency key.
    expect(stripeMock.current.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10_000, payment_method_types: ["card"] }),
      { idempotencyKey: `escrow-deposit-pi:${result.deposit.id}` },
    );
  });

  it("rejects a below-minimum amount before touching Stripe", async () => {
    await expect(
      createEscrowDeposit({
        brandId: "brand_1",
        method: "CARD",
        amountCents: MIN_ESCROW_DEPOSIT_CENTS - 1,
        idempotencyKey: "idem-below-min",
      }),
    ).rejects.toThrow(InvalidDepositAmountError);
    expect(stripeMock.current.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("is idempotent: a replayed create with the same key returns the SAME row, no duplicate PI", async () => {
    stripeMock.current.paymentIntents.create.mockResolvedValue({
      id: "pi_card_1",
      client_secret: "pi_card_1_secret",
      status: "requires_payment_method",
    });
    stripeMock.current.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_card_1",
      client_secret: "pi_card_1_secret",
    });

    const first = await createEscrowDeposit({
      brandId: "brand_1",
      method: "CARD",
      amountCents: 10_000,
      idempotencyKey: "idem-replay",
    });
    const second = await createEscrowDeposit({
      brandId: "brand_1",
      method: "CARD",
      amountCents: 10_000,
      idempotencyKey: "idem-replay",
    });

    expect(second.deposit.id).toBe(first.deposit.id);
    expect(stripeMock.current.paymentIntents.create).toHaveBeenCalledTimes(1);
    expect(fp.deposits.size).toBe(1);
  });

  it("rejects a replayed idempotencyKey used by a DIFFERENT brand", async () => {
    stripeMock.current.paymentIntents.create.mockResolvedValue({
      id: "pi_card_1",
      client_secret: "secret",
      status: "requires_payment_method",
    });
    await createEscrowDeposit({
      brandId: "brand_1",
      method: "CARD",
      amountCents: 10_000,
      idempotencyKey: "shared-key",
    });

    fp.seedUser({
      id: "brand_2",
      email: "brand2@example.com",
      name: "Brand Two",
      stripeCustomerId: null,
      escrowEnabled: true,
    });

    await expect(
      createEscrowDeposit({
        brandId: "brand_2",
        method: "CARD",
        amountCents: 10_000,
        idempotencyKey: "shared-key",
      }),
    ).rejects.toThrow(DepositIdempotencyKeyReusedError);
  });
});

describe("createEscrowDeposit — ACH_DEBIT", () => {
  it("requires an ACTIVE BrandFundingSource — fails cleanly without one", async () => {
    await expect(
      createEscrowDeposit({
        brandId: "brand_1",
        method: "ACH_DEBIT",
        amountCents: 10_000,
        idempotencyKey: "idem-no-source",
      }),
    ).rejects.toThrow(NoActiveFundingSourceError);
    expect(stripeMock.current.paymentIntents.create).not.toHaveBeenCalled();

    const deposit = [...fp.deposits.values()][0];
    expect(deposit.status).toBe("FAILED");
  });

  it("debits the saved ACH mandate off-session when a source is connected", async () => {
    fp.seedFundingSource({
      brandId: "brand_1",
      status: "ACTIVE",
      stripeCustomerId: "cus_brand1",
      stripePaymentMethodId: "pm_123",
      stripeMandateId: "mandate_123",
    });
    stripeMock.current.paymentIntents.create.mockResolvedValue({
      id: "pi_ach_1",
      status: "processing",
    });

    const result = await createEscrowDeposit({
      brandId: "brand_1",
      method: "ACH_DEBIT",
      amountCents: 10_000,
      idempotencyKey: "idem-ach-1",
    });

    expect(result.clientSecret).toBeNull();
    expect(result.deposit.status).toBe("PROCESSING");
    expect(stripeMock.current.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 10_000,
        customer: "cus_brand1",
        payment_method: "pm_123",
        mandate: "mandate_123",
        confirm: true,
        off_session: true,
        payment_method_types: ["us_bank_account"],
      }),
      { idempotencyKey: `escrow-deposit-pi:${result.deposit.id}` },
    );
  });

  it("marks FAILED when Stripe immediately rejects the ACH PI", async () => {
    fp.seedFundingSource({
      brandId: "brand_1",
      status: "ACTIVE",
      stripeCustomerId: "cus_brand1",
      stripePaymentMethodId: "pm_123",
      stripeMandateId: "mandate_123",
    });
    stripeMock.current.paymentIntents.create.mockResolvedValue({
      id: "pi_ach_fail",
      status: "requires_payment_method",
    });

    await expect(
      createEscrowDeposit({
        brandId: "brand_1",
        method: "ACH_DEBIT",
        amountCents: 10_000,
        idempotencyKey: "idem-ach-fail",
      }),
    ).rejects.toThrow();

    const deposit = [...fp.deposits.values()][0];
    expect(deposit.status).toBe("FAILED");
  });
});

// ─── getEscrowDepositForBrand ───────────────────────────────────────────────────

describe("getEscrowDepositForBrand", () => {
  it("returns null for a deposit belonging to a different brand (ownership check)", async () => {
    stripeMock.current.paymentIntents.create.mockResolvedValue({
      id: "pi_x",
      client_secret: "secret",
      status: "requires_payment_method",
    });
    const { deposit } = await createEscrowDeposit({
      brandId: "brand_1",
      method: "CARD",
      amountCents: 10_000,
      idempotencyKey: "idem-owner",
    });

    expect(await getEscrowDepositForBrand(deposit.id, "brand_1")).not.toBeNull();
    expect(await getEscrowDepositForBrand(deposit.id, "some_other_brand")).toBeNull();
    expect(await getEscrowDepositForBrand("nonexistent", "brand_1")).toBeNull();
  });
});

// ─── Webhook handlers ────────────────────────────────────────────────────────

async function seedProcessingAchDeposit(overrides?: { grossCents?: number }) {
  const account = await fp.seedAccount({ brandId: "brand_1" });
  const grossCents = overrides?.grossCents ?? 10_000;
  const deposit = await fp.client.escrowDeposit.create({
    data: {
      escrowAccountId: account.id,
      brandId: "brand_1",
      method: "ACH_DEBIT",
      grossCents,
      feeCents: computeAchDepositFeeCents(grossCents),
      netCreditedCents: grossCents - computeAchDepositFeeCents(grossCents),
      status: "PROCESSING",
      stripePaymentIntentId: "pi_ach_wh",
      idempotencyKey: "idem-wh-ach",
    },
  });
  return { account, deposit };
}

async function seedProcessingCardDeposit(overrides?: { grossCents?: number }) {
  const account = await fp.seedAccount({ brandId: "brand_1" });
  const grossCents = overrides?.grossCents ?? 10_000;
  const deposit = await fp.client.escrowDeposit.create({
    data: {
      escrowAccountId: account.id,
      brandId: "brand_1",
      method: "CARD",
      grossCents,
      feeCents: computeCardDepositFeeCents(grossCents),
      netCreditedCents: grossCents - computeCardDepositFeeCents(grossCents),
      status: "PROCESSING",
      stripePaymentIntentId: "pi_card_wh",
      idempotencyKey: "idem-wh-card",
    },
  });
  return { account, deposit };
}

describe("handleEscrowDepositPaymentIntentProcessing (ACH)", () => {
  it("credits pendingCents (never availableCents) and moves to PENDING_SETTLEMENT", async () => {
    const { account, deposit } = await seedProcessingAchDeposit();

    const result = await handleEscrowDepositPaymentIntentProcessing({
      id: deposit.stripePaymentIntentId!,
    } as never);

    expect(result.matched).toBe(true);
    const updatedDeposit = fp.deposits.get(deposit.id)!;
    expect(updatedDeposit.status).toBe("PENDING_SETTLEMENT");
    const updatedAccount = fp.accounts.get(account.id)!;
    expect(updatedAccount.pendingCents).toBe(10_000);
    expect(updatedAccount.availableCents).toBe(0);
  });

  it("is idempotent — a replay does not double-credit pendingCents", async () => {
    const { account, deposit } = await seedProcessingAchDeposit();
    const pi = { id: deposit.stripePaymentIntentId! } as never;

    await handleEscrowDepositPaymentIntentProcessing(pi);
    await handleEscrowDepositPaymentIntentProcessing(pi);

    expect(fp.accounts.get(account.id)!.pendingCents).toBe(10_000);
  });

  it("no-ops for a connected-account event (event.account set)", async () => {
    const { account, deposit } = await seedProcessingAchDeposit();
    const result = await handleEscrowDepositPaymentIntentProcessing(
      { id: deposit.stripePaymentIntentId! } as never,
      "acct_connected",
    );
    expect(result.matched).toBe(false);
    expect(fp.accounts.get(account.id)!.pendingCents).toBe(0);
  });

  it("no-ops for a PaymentIntent that matches no EscrowDeposit", async () => {
    const result = await handleEscrowDepositPaymentIntentProcessing({ id: "pi_unknown" } as never);
    expect(result.matched).toBe(false);
  });
});

describe("handleEscrowDepositPaymentIntentSucceeded", () => {
  it("CARD: posts DEPOSIT (+gross) + DEPOSIT_FEE (-fee), net = availableCents", async () => {
    const { account, deposit } = await seedProcessingCardDeposit({ grossCents: 10_000 });

    const result = await handleEscrowDepositPaymentIntentSucceeded({
      id: deposit.stripePaymentIntentId!,
    } as never);

    expect(result.matched).toBe(true);
    const updatedAccount = fp.accounts.get(account.id)!;
    // gross 10000, fee 320 (card) -> net 9680
    expect(updatedAccount.availableCents).toBe(9_680);
    expect(updatedAccount.pendingCents).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("SUCCEEDED");

    const ledgerRows = [...fp.ledgerEntries.values()];
    expect(ledgerRows).toHaveLength(2);
    expect(ledgerRows.find((r) => r.type === "DEPOSIT")?.amountCents).toBe(10_000);
    expect(ledgerRows.find((r) => r.type === "DEPOSIT_FEE")?.amountCents).toBe(-320);
  });

  it("ACH (C1): from PENDING_SETTLEMENT, moves to SETTLED_HELD — pendingCents stays credited, availableCents untouched", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentProcessing({ id: deposit.stripePaymentIntentId! } as never);
    expect(fp.accounts.get(account.id)!.pendingCents).toBe(10_000);

    const before = Date.now();
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);

    const updatedAccount = fp.accounts.get(account.id)!;
    expect(updatedAccount.pendingCents).toBe(10_000); // still held — C1
    expect(updatedAccount.availableCents).toBe(0); // NOT credited yet
    const updatedDeposit = fp.deposits.get(deposit.id)!;
    expect(updatedDeposit.status).toBe("SETTLED_HELD");
    expect(updatedDeposit.holdUntil).not.toBeNull();
    expect(updatedDeposit.holdUntil!.getTime()).toBeGreaterThan(before);
    expect(fp.ledgerEntries.size).toBe(0); // no ledger post yet
  });

  it("ACH (C1): succeeding straight from PROCESSING (no prior processing webhook) credits pendingCents into the hold, not availableCents", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    // Deliberately skip handleEscrowDepositPaymentIntentProcessing.
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);

    const updatedAccount = fp.accounts.get(account.id)!;
    expect(updatedAccount.pendingCents).toBe(10_000);
    expect(updatedAccount.availableCents).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("SETTLED_HELD");
  });

  it("ACH (C1): is idempotent — a replay while SETTLED_HELD does not double-credit pendingCents", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    const pi = { id: deposit.stripePaymentIntentId! } as never;
    await handleEscrowDepositPaymentIntentSucceeded(pi);
    await handleEscrowDepositPaymentIntentSucceeded(pi);

    expect(fp.accounts.get(account.id)!.pendingCents).toBe(10_000);
  });

  it("is idempotent — a replay after SUCCEEDED does not double-post the ledger", async () => {
    const { account, deposit } = await seedProcessingCardDeposit({ grossCents: 10_000 });
    const pi = { id: deposit.stripePaymentIntentId! } as never;

    await handleEscrowDepositPaymentIntentSucceeded(pi);
    await handleEscrowDepositPaymentIntentSucceeded(pi);

    expect(fp.accounts.get(account.id)!.availableCents).toBe(9_680);
    expect(fp.ledgerEntries.size).toBe(2);
  });

  it("no-ops for a PaymentIntent matching no EscrowDeposit", async () => {
    const result = await handleEscrowDepositPaymentIntentSucceeded({ id: "pi_unknown" } as never);
    expect(result.matched).toBe(false);
  });
});

describe("handleEscrowDepositPaymentIntentFailed", () => {
  it("PRE-settlement (PROCESSING): marks FAILED, no ledger entry, no pending change", async () => {
    const { account, deposit } = await seedProcessingCardDeposit();
    const result = await handleEscrowDepositPaymentIntentFailed({
      id: deposit.stripePaymentIntentId!,
      last_payment_error: { message: "Your card was declined." },
    } as never);

    expect(result.matched).toBe(true);
    expect(fp.deposits.get(deposit.id)!.status).toBe("FAILED");
    expect(fp.deposits.get(deposit.id)!.failureReason).toContain("declined");
    expect(fp.accounts.get(account.id)!.availableCents).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", code: "ESCROW_DEPOSIT_FAILED" }),
    );
  });

  it("PENDING_SETTLEMENT (R01 before succeeded): FAILED + removes pendingCents", async () => {
    const { account, deposit } = await seedProcessingAchDeposit();
    await handleEscrowDepositPaymentIntentProcessing({ id: deposit.stripePaymentIntentId! } as never);
    expect(fp.accounts.get(account.id)!.pendingCents).toBe(10_000);

    await handleEscrowDepositPaymentIntentFailed({ id: deposit.stripePaymentIntentId! } as never);

    expect(fp.accounts.get(account.id)!.pendingCents).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("FAILED");
  });

  it("never overwrites an already-SUCCEEDED deposit (out-of-order delivery)", async () => {
    const { deposit } = await seedProcessingCardDeposit();
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    await handleEscrowDepositPaymentIntentFailed({ id: deposit.stripePaymentIntentId! } as never);

    expect(fp.deposits.get(deposit.id)!.status).toBe("SUCCEEDED");
  });
});

describe("post-settlement reversal (charge.refunded / charge.dispute.created)", () => {
  it("charge.refunded on a SUCCEEDED deposit (fully covered): debits via recordBrandDebt, marks REVERSED, creates NO debt row", async () => {
    const { account, deposit } = await seedProcessingCardDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    expect(fp.accounts.get(account.id)!.availableCents).toBe(9_680);

    const result = await handleEscrowDepositChargeRefunded({
      id: "ch_1",
      payment_intent: deposit.stripePaymentIntentId,
    } as never);

    expect(result.matched).toBe(true);
    expect(fp.accounts.get(account.id)!.availableCents).toBe(0);
    expect(fp.accounts.get(account.id)!.status).toBe("ACTIVE"); // fully covered — no freeze
    expect(fp.deposits.get(deposit.id)!.status).toBe("REVERSED");
    // U1 round-2: reversal is now an audited ADJUSTMENT posted via
    // recordBrandDebt (lib/escrow/debt.ts), not a bespoke REFUND_TO_BRAND —
    // "card dispute risk is a brand-debt concern".
    const adjustmentEntry = [...fp.ledgerEntries.values()].find((e) => e.type === "ADJUSTMENT");
    expect(adjustmentEntry?.amountCents).toBe(-9_680);
    expect([...fp.brandDebts.values()]).toHaveLength(0); // fully covered — no debt
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "ESCROW_DEPOSIT_FAILED" }),
    );
  });

  it("charge.refunded on a PRE-settlement deposit is a no-op (payment_failed's job)", async () => {
    const { account, deposit } = await seedProcessingCardDeposit();
    const result = await handleEscrowDepositChargeRefunded({
      id: "ch_2",
      payment_intent: deposit.stripePaymentIntentId,
    } as never);
    expect(result.matched).toBe(true);
    expect(fp.deposits.get(deposit.id)!.status).toBe("PROCESSING");
    expect(fp.accounts.get(account.id)!.availableCents).toBe(0);
  });

  it("records an EscrowBrandDebt + FREEZES the account when the reversal isn't fully covered (money already left)", async () => {
    const { account, deposit } = await seedProcessingCardDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    // Simulate the credited money having already been spent downstream
    // (U3/U4 territory) by manually draining availableCents to 0.
    fp.accounts.get(account.id)!.availableCents = 0;

    await handleEscrowDepositChargeRefunded({
      id: "ch_3",
      payment_intent: deposit.stripePaymentIntentId,
    } as never);

    expect(fp.accounts.get(account.id)!.status).toBe("FROZEN");
    expect(fp.deposits.get(deposit.id)!.status).toBe("REVERSED");
    // U1 round-2 (H4): the uncovered remainder is a real, auditable
    // EscrowBrandDebt row (lib/escrow/debt.ts), not just an alert.
    const debtRows = [...fp.brandDebts.values()];
    expect(debtRows).toHaveLength(1);
    expect(debtRows[0]).toMatchObject({ escrowAccountId: account.id, amountCents: 9_680, status: "OPEN" });
    expect(fp.accounts.get(account.id)!.outstandingDebtCents).toBe(9_680);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_NEGATIVE_GUARD" }),
    );
  });

  // U1 round-3 (B2) regression, adapted for this unit: a reversal webhook
  // delivered TWICE for the SAME clawback must create only ONE EscrowBrandDebt
  // row (not double outstandingDebtCents). The outer dispatch's SUCCEEDED-only
  // gate already prevents a second attempt in the normal case (the first call
  // flips the deposit to REVERSED), so this test forces the race U1's
  // sourceIdempotencyKey guard exists for: manually reverting the deposit back
  // to SUCCEEDED between the two calls, simulating two concurrent redeliveries
  // that both read SUCCEEDED before either commits. recordBrandDebt's own
  // idempotency (keyed on `escrow-deposit:{depositId}:BRAND_DEBT:{chargeId}` —
  // stable across a replay of the SAME charge) must hold even then.
  it("replayed reversal webhook (same charge, delivered twice) creates exactly ONE EscrowBrandDebt", async () => {
    const { account, deposit } = await seedProcessingCardDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    fp.accounts.get(account.id)!.availableCents = 0; // force the uncovered-shortfall path

    const chargeEvent = { id: "ch_replayed", payment_intent: deposit.stripePaymentIntentId } as never;

    const first = await handleEscrowDepositChargeRefunded(chargeEvent);
    expect(first.matched).toBe(true);
    expect(fp.deposits.get(deposit.id)!.status).toBe("REVERSED");
    expect([...fp.brandDebts.values()]).toHaveLength(1);
    expect(fp.accounts.get(account.id)!.outstandingDebtCents).toBe(9_680);

    // Simulate the race: revert the deposit to SUCCEEDED so the SAME redelivered
    // event reaches reverseSettledEscrowDeposit a second time.
    fp.deposits.get(deposit.id)!.status = "SUCCEEDED";

    const second = await handleEscrowDepositChargeRefunded(chargeEvent);
    expect(second.matched).toBe(true);

    // Exactly one debt row — recordBrandDebt's sourceIdempotencyKey guard
    // short-circuited the replay to the SAME prior result.
    const debtRows = [...fp.brandDebts.values()];
    expect(debtRows).toHaveLength(1);
    expect(debtRows[0].amountCents).toBe(9_680);
    expect(fp.accounts.get(account.id)!.outstandingDebtCents).toBe(9_680); // NOT doubled to 19_360
  });

  it("charge.dispute.created on a SUCCEEDED deposit reverses it the same way", async () => {
    const { account, deposit } = await seedProcessingCardDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);

    stripeMock.current.charges.retrieve.mockResolvedValue({
      id: "ch_disputed",
      payment_intent: deposit.stripePaymentIntentId,
    });

    const result = await handleEscrowDepositChargeDisputeCreated({
      id: "dp_1",
      charge: "ch_disputed",
    } as never);

    expect(result.matched).toBe(true);
    expect(fp.accounts.get(account.id)!.availableCents).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("REVERSED");
  });

  it("no-ops for a charge/dispute matching no EscrowDeposit", async () => {
    const refundResult = await handleEscrowDepositChargeRefunded({
      id: "ch_x",
      payment_intent: "pi_unknown",
    } as never);
    expect(refundResult.matched).toBe(false);

    stripeMock.current.charges.retrieve.mockResolvedValue({
      id: "ch_y",
      payment_intent: "pi_unknown",
    });
    const disputeResult = await handleEscrowDepositChargeDisputeCreated({
      id: "dp_2",
      charge: "ch_y",
    } as never);
    expect(disputeResult.matched).toBe(false);
  });

  // Coordinator blockers C1 + M10: a return caught DURING the ACH hold window
  // (SETTLED_HELD) needs NO ledger reversal — nothing was ever credited to
  // availableCents — and must never fall through to the generic alert path.
  it("charge.refunded DURING the ACH hold window (SETTLED_HELD): releases pendingCents, NO ledger entry", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    expect(fp.deposits.get(deposit.id)!.status).toBe("SETTLED_HELD");
    expect(fp.accounts.get(account.id)!.pendingCents).toBe(10_000);

    const result = await handleEscrowDepositChargeRefunded({
      id: "ch_held",
      payment_intent: deposit.stripePaymentIntentId,
    } as never);

    expect(result.matched).toBe(true);
    const updatedAccount = fp.accounts.get(account.id)!;
    expect(updatedAccount.pendingCents).toBe(0);
    expect(updatedAccount.availableCents).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("REVERSED");
    expect(fp.ledgerEntries.size).toBe(0); // C1's payoff — nothing to reverse
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", code: "ESCROW_DEPOSIT_FAILED" }),
    );
  });

  it("charge.dispute.created DURING the ACH hold window reverses the same lightweight way", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);

    stripeMock.current.charges.retrieve.mockResolvedValue({
      id: "ch_held_disputed",
      payment_intent: deposit.stripePaymentIntentId,
    });
    const result = await handleEscrowDepositChargeDisputeCreated({
      id: "dp_held",
      charge: "ch_held_disputed",
    } as never);

    expect(result.matched).toBe(true);
    expect(fp.accounts.get(account.id)!.pendingCents).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("REVERSED");
    expect(fp.ledgerEntries.size).toBe(0);
  });
});

describe("ACH hold window helpers (coordinator blocker C1)", () => {
  it("achHoldBusinessDays defaults to 5 when ESCROW_ACH_HOLD_DAYS is unset", () => {
    const prev = process.env.ESCROW_ACH_HOLD_DAYS;
    delete process.env.ESCROW_ACH_HOLD_DAYS;
    expect(achHoldBusinessDays()).toBe(5);
    if (prev !== undefined) process.env.ESCROW_ACH_HOLD_DAYS = prev;
  });

  it("achHoldBusinessDays honors a configured env override", () => {
    const prev = process.env.ESCROW_ACH_HOLD_DAYS;
    process.env.ESCROW_ACH_HOLD_DAYS = "10";
    expect(achHoldBusinessDays()).toBe(10);
    if (prev === undefined) delete process.env.ESCROW_ACH_HOLD_DAYS;
    else process.env.ESCROW_ACH_HOLD_DAYS = prev;
  });

  it("addBusinessDays skips weekends", () => {
    // Friday 2026-07-24 (UTC) + 1 business day -> Monday 2026-07-27.
    const friday = new Date("2026-07-24T00:00:00.000Z");
    const result = addBusinessDays(friday, 1);
    expect(result.getUTCDay()).toBe(1); // Monday
    expect(result.toISOString().slice(0, 10)).toBe("2026-07-27");
  });

  it("addBusinessDays(5) from a Monday lands on the following Monday", () => {
    const monday = new Date("2026-07-20T00:00:00.000Z");
    const result = addBusinessDays(monday, 5);
    expect(result.toISOString().slice(0, 10)).toBe("2026-07-27");
  });
});

describe("releaseDueEscrowDeposits (coordinator blocker C1)", () => {
  it("releases a SETTLED_HELD deposit past its holdUntil: pendingCents -> availableCents, posts the ledger", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    expect(fp.deposits.get(deposit.id)!.status).toBe("SETTLED_HELD");

    // Force the hold window to have already elapsed.
    fp.deposits.get(deposit.id)!.holdUntil = new Date(Date.now() - 1000);

    const result = await releaseDueEscrowDeposits();

    expect(result.released).toBe(1);
    expect(result.depositIds).toEqual([deposit.id]);
    const updatedAccount = fp.accounts.get(account.id)!;
    expect(updatedAccount.pendingCents).toBe(0);
    expect(updatedAccount.availableCents).toBe(9_920); // gross 10000 - ACH fee 80
    expect(fp.deposits.get(deposit.id)!.status).toBe("SUCCEEDED");
    const ledgerRows = [...fp.ledgerEntries.values()];
    expect(ledgerRows.find((r) => r.type === "DEPOSIT")?.amountCents).toBe(10_000);
    expect(ledgerRows.find((r) => r.type === "DEPOSIT_FEE")?.amountCents).toBe(-80);
  });

  it("does NOT release a SETTLED_HELD deposit whose hold has not yet elapsed", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    // holdUntil is in the future by construction (achHoldBusinessDays() > 0).

    const result = await releaseDueEscrowDeposits();

    expect(result.released).toBe(0);
    expect(fp.deposits.get(deposit.id)!.status).toBe("SETTLED_HELD");
    expect(fp.accounts.get(account.id)!.availableCents).toBe(0);
  });

  it("is idempotent — releasing twice does not double-credit or double-post", async () => {
    const { account, deposit } = await seedProcessingAchDeposit({ grossCents: 10_000 });
    await handleEscrowDepositPaymentIntentSucceeded({ id: deposit.stripePaymentIntentId! } as never);
    fp.deposits.get(deposit.id)!.holdUntil = new Date(Date.now() - 1000);

    await releaseDueEscrowDeposits();
    const second = await releaseDueEscrowDeposits();

    expect(second.released).toBe(0); // already SUCCEEDED, no longer SETTLED_HELD
    expect(fp.accounts.get(account.id)!.availableCents).toBe(9_920);
    expect(fp.ledgerEntries.size).toBe(2);
  });
});

describe("deriveEscrowPendingCentsFromDeposits (coordinator blocker M11, for U7)", () => {
  it("sums PENDING_SETTLEMENT + SETTLED_HELD grossCents, excludes everything else", async () => {
    const account = await fp.seedAccount({ brandId: "brand_1" });

    // PENDING_SETTLEMENT: counts.
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_1",
        method: "ACH_DEBIT",
        grossCents: 5_000,
        status: "PENDING_SETTLEMENT",
        idempotencyKey: "d1",
      },
    });
    // SETTLED_HELD: counts.
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_1",
        method: "ACH_DEBIT",
        grossCents: 7_000,
        status: "SETTLED_HELD",
        idempotencyKey: "d2",
      },
    });
    // SUCCEEDED: already moved to availableCents — must NOT be double-counted.
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_1",
        method: "CARD",
        grossCents: 20_000,
        status: "SUCCEEDED",
        idempotencyKey: "d3",
      },
    });
    // CREATED / FAILED: not yet in pending, or never was.
    await fp.client.escrowDeposit.create({
      data: {
        escrowAccountId: account.id,
        brandId: "brand_1",
        method: "CARD",
        grossCents: 9_000,
        status: "FAILED",
        idempotencyKey: "d4",
      },
    });

    expect(await deriveEscrowPendingCentsFromDeposits(account.id)).toBe(12_000);
  });

  it("returns 0 for an account with no in-flight deposits", async () => {
    const account = await fp.seedAccount({ brandId: "brand_1" });
    expect(await deriveEscrowPendingCentsFromDeposits(account.id)).toBe(0);
  });
});
