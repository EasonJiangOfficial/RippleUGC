import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("@/lib/feature-flags", () => ({
  STRIPE_CONNECT_ENABLED: true,
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  payCycle: { findUnique: vi.fn() },
  payCycleFunding: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  payCycleEntry: { findMany: vi.fn() },
  connectedPayoutAccount: { findMany: vi.fn() },
  payoutTransfer: {
    createMany: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  brandFundingSource: { findUnique: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockStripe = vi.hoisted(() => ({
  paymentIntents: { create: vi.fn(), retrieve: vi.fn() },
  charges: { retrieve: vi.fn() },
  balanceTransactions: { retrieve: vi.fn() },
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => mockStripe,
}));

const mockCreateTransfer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe/connect", () => ({
  createTransfer: (...args: unknown[]) => mockCreateTransfer(...args),
  fundingIdempotencyKey: (payCycleId: string) => `funding:${payCycleId}`,
  transferIdempotencyKey: (payCycleId: string, userId: string) =>
    `payout:${payCycleId}:${userId}`,
  cycleTransferGroup: (payCycleId: string) => `paycycle_${payCycleId}`,
}));

const mockStripeConnectPayoutQueueAdd = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  stripeConnectPayoutQueue: {
    add: (...args: unknown[]) => mockStripeConnectPayoutQueueAdd(...args),
  },
}));

import {
  handleConnectedAccountPayoutEvent,
  prepareStripeConnectPayoutsForCycle,
  runStripeConnectFundJob,
  runStripeConnectFundingReconciliation,
  runStripeConnectTransferJob,
} from "@/lib/stripe/connect-payouts-worker";

const dec = (value: string) => new Prisma.Decimal(value);

describe("Stripe Connect payout worker helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
      fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
  });

  it("close-cycle preparation creates one funding row and records ineligible creators", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-ready", totalPay: dec("100.00") },
        { creatorId: "creator-no-account", totalPay: dec("75.00") },
        { creatorId: "creator-small", totalPay: dec("10.00") },
      ],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 3 });

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({
        created: true,
        pendingTransferCount: 1,
        ineligibleTransferCount: 2,
        totalFundingAmountCents: 10_000,
      }),
    );
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_000,
          idempotencyKey: "funding:cycle-1",
          status: "PENDING",
        }),
      }),
    );
    const transferRows = mockPrisma.payoutTransfer.createMany.mock.calls[0][0].data;
    expect(transferRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "creator-ready",
          // $100 gross less the 0.8% ACH fee allocated to the creator.
          amountCents: 9_920,
          transferStatus: "PENDING",
          idempotencyKey: "payout:cycle-1:creator-ready",
        }),
        expect.objectContaining({
          userId: "creator-no-account",
          amountCents: 7_500,
          transferStatus: "INELIGIBLE",
          failureReason:
            "Creator does not have a READY Stripe Connect payout account",
        }),
        expect.objectContaining({
          userId: "creator-small",
          amountCents: 1_000,
          transferStatus: "INELIGIBLE",
          failureReason: "Below $20 minimum payout threshold",
        }),
      ]),
    );
    expect(mockStripeConnectPayoutQueueAdd).toHaveBeenCalledWith(
      "fund-pay-cycle",
      { kind: "fund", payCycleId: "cycle-1" },
      { jobId: "stripe-connect-fund:cycle-1" },
    );
  });

  it("close-cycle preparation is idempotent when the funding row already exists", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-existing",
      totalAmountCents: 10_000,
      transfers: [{ transferStatus: "PENDING" }],
    });

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({
        payCycleFundingId: "funding-existing",
        created: false,
      }),
    );
    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.createMany).not.toHaveBeenCalled();
    expect(mockStripeConnectPayoutQueueAdd).toHaveBeenCalledWith(
      "fund-pay-cycle",
      { kind: "fund", payCycleId: "cycle-1" },
      { jobId: "stripe-connect-fund:cycle-1" },
    );
  });

  it("fund job creates the ACH PaymentIntent with the row idempotency key", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
    });
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: "pm_bank",
      stripeMandateId: "mandate_1",
    });
    mockStripe.paymentIntents.create.mockResolvedValue({
      id: "pi_1",
      status: "processing",
    });

    await runStripeConnectFundJob({ payCycleId: "cycle-1" });

    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "funding-1", status: "PENDING" },
        data: { status: "PAYMENT_PROCESSING" },
      }),
    );
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 10_000,
        currency: "usd",
        customer: "cus_brand",
        payment_method: "pm_bank",
        mandate: "mandate_1",
        transfer_group: "paycycle_cycle-1",
        metadata: expect.objectContaining({ payCycleId: "cycle-1" }),
      }),
      { idempotencyKey: "funding:cycle-1" },
    );
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_PROCESSING",
        }),
      }),
    );
  });

  it("settle-wait reconciliation does not advance until the balance transaction is available", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      {
        id: "funding-1",
        stripePaymentIntentId: "pi_1",
        status: "PAYMENT_SUCCEEDED",
      },
    ]);
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      latest_charge: {
        id: "ch_1",
        balance_transaction: { id: "txn_1", status: "pending" },
      },
    });

    await runStripeConnectFundingReconciliation();

    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("settle-wait reconciliation advances PAYMENT_SUCCEEDED to FUNDS_AVAILABLE when available", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      {
        id: "funding-1",
        stripePaymentIntentId: "pi_1",
        status: "PAYMENT_SUCCEEDED",
      },
    ]);
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      latest_charge: {
        id: "ch_1",
        balance_transaction: {
          id: "txn_1",
          status: "available",
          available_on: 1_781_568_000,
        },
      },
    });

    await runStripeConnectFundingReconciliation();

    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "funding-1", status: "PAYMENT_SUCCEEDED" },
        data: {
          status: "FUNDS_AVAILABLE",
          availableAt: new Date(1_781_568_000 * 1000),
        },
      }),
    );
  });

  it("transfer job only processes rows whose funding is already FUNDS_AVAILABLE", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).not.toHaveBeenCalled();
  });

  it("transfer job claims PENDING before Stripe, then stores stripeTransferId before status advance", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      {
        id: "pt_1",
        payCycleId: "cycle-1",
        userId: "creator-1",
        amountCents: 9_920,
        idempotencyKey: "payout:cycle-1:creator-1",
        funding: { payCycleId: "cycle-1" },
        user: {
          connectedPayoutAccount: {
            stripeAccountId: "acct_1",
            status: "READY",
            payoutsEnabled: true,
            transfersActive: true,
          },
        },
      },
    ]);
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });

    await runStripeConnectTransferJob();

    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_1", transferStatus: "PENDING" },
        data: { transferStatus: "PROCESSING", failureReason: null },
      }),
    );
    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 9_920,
        destinationAccountId: "acct_1",
        idempotencyKey: "payout:cycle-1:creator-1",
      }),
    );
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_1", transferStatus: "PROCESSING" },
        data: {
          stripeTransferId: "tr_1",
          transferStatus: "TRANSFERRED",
          payoutStatus: "IN_TRANSIT",
          failureReason: null,
        },
      }),
    );
  });

  it("payout.paid handler advances transferred rows to PAID", async () => {
    await handleConnectedAccountPayoutEvent(
      { id: "po_1", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: "TRANSFERRED",
          user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
        }),
        data: { payoutStatus: "PAID", failureReason: null },
      }),
    );
  });
});
