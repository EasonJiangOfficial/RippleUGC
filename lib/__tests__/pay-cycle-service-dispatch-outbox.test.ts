/**
 * closePayCycle — Phase D transactional close→dispatch outbox + CONNECT immutable-plan
 * binding (spec 3.2 / §5 row 1 / G6 / G11).
 *
 * Seam-level tests against a DB-shaped prisma mock (with the PayoutDispatch delegate). The
 * post-commit dispatcher (dispatchPayoutIntent) and the Connect funding-plan compute are
 * mocked, so each test asserts ONLY the outbox/freeze behaviour:
 *   - a WISE_BATCH / CONNECT close writes exactly ONE PayoutDispatch row (state PENDING)
 *     IN the close tx; LEGACY_MANUAL writes none;
 *   - a CONNECT close FREEZES the immutable plan (connectPlanJson + connectPlanDigest) on
 *     the cycle in the same write, and a plan-digest drift → 409 with ZERO side effects
 *     (no Payment mint, no outbox row, no CLOSED flip, no dispatch);
 *   - post-commit the close best-effort dispatches: success → dispatchPending:false;
 *     dispatch failure → dispatchPending:true + the enqueue/prep alert, NEVER a re-raise.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mockGetStripeConnectEnabled = vi.hoisted(() => vi.fn(async () => true));
const mockGetWisePayoutsEnabled = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getWisePayoutsEnabled: mockGetWisePayoutsEnabled,
  // Per-creator rails: resolveRailFacts consults the launch gate (empty
  // allowlist = every brand allowed).
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

const mockUsableFunding = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/stripe/connect-funding", () => ({
  brandHasUsableConnectFundingSource: mockUsableFunding,
}));

const mockComputeFundingPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  computeFundingPlan: (...a: unknown[]) => mockComputeFundingPlan(...a),
  CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT",
}));

// Keep the REAL wiseEligibleSetDigest (pure) — only previewWiseEligibilitySplit (which
// decrypts) is stubbed, so the CONNECT plan digest the close computes is the genuine one.
const mockPreviewWiseSplit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-eligibility", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/payout/wise-eligibility")>();
  return {
    ...actual,
    previewWiseEligibilitySplit: (...a: unknown[]) => mockPreviewWiseSplit(...a),
  };
});

vi.mock("@/lib/payout/wise-batch-queue", () => ({
  WISE_PAYMENT_PROVIDER: "WISE",
}));

const mockDispatchPayoutIntent = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ dispatched: true, state: "DONE" })),
);
vi.mock("@/lib/payout/payout-dispatch", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/payout/payout-dispatch")>();
  return {
    ...actual,
    // Keep the REAL PayoutDispatchError class (closePayCycle's catch narrows on
    // it via instanceof); only the dispatcher itself is stubbed.
    dispatchPayoutIntent: (...a: unknown[]) => mockDispatchPayoutIntent(...a),
  };
});

const mockRecordAlert = vi.hoisted(() => vi.fn());
// A real spy, not a throwaway stub: the ESCROW_CYCLE_HELD resolve is gated on
// `!dispatchPending`, and this is the only suite that can reach a close where
// dispatch FAILED. Returns a promise because the call site is
// `await resolveAlert({...}).catch(...)`.
const mockResolveAlert = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 0));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
    resolveAlert: (...args: unknown[]) => mockResolveAlert(...args),
  }),
);

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $executeRaw: vi.fn(async () => 0),
  user: { findUnique: vi.fn() },
  paymentIntegration: { findFirst: vi.fn() },
  payCycle: { findUnique: vi.fn(), update: vi.fn() },
  payCycleFunding: { findUnique: vi.fn() },
  // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by the era-mutual-
  // exclusion check; inert here (no test sets escrowEnabled on `user`).
  escrowReservation: { findUnique: vi.fn(async () => null) },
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
  payoutDispatch: { create: vi.fn() },
  // Per-creator rails: loadRailOverrides reads membership overrides in-tx.
  brandMembership: { findMany: vi.fn(async () => []) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { closePayCycle } from "@/lib/pay-cycle-service";
import { wiseEligibleSetDigest } from "@/lib/payout/wise-eligibility";

const dec = (v: string) => new Prisma.Decimal(v);

function cycle() {
  return {
    id: "cycle-1",
    campaignId: "camp-1",
    brandId: "brand-1",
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

/** The PayoutDispatch rows written inside the close tx. */
function outboxWrites(): Array<{ payCycleId: string; route: string; state: string }> {
  return mockPrisma.payoutDispatch.create.mock.calls.map(
    (c) => (c[0] as { data: { payCycleId: string; route: string; state: string } }).data,
  );
}

