/**
 * closePayCycle — 3-way payout routing (STRIPE_CONNECT / WISE_BATCH / LEGACY).
 *
 * Seam-level tests against a DB-shaped prisma mock. The Connect prep and the Wise
 * batch enqueue are mocked so each test asserts ONLY the routing DECISION: which
 * sentinel (if any) is stamped in the close tx, and which post-commit lane fires.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mockGetStripeConnectEnabled = vi.hoisted(() => vi.fn(async () => true));
const mockGetWisePayoutsEnabled = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getWisePayoutsEnabled: mockGetWisePayoutsEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

const mockUsableFunding = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/stripe/connect-funding", () => ({
  brandHasUsableConnectFundingSource: mockUsableFunding,
}));

const mockPrepareConnect = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  prepareStripeConnectPayoutsForCycle: mockPrepareConnect,
  CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT",
}));

const mockEnqueueWiseBatch = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/payout/wise-batch-queue", () => ({
  enqueueWiseBatchPayout: mockEnqueueWiseBatch,
  WISE_PAYMENT_PROVIDER: "WISE",
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $executeRaw: vi.fn(async () => 0),
  user: { findUnique: vi.fn() },
  paymentIntegration: { findFirst: vi.fn() },
  payCycle: { findUnique: vi.fn(), update: vi.fn() },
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
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { closePayCycle } from "@/lib/pay-cycle-service";

const dec = (v: string) => new Prisma.Decimal(v);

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
    entries: [{ creatorId: "creator-1", totalPay: dec("100.00") }],
  };
}

/** Every provider-stamp updateMany the close tx issued (the sentinel pre-stamp). */
function stampProviders(): unknown[] {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => (c[0] as { data?: { provider?: unknown } })?.data?.provider)
    .filter((p) => p !== undefined);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetStripeConnectEnabled.mockResolvedValue(true);
  mockGetWisePayoutsEnabled.mockResolvedValue(true);
  mockUsableFunding.mockResolvedValue(true);
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
  mockPrisma.payCycle.findUnique.mockResolvedValue(cycle());
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
    _sum: { totalPay: dec("100.00") },
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue(cycle().entries);
  mockPrisma.payCycle.update.mockResolvedValue({
    id: "cycle-1",
    totalAmount: dec("100.00"),
    entries: [],
  });
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  mockPrisma.payment.findFirst.mockResolvedValue(null);
  mockPrisma.payment.findMany.mockResolvedValue([]);
  mockPrisma.payment.create.mockResolvedValue({});
  mockPrisma.payment.update.mockResolvedValue({});
  mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
  // Default: brand chose WISE with a CONNECTED integration.
  mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({ id: "int-1" });
});

describe("closePayCycle — WISE routing", () => {
  it("WISE + CONNECTED integration → WISE_BATCH: stamps WISE + enqueues, no Connect prep", async () => {
    await closePayCycle("cycle-1");

    // Sentinel stamp is WISE (not STRIPE_CONNECT).
    expect(stampProviders()).toContain("WISE");
    expect(stampProviders()).not.toContain("STRIPE_CONNECT");
    // The stamp targets only still-payable rows of THIS cycle, provider=null.
    const stamp = mockPrisma.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { provider?: unknown } })?.data?.provider === "WISE",
    )?.[0] as { where: { payCycleId: string; status: unknown; provider: unknown } };
    expect(stamp.where.payCycleId).toBe("cycle-1");
    expect(stamp.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    expect(stamp.where.provider).toBeNull();
    // Post-commit: batch enqueued for THIS cycle, Connect prep never touched.
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    // The Wise integration status was re-checked (status=CONNECTED filter).
    expect(mockPrisma.paymentIntegration.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          brandId: "brand-1",
          provider: "WISE",
          status: "CONNECTED",
        }),
      }),
    );
  });

  it("WISE + DISCONNECTED integration → LEGACY: no stamp, no enqueue, no Connect prep", async () => {
    // Soft-disconnect: creds retained but status flipped → the CONNECTED filter finds nothing.
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toHaveLength(0);
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
  });

  it("WISE stays WISE_BATCH even when stripeConnectEnabled=false (independent rails)", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("WISE");
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(mockPrepareConnect).not.toHaveBeenCalled();
  });

  it("WISE with wisePayoutsEnabled=false → LEGACY (no stamp, no enqueue)", async () => {
    mockGetWisePayoutsEnabled.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toHaveLength(0);
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    // The kill switch short-circuits BEFORE the integration status probe.
    expect(mockPrisma.paymentIntegration.findFirst).not.toHaveBeenCalled();
  });

  it("WISE routing NEVER consults stripeConnectEnabled", async () => {
    await closePayCycle("cycle-1");
    expect(mockGetStripeConnectEnabled).not.toHaveBeenCalled();
  });
});

describe("closePayCycle — STRIPE_CONNECT + default back-compat routing", () => {
  it("STRIPE_CONNECT + toggle ON + usable funding → CONNECT: stamps STRIPE_CONNECT + preps, no Wise enqueue", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
    });

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(stampProviders()).not.toContain("WISE");
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    // WISE kill switch is never read on the Connect path.
    expect(mockGetWisePayoutsEnabled).not.toHaveBeenCalled();
  });

  it("STRIPE_CONNECT without a usable funding source → LEGACY (regression)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
    });
    mockUsableFunding.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toHaveLength(0);
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  it("missing/default brandPayoutMethod column behaves EXACTLY like STRIPE_CONNECT", async () => {
    // A pre-existing brand row read that returns no method (back-compat default).
    mockPrisma.user.findUnique.mockResolvedValue({});

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  it("null brand row (deleted mid-close) defaults to STRIPE_CONNECT path", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });
});

describe("closePayCycle — WISE post-commit enqueue strand guard", () => {
  it("enqueue failure alerts (WISE_BATCH_ENQUEUE_FAILED) and re-raises — cycle stays CLOSED", async () => {
    mockEnqueueWiseBatch.mockRejectedValueOnce(new Error("redis unavailable"));

    await expect(closePayCycle("cycle-1")).rejects.toThrow("redis unavailable");

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "WISE_BATCH_ENQUEUE_FAILED",
        entityType: "payCycle",
        entityId: "cycle-1",
      }),
    );
    // The close tx committed BEFORE the enqueue — the cycle was marked CLOSED.
    expect(mockPrisma.payCycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CLOSED" }),
      }),
    );
  });
});
