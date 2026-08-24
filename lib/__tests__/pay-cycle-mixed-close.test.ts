/**
 * closePayCycle — per-creator payout rails: the SPLIT-LANE (MIXED) close.
 *
 * Seam-level tests against a DB-shaped prisma mock (same harness idiom as
 * pay-cycle-wise-routing.test.ts). The Connect prep and Wise enqueue are mocked,
 * so these assert the PARTITION + FREEZE + BIND + DISPATCH decisions:
 *
 *  - a mixed cycle produces the correct per-lane sets: the Connect plan is scoped
 *    to Connect-lane entries ONLY, the Wise split to Wise-lane entries ONLY;
 *  - per-lane provider stamps: CONNECT sentinel on Connect-lane creators only,
 *    WISE + wiseEligibleAtClose on the frozen Wise-eligible subset only, manual
 *    rows untouched (provider null);
 *  - per-payment railAtClose freeze: CONNECT / WISE_BATCH / LEGACY_MANUAL;
 *  - durable payoutRoute = MIXED + connectPlanJson scoped to the Connect lane;
 *  - TWO outbox rows (one per lane), both dispatched post-commit;
 *  - lane failure isolation: the Wise enqueue failing never blocks the Connect
 *    prep (and vice versa), and only the failed lane alerts;
 *  - the MIXED preview→close bind: PREVIEW_REQUIRED / ROUTE_DRIFT / DEBIT_DRIFT
 *    per lane, with ZERO side effects on refusal;
 *  - an unready lane's override falls to manual (cycle stays single-rail);
 *  - an auto-payout-off creator joins the manual bucket BEFORE rail gating.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mockGetStripeConnectEnabled = vi.hoisted(() => vi.fn(async () => true));
const mockGetWisePayoutsEnabled = vi.hoisted(() => vi.fn(async () => true));
const mockGetAllowlist = vi.hoisted(() => vi.fn(async () => [] as string[]));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getWisePayoutsEnabled: mockGetWisePayoutsEnabled,
  getPayoutLaunchAllowlist: mockGetAllowlist,
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

const mockUsableFunding = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/stripe/connect-funding", () => ({
  brandHasUsableConnectFundingSource: mockUsableFunding,
}));

const mockPrepareConnect = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
const mockComputeFundingPlan = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({
    entries: [
      { creatorId: "creator-c", grossAmountCents: 10_000, ineligibleReason: null },
    ],
    fundableCount: 1,
    totalFundingAmountCents: 10_000,
  })),
);
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  prepareStripeConnectPayoutsForCycle: (...a: unknown[]) =>
    mockPrepareConnect(...a),
  computeFundingPlan: (...a: unknown[]) => mockComputeFundingPlan(...a),
  CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT",
}));

const mockPreviewWiseSplit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-eligibility", () => ({
  previewWiseEligibilitySplit: (...a: unknown[]) => mockPreviewWiseSplit(...a),
  wiseEligibleSetDigest: (
    pairs: Array<{ creatorId: string; amountCents: number }>,
  ) =>
    `sha256:plan:${pairs
      .map((p) => `${p.creatorId}:${p.amountCents}`)
      .sort()
      .join(",")}`,
}));

const mockEnqueueWiseBatch = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
vi.mock("@/lib/payout/wise-batch-queue", () => ({
  enqueueWiseBatchPayout: (...a: unknown[]) => mockEnqueueWiseBatch(...a),
  WISE_PAYMENT_PROVIDER: "WISE",
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
    resolveAlert: vi.fn(async () => 0),
  }),
);

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $executeRaw: vi.fn(async () => 0),
  user: { findUnique: vi.fn() },
  paymentIntegration: { findFirst: vi.fn() },
  payCycle: { findUnique: vi.fn(), update: vi.fn() },
  // Pay stack 3: closePayCycle reads the campaign's cyclePayoutMode/
  // maturityWindowDays override under the boundary lock. null/null here
  // inherits the site default (CYCLE_ONLY, mocked above) — every existing
  // test in this file stays byte-identical (no settlement row created).
  campaign: {
    findUnique: vi.fn(async () => ({ cyclePayoutMode: null, maturityWindowDays: null })),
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
  payCycleFunding: { findUnique: vi.fn() },
  // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by the era-mutual-
  // exclusion check; inert here (no test sets escrowEnabled on `user`).
  escrowReservation: { findUnique: vi.fn(async () => null) },
  brandMembership: { findMany: vi.fn() },
  payoutDispatch: {
    create: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { closePayCycle, PayCycleCloseError } from "@/lib/pay-cycle-service";

const dec = (v: string) => new Prisma.Decimal(v);

const WISE_DIGEST = "sha256:wise-set";

/** Three-creator cycle: c → Connect (default), w → Wise (override), m → manual. */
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
      { creatorId: "creator-c", totalPay: dec("100.00") },
      { creatorId: "creator-w", totalPay: dec("50.00") },
      { creatorId: "creator-m", totalPay: dec("25.00") },
    ],
  };
}

