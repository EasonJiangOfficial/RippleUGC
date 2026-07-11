import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("@/lib/feature-flags", () => ({
  STRIPE_CONNECT_ENABLED: true,
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  // closePayCycle takes the best-effort boundary lock via tx.$executeRaw first.
  $executeRaw: vi.fn(async () => 0),
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  payCycleEntry: {
    findMany: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  scheduledPost: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  creatorPayoutInfo: { findUnique: vi.fn() },
  payment: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  payCycleFunding: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  connectedPayoutAccount: {
    findMany: vi.fn(),
  },
  payoutTransfer: {
    createMany: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockStripeConnectPayoutQueueAdd = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  stripeConnectPayoutQueue: {
    add: (...args: unknown[]) => mockStripeConnectPayoutQueueAdd(...args),
  },
}));

import { closePayCycle } from "@/lib/pay-cycle-service";

const dec = (value: string) => new Prisma.Decimal(value);

function cycle() {
  return {
    id: "cycle-1",
    campaignId: "camp-1",
    brandId: "brand-1",
    frequency: "MONTHLY",
    status: "OPEN",
    periodStart: new Date("2026-06-01T00:00:00Z"),
    periodEnd: new Date("2026-07-01T00:00:00Z"),
    campaign: {
      paymentPerVideo: dec("25.00"),
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
    },
    entries: [
      { creatorId: "creator-ready", totalPay: dec("100.00") },
      { creatorId: "creator-no-account", totalPay: dec("50.00") },
    ],
  };
}

describe("closePayCycle — Stripe Connect Phase 3 hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycle.findUnique.mockResolvedValue(cycle());
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({ _sum: { totalPay: dec("150.00") } });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue(cycle().entries);
    mockPrisma.payCycle.update.mockResolvedValue({ id: "cycle-1", totalAmount: dec("150.00"), entries: [] });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
    mockPrisma.payment.findFirst.mockResolvedValue(null);
    // Read-based reconcile loads existing payments once; default to none.
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payment.create.mockResolvedValue({});
    mockPrisma.payment.update.mockResolvedValue({});
    // TOCTOU Payment-lock + reconciliation reads added by the Connect close
    // hardening (#382) — default to "no rows locked / none existing".
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });
  });

  it("creates one funding batch and transfer rows while preserving legacy Payments", async () => {
    await closePayCycle("cycle-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_000,
          idempotencyKey: "funding:cycle-1",
        }),
      }),
    );
    expect(mockPrisma.payoutTransfer.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            userId: "creator-ready",
            transferStatus: "PENDING",
          }),
          expect.objectContaining({
            userId: "creator-no-account",
            transferStatus: "INELIGIBLE",
          }),
        ]),
      }),
    );
  });

  it("does not create a second funding batch when re-close finds an existing one", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-existing",
      totalAmountCents: 10_000,
      transfers: [{ transferStatus: "PENDING" }],
    });

    await closePayCycle("cycle-1");

    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.createMany).not.toHaveBeenCalled();
    // #118: re-closing a funding that has advanced past PENDING must HOLD the
    // not-yet-fired transfers (PENDING → INELIGIBLE) rather than let the stale
    // plan pay out — never silently fire on an unverified divergence.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ transferStatus: "PENDING" }),
        data: expect.objectContaining({ transferStatus: "INELIGIBLE" }),
      }),
    );
  });
});