/** The CLOSED payCycle.update call (the one that flips status to CLOSED), if any. */
function closedUpdate():
  | { data: Record<string, unknown> }
  | undefined {
  return mockPrisma.payCycle.update.mock.calls
    .map((c) => c[0] as { data: Record<string, unknown> })
    .find((c) => c.data?.status === "CLOSED");
}

// A single fundable creator ($100) → the genuine plan digest the close will compute.
const CONNECT_PLAN_PAIRS = [{ creatorId: "creator-1", amountCents: 10_000 }];
const CONNECT_PLAN_DIGEST = wiseEligibleSetDigest(CONNECT_PLAN_PAIRS);

beforeEach(() => {
  vi.clearAllMocks();
  mockGetStripeConnectEnabled.mockResolvedValue(true);
  mockGetWisePayoutsEnabled.mockResolvedValue(true);
  mockUsableFunding.mockResolvedValue(true);
  mockDispatchPayoutIntent.mockResolvedValue({ dispatched: true, state: "DONE" });
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
  mockPrisma.payCycle.findUnique.mockResolvedValue(cycle());
  mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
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
  mockPreviewWiseSplit.mockResolvedValue({
    wiseEligibleTotalCents: 10_000,
    eligibleCount: 1,
    ineligibleCount: 0,
    eligibleCreatorIds: ["creator-1"],
    digest: "wise-digest-default",
  });
  mockComputeFundingPlan.mockResolvedValue({
    brandId: "brand-1",
    entries: [
      {
        creatorId: "creator-1",
        grossAmountCents: 10_000,
        transferAmountCents: 10_000,
        ineligibleReason: null,
      },
    ],
    totalFundingAmountCents: 10_000,
    fundableCount: 1,
    breakdown: null,
  });
  mockPrisma.payment.findFirst.mockResolvedValue(null);
  mockPrisma.payment.findMany.mockResolvedValue([]);
  mockPrisma.payment.create.mockResolvedValue({});
  mockPrisma.payment.update.mockResolvedValue({});
  mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.payoutDispatch.create.mockResolvedValue({ id: "disp-1" });
  mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({ id: "int-1" });
});

describe("closePayCycle — outbox intent written IN the close tx", () => {
  it("WISE_BATCH → writes ONE PayoutDispatch row (route WISE_BATCH, state PENDING) in-tx", async () => {
    const result = await closePayCycle("cycle-1", { route: "WISE_BATCH" });

    expect(outboxWrites()).toEqual([
      { payCycleId: "cycle-1", route: "WISE_BATCH", state: "PENDING" },
    ]);
    // Post-commit the dispatcher is invoked exactly once; it succeeded → not pending.
    expect(mockDispatchPayoutIntent).toHaveBeenCalledExactlyOnceWith("cycle-1");
    expect(result.dispatchPending).toBe(false);
  });

  it("CONNECT → writes ONE PayoutDispatch row (route CONNECT) AND freezes the immutable plan on the cycle", async () => {
    const result = await closePayCycle("cycle-1", { route: "CONNECT" });

    expect(outboxWrites()).toEqual([
      { payCycleId: "cycle-1", route: "CONNECT", state: "PENDING" },
    ]);
    // The CLOSED update persists the frozen plan + its digest (G11).
    const closed = closedUpdate();
    expect(closed?.data.connectPlanJson).toEqual(CONNECT_PLAN_PAIRS);
    expect(closed?.data.connectPlanDigest).toBe(CONNECT_PLAN_DIGEST);
    expect(closed?.data.payoutRoute).toBe("CONNECT");
    expect(result.dispatchPending).toBe(false);
  });

  it("LEGACY_MANUAL → writes NO outbox row and never dispatches", async () => {
    const result = await closePayCycle("cycle-1", { route: "LEGACY_MANUAL" });

    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
    expect(mockDispatchPayoutIntent).not.toHaveBeenCalled();
    expect(result.dispatchPending).toBe(false);
    // A LEGACY close never freezes a connect plan.
    expect(closedUpdate()?.data.connectPlanJson).toBeUndefined();
  });
});