/** All payment.updateMany calls whose data sets `provider`. */
function providerStamps() {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => c[0] as { where: Record<string, unknown>; data: Record<string, unknown> })
    .filter((c) => c.data.provider !== undefined);
}

/** All payment.updateMany calls whose data sets `railAtClose`. */
function railStamps() {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => c[0] as { where: Record<string, unknown>; data: Record<string, unknown> })
    .filter((c) => c.data.railAtClose !== undefined);
}

// Stateful dispatch stub: rows created in-tx, drained by the REAL dispatcher.
let dispatchRows: Array<Record<string, unknown>> = [];

beforeEach(() => {
  vi.clearAllMocks();
  mockGetStripeConnectEnabled.mockResolvedValue(true);
  mockGetWisePayoutsEnabled.mockResolvedValue(true);
  mockGetAllowlist.mockResolvedValue([]);
  mockUsableFunding.mockResolvedValue(true);
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
  mockPrisma.payCycle.findUnique.mockResolvedValue(cycle());
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
    _sum: { totalPay: dec("175.00") },
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue(cycle().entries);
  mockPrisma.payCycle.update.mockResolvedValue({
    id: "cycle-1",
    totalAmount: dec("175.00"),
    entries: [],
  });
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  mockPrisma.payment.findFirst.mockResolvedValue(null);
  mockPrisma.payment.findMany.mockResolvedValue([]);
  mockPrisma.payment.create.mockResolvedValue({});
  mockPrisma.payment.update.mockResolvedValue({});
  mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
  // Vestigial legacy column (owner ruling, 2026-07-23) — kept populated to
  // prove resolveRailFacts never reads it; routing comes ONLY from the
  // per-creator membership rows below.
  mockPrisma.user.findUnique.mockResolvedValue({
    brandPayoutMethod: "STRIPE_CONNECT",
    brandAutoPayoutEnabled: true,
  });
  // Wise lane ready (CONNECTED integration).
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({ id: "int-1" });
  // Per-creator ONLY (owner ruling, 2026-07-23 — no brand-level default):
  // creator-c EXPLICITLY chose STRIPE_CONNECT; creator-w EXPLICITLY chose
  // WISE; creator-m chose STRIPE_CONNECT but has auto payout OFF.
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-c", payoutRailOverride: "STRIPE_CONNECT", autoPayoutOverride: true },
    { creatorId: "creator-w", payoutRailOverride: "WISE", autoPayoutOverride: true },
    { creatorId: "creator-m", payoutRailOverride: "STRIPE_CONNECT", autoPayoutOverride: false },
  ]);
  // Wise split for the wise lane: creator-w eligible at $50.
  mockPreviewWiseSplit.mockResolvedValue({
    wiseEligibleTotalCents: 5_000,
    eligibleCount: 1,
    ineligibleCount: 0,
    eligibleCreatorIds: ["creator-w"],
    digest: WISE_DIGEST,
  });
  mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
  // Dispatch outbox stub (multi-row).
  dispatchRows = [];
  mockPrisma.payoutDispatch.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `dispatch-${dispatchRows.length + 1}`,
        state: "PENDING",
        attempts: 0,
        lastError: null,
        ...data,
      };
      dispatchRows.push(row);
      return row;
    },
  );
  mockPrisma.payoutDispatch.findMany.mockImplementation(async () => dispatchRows);
  mockPrisma.payoutDispatch.updateMany.mockImplementation(
    async ({ where }: { where: { id?: string } }) => ({
      count: dispatchRows.some((r) => r.id === where.id) ? 1 : 0,
    }),
  );
  mockPrisma.payoutDispatch.update.mockImplementation(
    async ({ where, data }: { where: { id?: string }; data: Record<string, unknown> }) => {
      const row = dispatchRows.find((r) => r.id === where.id);
      if (row) Object.assign(row, data);
      return row ?? {};
    },
  );
});

const MIXED_EXPECTATION = {
  expectedRoute: "MIXED" as const,
  expectedTotalDebitCents: 10_000,
  expectedConnectPlanDigest: "sha256:plan:creator-c:10000",
  expectedWiseTotalCents: 5_000,
  expectedWiseSetDigest: WISE_DIGEST,
};

describe("closePayCycle — MIXED split-lane close", () => {
  it("partitions per creator: Connect plan scoped to the Connect lane, Wise split to the Wise lane", async () => {
    await closePayCycle("cycle-1");

    // Connect plan got ONLY creator-c's entry (not creator-w, not creator-m).
    const planEntries = mockComputeFundingPlan.mock.calls[0]?.[3] as Array<{
      creatorId: string;
    }>;
    expect(planEntries.map((e) => e.creatorId)).toEqual(["creator-c"]);

    // Wise split got ONLY creator-w's entry.
    const splitEntries = mockPreviewWiseSplit.mock.calls[0]?.[3] as Array<{
      creatorId: string;
    }>;
    expect(splitEntries.map((e) => e.creatorId)).toEqual(["creator-w"]);
  });

  it("stamps providers per lane: CONNECT sentinel on the Connect lane only, WISE+wiseEligibleAtClose on the frozen eligible subset only", async () => {
    await closePayCycle("cycle-1");

    const stamps = providerStamps();
    const connectStamp = stamps.find((s) => s.data.provider === "STRIPE_CONNECT");
    const wiseStamp = stamps.find((s) => s.data.provider === "WISE");

    // Connect sentinel: scoped to the Connect-lane creators — never all rows.
    expect(connectStamp?.where.creatorId).toEqual({ in: ["creator-c"] });
    expect(connectStamp?.where.provider).toBeNull();
    // Wise stamp: the frozen eligible subset with the immutable close-time flag.
    expect(wiseStamp?.where.creatorId).toEqual({ in: ["creator-w"] });
    expect(wiseStamp?.data.wiseEligibleAtClose).toBe(true);
    // The manual creator is in NEITHER provider stamp.
    for (const s of stamps) {
      expect(
        (s.where.creatorId as { in: string[] }).in.includes("creator-m"),
      ).toBe(false);
    }
  });

  it("freezes railAtClose per payment: CONNECT / WISE_BATCH lanes, LEGACY_MANUAL for the auto-payout-off creator", async () => {
    await closePayCycle("cycle-1");

    const stamps = railStamps();
    const connect = stamps.find((s) => s.data.railAtClose === "CONNECT");
    const wise = stamps.find((s) => s.data.railAtClose === "WISE_BATCH");
    const manual = stamps.find((s) => s.data.railAtClose === "LEGACY_MANUAL");

    expect(connect?.where.creatorId).toEqual({ in: ["creator-c"] });
    expect(wise?.where.creatorId).toEqual({ in: ["creator-w"] });
    // The manual catch-all targets everything still unstamped.
    expect(manual?.where.railAtClose).toBeNull();
  });

  it("persists payoutRoute=MIXED + the Connect-lane-scoped plan on the cycle", async () => {
    await closePayCycle("cycle-1");

    const update = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } })?.data?.status === "CLOSED",
    )?.[0] as { data: Record<string, unknown> };
    expect(update.data.payoutRoute).toBe("MIXED");
    expect(update.data.connectPlanJson).toEqual([
      { creatorId: "creator-c", amountCents: 10_000 },
    ]);
    expect(update.data.connectPlanDigest).toBe("sha256:plan:creator-c:10000");
  });

  it("writes TWO outbox rows (one per lane) and dispatches BOTH lanes post-commit", async () => {
    const result = await closePayCycle("cycle-1");

    const created = mockPrisma.payoutDispatch.create.mock.calls.map(
      (c) => (c[0] as { data: { route: string } }).data.route,
    );
    expect(created.sort()).toEqual(["CONNECT", "WISE_BATCH"]);
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(result.dispatchPending).toBe(false);
  });

  it("LANE ISOLATION: the Wise enqueue failing never blocks the Connect prep — dispatchPending:true, only the WISE lane alerts", async () => {
    mockEnqueueWiseBatch.mockRejectedValueOnce(new Error("redis down"));

    const result = await closePayCycle("cycle-1");

    // The Connect lane still dispatched.
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(result.dispatchPending).toBe(true);
    // Exactly ONE alert, for the WISE lane.
    const codes = mockRecordAlert.mock.calls.map(
      (c) => (c[0] as { code: string }).code,
    );
    expect(codes).toHaveLength(1);
    expect(codes[0]).toBe("WISE_BATCH_ENQUEUE_FAILED");
  });

  it("LANE ISOLATION: the Connect prep failing never blocks the Wise enqueue — only the CONNECT lane alerts", async () => {
    mockPrepareConnect.mockRejectedValueOnce(new Error("stripe down"));

    const result = await closePayCycle("cycle-1");

    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(result.dispatchPending).toBe(true);
    const codes = mockRecordAlert.mock.calls.map(
      (c) => (c[0] as { code: string }).code,
    );
    expect(codes).toHaveLength(1);
    expect(codes[0]).toBe("STRIPE_CONNECT_PREP_FAILED");
  });
});