describe("closePayCycle — post-commit dispatch is truthful, never a re-raise (G6)", () => {
  it("dispatch failure → dispatchPending:true + enqueue alert, close still resolves", async () => {
    mockDispatchPayoutIntent.mockRejectedValueOnce(new Error("redis unavailable"));

    const result = await closePayCycle("cycle-1", { route: "WISE_BATCH" });

    // The outbox row was still written in-tx (durable intent survives the failed dispatch).
    expect(outboxWrites()).toEqual([
      { payCycleId: "cycle-1", route: "WISE_BATCH", state: "PENDING" },
    ]);
    // Truthful contract: pending, not a thrown 500.
    expect(result.dispatchPending).toBe(true);
    // The existing enqueue-failure alert is kept.
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "WISE_BATCH_ENQUEUE_FAILED",
        entityType: "payCycle",
        entityId: "cycle-1",
      }),
    );
  });

  it("CONNECT dispatch failure → dispatchPending:true + prep alert (code STRIPE_CONNECT_PREP_FAILED)", async () => {
    mockDispatchPayoutIntent.mockRejectedValueOnce(new Error("stripe down"));

    const result = await closePayCycle("cycle-1", { route: "CONNECT" });

    expect(result.dispatchPending).toBe(true);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_CONNECT_PREP_FAILED" }),
    );
  });
});

describe("closePayCycle — CONNECT plan digest drift → 409 with ZERO side effects", () => {
  it("a stale plan digest echo → PayCycleCloseError DEBIT_DRIFT, no mint / no outbox / no CLOSED flip / no dispatch", async () => {
    await expect(
      closePayCycle("cycle-1", {
        route: "CONNECT",
        expectation: {
          expectedRoute: "CONNECT",
          expectedTotalDebitCents: 10_000,
          expectedConnectPlanDigest: "stale-digest-from-a-different-plan",
        },
      }),
    ).rejects.toMatchObject({ name: "PayCycleCloseError", code: "DEBIT_DRIFT" });

    // The drift throws in the bind check, BEFORE any batch-arming side effect.
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
    expect(closedUpdate()).toBeUndefined();
    expect(mockDispatchPayoutIntent).not.toHaveBeenCalled();
  });

  it("a missing plan digest echo on a money-moving CONNECT close → PREVIEW_REQUIRED (never silently downgraded)", async () => {
    await expect(
      closePayCycle("cycle-1", {
        route: "CONNECT",
        expectation: {
          expectedRoute: "CONNECT",
          expectedTotalDebitCents: 10_000,
          // expectedConnectPlanDigest omitted
        },
      }),
    ).rejects.toMatchObject({
      name: "PayCycleCloseError",
      code: "PREVIEW_REQUIRED",
    });
    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
  });

  it("an EXACT plan digest echo closes cleanly and writes the outbox row", async () => {
    const result = await closePayCycle("cycle-1", {
      route: "CONNECT",
      expectation: {
        expectedRoute: "CONNECT",
        expectedTotalDebitCents: 10_000,
        expectedConnectPlanDigest: CONNECT_PLAN_DIGEST,
      },
    });

    expect(outboxWrites()).toEqual([
      { payCycleId: "cycle-1", route: "CONNECT", state: "PENDING" },
    ]);
    expect(result.dispatchPending).toBe(false);
  });
});

// ─── ESCROW_CYCLE_HELD is resolved only when the money actually LEFT ─────────
//
// The resolve sits behind `!dispatchPending`. A close whose post-commit
// dispatch failed is CLOSED but the payments never went out — that lane is
// separately alerted as WISE_BATCH_ENQUEUE_FAILED / STRIPE_CONNECT_PREP_FAILED,
// and money still owed must never be reported as cleared.
describe("closePayCycle — the ESCROW_CYCLE_HELD resolve follows dispatch, not the close", () => {
  const escrowHeldResolve = {
    source: "escrow/cycle-close",
    code: "ESCROW_CYCLE_HELD",
    entityType: "payCycle",
    entityId: "cycle-1",
  };

  it("a close that DID dispatch resolves this cycle's row exactly once", async () => {
    const result = await closePayCycle("cycle-1", { route: "WISE_BATCH" });

    expect(result.dispatchPending).toBe(false);
    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith(escrowHeldResolve);
  });

  it("a close whose dispatch FAILED does NOT resolve — the payments never left", async () => {
    mockDispatchPayoutIntent.mockRejectedValueOnce(new Error("redis unavailable"));

    const result = await closePayCycle("cycle-1", { route: "WISE_BATCH" });

    // Precondition: this is the dispatchPending branch, and the lane alert fired.
    expect(result.dispatchPending).toBe(true);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "WISE_BATCH_ENQUEUE_FAILED" }),
    );
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });
});