describe("closePayCycle — MIXED preview→close bind", () => {
  it("closes cleanly when the echo matches BOTH lanes exactly", async () => {
    await expect(
      closePayCycle("cycle-1", { expectation: MIXED_EXPECTATION }),
    ).resolves.toBeTruthy();
  });

  it("PREVIEW_REQUIRED: a bare echo on a money-moving mixed close never passes", async () => {
    await expect(
      closePayCycle("cycle-1", { expectation: {} }),
    ).rejects.toMatchObject({ code: "PREVIEW_REQUIRED", currentRoute: "MIXED" });
    // Refusal rolls back: no CLOSED write, no dispatch, no enqueue/prep.
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
  });

  it("ROUTE_DRIFT: a single-rail echo (WISE_BATCH) against a mixed reality is refused", async () => {
    await expect(
      closePayCycle("cycle-1", {
        expectation: { ...MIXED_EXPECTATION, expectedRoute: "WISE_BATCH" },
      }),
    ).rejects.toMatchObject({ code: "ROUTE_DRIFT" });
  });

  it("DEBIT_DRIFT: a stale Wise total (creator switched rails since preview) is refused with zero side effects", async () => {
    await expect(
      closePayCycle("cycle-1", {
        expectation: { ...MIXED_EXPECTATION, expectedWiseTotalCents: 4_000 },
      }),
    ).rejects.toMatchObject({ code: "DEBIT_DRIFT" });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
  });

  it("DEBIT_DRIFT: a swapped Connect plan digest is refused even at an equal total", async () => {
    await expect(
      closePayCycle("cycle-1", {
        expectation: {
          ...MIXED_EXPECTATION,
          expectedConnectPlanDigest: "sha256:plan:creator-x:10000",
        },
      }),
    ).rejects.toMatchObject({ code: "DEBIT_DRIFT" });
  });

  it("the thrown error is a PayCycleCloseError carrying the mixed route", async () => {
    const err = await closePayCycle("cycle-1", { expectation: {} }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(PayCycleCloseError);
    expect((err as PayCycleCloseError).currentRoute).toBe("MIXED");
  });
});

describe("closePayCycle — per-creator gating stays single-rail when a lane is unready", () => {
  it("a WISE override with the Wise lane UNREADY falls to manual: cycle routes CONNECT, no WISE stamp, no enqueue", async () => {
    // Soft-disconnect: no CONNECTED integration → wise lane not ready.
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);

    await closePayCycle("cycle-1");

    const update = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } })?.data?.status === "CLOSED",
    )?.[0] as { data: Record<string, unknown> };
    expect(update.data.payoutRoute).toBe("CONNECT");
    // creator-w fell to manual — railAtClose CONNECT covers only creator-c.
    const connectRail = railStamps().find(
      (s) => s.data.railAtClose === "CONNECT",
    );
    expect(connectRail?.where.creatorId).toEqual({ in: ["creator-c"] });
    expect(railStamps().some((s) => s.data.railAtClose === "WISE_BATCH")).toBe(
      false,
    );
    expect(providerStamps().some((s) => s.data.provider === "WISE")).toBe(false);
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    // The pure-CONNECT route keeps the pre-existing pessimistic ALL-rows stamp.
    const connectStamp = providerStamps().find(
      (s) => s.data.provider === "STRIPE_CONNECT",
    );
    expect(connectStamp?.where.creatorId).toBeUndefined();
  });

  it("a STRIPE override with the Connect lane UNREADY falls to manual: cycle routes WISE_BATCH only", async () => {
    mockUsableFunding.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    const update = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } })?.data?.status === "CLOSED",
    )?.[0] as { data: Record<string, unknown> };
    expect(update.data.payoutRoute).toBe("WISE_BATCH");
    expect(
      providerStamps().some((s) => s.data.provider === "STRIPE_CONNECT"),
    ).toBe(false);
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
  });

  it("MUTATION PIN: no per-creator overrides at all closes fully manual — the vestigial brandAutoPayoutEnabled/brandPayoutMethod columns have ZERO effect (owner ruling, 2026-07-23)", async () => {
    // The legacy columns say STRIPE_CONNECT + auto payout OFF — neither is
    // ever read; an empty membership table alone is what forces manual.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      brandAutoPayoutEnabled: false,
    });
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    await closePayCycle("cycle-1");

    expect(providerStamps()).toHaveLength(0);
    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    const update = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } })?.data?.status === "CLOSED",
    )?.[0] as { data: Record<string, unknown> };
    expect(update.data.payoutRoute).toBe("LEGACY_MANUAL");
    // Every row freezes as LEGACY_MANUAL (calculated, never dispatched).
    expect(railStamps().some((s) => s.data.railAtClose === "CONNECT")).toBe(
      false,
    );
  });
});
