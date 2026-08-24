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
// C2 (spec 3.1): resolvePayoutRoute now consults the launch gate (real launch-gate.ts,
// which reads this allowlist getter). Default: brand-1 IS allowlisted so the WISE routing
// tests below still resolve WISE_BATCH; a dedicated test drops it to prove the fail-closed
// LEGACY_MANUAL fallback for a non-allowlisted brand.
const mockGetAllowlist = vi.hoisted(() => vi.fn(async () => ["brand-1"]));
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

const mockPrepareConnect = vi.hoisted(() => vi.fn(async () => undefined));
// Phase D (G11): the close tx now computes the CONNECT immutable plan IN-TX for EVERY
// CONNECT close (to freeze connectPlanJson/connectPlanDigest), so this seam test must mock
// computeFundingPlan too. A single fundable creator-1 at gross $100 mirrors the cycle().
const mockComputeFundingPlan = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({
    entries: [
      { creatorId: "creator-1", grossAmountCents: 10_000, ineligibleReason: null },
    ],
    fundableCount: 1,
    totalFundingAmountCents: 10_000,
  })),
);
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  prepareStripeConnectPayoutsForCycle: mockPrepareConnect,
  computeFundingPlan: (...a: unknown[]) => mockComputeFundingPlan(...a),
  CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT",
}));

// I-2: closePayCycle now resolves the Wise-eligible SET + total via previewWiseEligibilitySplit
// for EVERY WISE_BATCH close (to freeze which creators the batch may pay + amount-bind).
// This seam test asserts the routing DECISION + freeze, so the split is mocked to a
// controlled eligible set rather than decrypting real Wise emails.
const mockPreviewWiseSplit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-eligibility", () => ({
  previewWiseEligibilitySplit: (...a: unknown[]) => mockPreviewWiseSplit(...a),
  // Phase D (G11): the in-tx CONNECT plan freeze digests its `{creatorId, amountCents}`
  // pairs with this. The value is opaque here (these routing tests pass no expectation, so
  // enforceBind is false and the digest is never compared) — just deterministic.
  wiseEligibleSetDigest: (pairs: Array<{ creatorId: string; amountCents: number }>) =>
    `sha256:plan:${pairs.map((p) => `${p.creatorId}:${p.amountCents}`).sort().join(",")}`,
}));

const mockEnqueueWiseBatch = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/payout/wise-batch-queue", () => ({
  enqueueWiseBatchPayout: mockEnqueueWiseBatch,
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
  // Phase D (G11): read era-pin for the in-tx CONNECT plan freeze.
  payCycleFunding: { findUnique: vi.fn() },
  // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by the era-mutual-
  // exclusion check; inert here (no test sets escrowEnabled on `user`).
  escrowReservation: { findUnique: vi.fn(async () => null) },
  // Per-creator rails: loadRailOverrides reads the membership overrides in-tx.
  brandMembership: { findMany: vi.fn() },
  // Phase D (spec 3.2 / G6): the transactional-outbox row written in-tx + claimed
  // post-commit by the real dispatchPayoutIntent (which we let run — see below).
  payoutDispatch: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { closePayCycle } from "@/lib/pay-cycle-service";

const dec = (v: string) => new Prisma.Decimal(v);

// Phase D (spec 3.2 / G6): the outbox row the close tx writes and the post-commit
// dispatchPayoutIntent claims. We deliberately let the REAL dispatcher run (NOT mocked),
// so the existing post-commit assertions — mockEnqueueWiseBatch / mockPrepareConnect were
// invoked — stay valid: they are now a TRANSITIVE effect of dispatchPayoutIntent draining
// this row. This stateful stub gives the dispatcher a route-correct row to claim.
let dispatchRow: Record<string, unknown> | null = null;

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

// K-3: fixed SET digests — closePayCycle only compares the confirmed echo to the
// (mocked) close-time split's digest for equality.
const WISE_DIGEST_DEFAULT = "sha256:wise-set-preview";
const WISE_DIGEST_INFLATED = "sha256:wise-set-inflated";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetStripeConnectEnabled.mockResolvedValue(true);
  mockGetWisePayoutsEnabled.mockResolvedValue(true);
  mockGetAllowlist.mockResolvedValue(["brand-1"]);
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
  // Default WISE_BATCH close: creator-1 is Wise-eligible at close (the frozen set).
  // K-3: the split now carries the eligible-SET digest the close binds EXACTLY.
  mockPreviewWiseSplit.mockResolvedValue({
    wiseEligibleTotalCents: 10_000,
    eligibleCount: 1,
    ineligibleCount: 0,
    eligibleCreatorIds: ["creator-1"],
    digest: WISE_DIGEST_DEFAULT,
  });
  mockPrisma.payment.findFirst.mockResolvedValue(null);
  mockPrisma.payment.findMany.mockResolvedValue([]);
  mockPrisma.payment.create.mockResolvedValue({});
  mockPrisma.payment.update.mockResolvedValue({});
  mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
  // Default: brand chose WISE with a CONNECTED integration.
  mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({ id: "int-1" });
  // Phase D: era-pin read returns no prior funding → applyFees=true for the plan freeze.
  mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
  // Phase D transactional outbox: the close tx creates ONE PENDING row; the real
  // dispatchPayoutIntent then findUnique → CAS updateMany → update DONE. This stateful stub
  // stores the created row (route-correct) so the dispatcher enqueues the right rail.
  dispatchRow = null;
  mockPrisma.payoutDispatch.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      dispatchRow = { id: "dispatch-1", attempts: 0, lastError: null, ...data };
      return dispatchRow;
    },
  );
  mockPrisma.payoutDispatch.findUnique.mockImplementation(async () => dispatchRow);
  // Per-creator rails: the dispatcher drains rows via findMany (one row per lane).
  mockPrisma.payoutDispatch.findMany.mockImplementation(async () =>
    dispatchRow ? [dispatchRow] : [],
  );
  // Per-creator rails (owner ruling, 2026-07-23 — no brand-level default):
  // creator-1 has EXPLICITLY chosen WISE + auto payout ON by default in this
  // file (most tests below are WISE-focused); the STRIPE_CONNECT describe
  // block further down overrides this per-test to STRIPE_CONNECT.
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    {
      creatorId: "creator-1",
      payoutRailOverride: "WISE",
      autoPayoutOverride: true,
    },
  ]);
  mockPrisma.payoutDispatch.updateMany.mockImplementation(async () => ({
    count: dispatchRow ? 1 : 0,
  }));
  mockPrisma.payoutDispatch.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      if (dispatchRow) Object.assign(dispatchRow, data);
      return dispatchRow ?? {};
    },
  );
});

describe("closePayCycle — WISE routing", () => {
  it("WISE + CONNECTED integration → WISE_BATCH: stamps WISE + enqueues, no Connect prep", async () => {
    await closePayCycle("cycle-1");

    // Sentinel stamp is WISE (not STRIPE_CONNECT).
    expect(stampProviders()).toContain("WISE");
    expect(stampProviders()).not.toContain("STRIPE_CONNECT");
    // I-2: the stamp targets only the FROZEN close-time-eligible creators of THIS cycle,
    // provider=null — NOT every PENDING/APPROVED row. A creator switching to Wise after
    // close (not in eligibleCreatorIds) can therefore never be stamped into the batch.
    const stamp = mockPrisma.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { provider?: unknown } })?.data?.provider === "WISE",
    )?.[0] as {
      where: {
        payCycleId: string;
        status: unknown;
        provider: unknown;
        creatorId: unknown;
      };
      data: { provider: unknown; wiseEligibleAtClose?: unknown };
    };
    expect(stamp.where.payCycleId).toBe("cycle-1");
    expect(stamp.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    expect(stamp.where.provider).toBeNull();
    expect(stamp.where.creatorId).toEqual({ in: ["creator-1"] });
    // F-P5: the SAME stamp writes the IMMUTABLE close-time eligibility flag on exactly the
    // frozen eligible set — the batch/retry gate on it, never on the mutable provider.
    expect(stamp.data.wiseEligibleAtClose).toBe(true);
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

  it("C2: WISE brand NOT in a NON-EMPTY launch allowlist → LEGACY (no stamp, no enqueue) — optional restriction", async () => {
    // The brand is a WISE method with a CONNECTED integration and the auto-batch switch ON,
    // but a NON-EMPTY allowlist that EXCLUDES it restricts the Wise rails to its members →
    // the launch gate resolves LEGACY_MANUAL, never a batch.
    mockGetAllowlist.mockResolvedValue(["other-brand"]); // non-empty list excluding brand-1

    await closePayCycle("cycle-1");

    expect(stampProviders()).toHaveLength(0);
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    // Resolves LEGACY BEFORE the auto-batch switch / integration probe: neither is consulted.
    expect(mockPrisma.paymentIntegration.findFirst).not.toHaveBeenCalled();
    expect(mockGetWisePayoutsEnabled).not.toHaveBeenCalled();
  });

  it("C2: WISE brand with an EMPTY launch allowlist → WISE_BATCH (all brands allowed)", async () => {
    // Owner decision (2026-07-22): an empty allowlist launches EVERY brand; the two Wise
    // switches are the only gate. A CONNECTED WISE brand still routes to the batch.
    mockGetAllowlist.mockResolvedValue([]);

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

  it("the WISE lane's OUTCOME is independent of stripeConnectEnabled (rails stay independent)", async () => {
    // Per-creator rails: resolveRailFacts now EVALUATES both lanes on every close
    // (any creator may override to either rail), so stripeConnectEnabled is READ —
    // but the Wise lane's decision must never DEPEND on it. Flip it both ways: the
    // WISE_BATCH outcome (stamp + enqueue, no Connect prep) is identical.
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    await closePayCycle("cycle-1");
    expect(stampProviders()).toContain("WISE");
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(mockPrepareConnect).not.toHaveBeenCalled();
  });

  it("I-2: a creator switching PayPal→Wise between preview and close INFLATES the close-time total → 409 DEBIT_DRIFT with ZERO close-side mutations", async () => {
    // Confirm modal previewed a $100 Wise batch...
    // ...but by close time a $900 creator has switched to Wise → close-time eligible = $1000.
    mockPreviewWiseSplit.mockResolvedValue({
      wiseEligibleTotalCents: 100_000,
      eligibleCount: 2,
      ineligibleCount: 0,
      eligibleCreatorIds: ["creator-1", "creator-900"],
      // K-3: the inflated close-time set has a DIFFERENT digest than the confirmed one.
      digest: WISE_DIGEST_INFLATED,
    });

    await expect(
      closePayCycle("cycle-1", {
        expectation: {
          expectedRoute: "WISE_BATCH",
          expectedTotalDebitCents: 10_000, // the $100 the brand confirmed
          expectedWiseSetDigest: WISE_DIGEST_DEFAULT, // the set the brand confirmed
        },
      }),
    ).rejects.toMatchObject({ name: "PayCycleCloseError", code: "DEBIT_DRIFT" });

    // The drift throws in the bind check, BEFORE any Payment mint / sentinel stamp /
    // status flip. On real Postgres the whole tx (incl. the calculatePayCycleEntries
    // totalAmount write) rolls back; the mock can't roll back, so we assert the precise
    // batch-arming side effects are never reached: no Payment mint, no WISE sentinel
    // stamp, no CLOSED status flip, no batch enqueue.
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(stampProviders()).toHaveLength(0);
    const closedFlip = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: unknown } })?.data?.status === "CLOSED",
    );
    expect(closedFlip).toBeUndefined();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  it("I-2: an EXACT match between the confirmed total and the close-time Wise total closes and freezes exactly the eligible set", async () => {
    await closePayCycle("cycle-1", {
      expectation: {
        expectedRoute: "WISE_BATCH",
        expectedTotalDebitCents: 10_000, // matches the default $100 eligible split
        expectedWiseSetDigest: WISE_DIGEST_DEFAULT, // matches the default frozen set
      },
    });

    // Closes cleanly and stamps ONLY the frozen eligible creator (creator-1).
    const stamp = mockPrisma.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { provider?: unknown } })?.data?.provider === "WISE",
    )?.[0] as { where: { creatorId: unknown } };
    expect(stamp.where.creatorId).toEqual({ in: ["creator-1"] });
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    // I-3: the DURABLE route is persisted on the cycle at close (the Wise retry gate keys
    // on it — never on a Payment's provider).
    expect(mockPrisma.payCycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payoutRoute: "WISE_BATCH" }),
      }),
    );
  });
});

describe("closePayCycle — STRIPE_CONNECT + default back-compat routing", () => {
  /** Overrides the file-default WISE membership to an explicit STRIPE_CONNECT choice. */
  function overrideCreatorOneToConnect() {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-1",
        payoutRailOverride: "STRIPE_CONNECT",
        autoPayoutOverride: true,
      },
    ]);
  }

  it("STRIPE_CONNECT rail + auto payout ON + usable funding → CONNECT: stamps STRIPE_CONNECT + preps, no Wise enqueue", async () => {
    overrideCreatorOneToConnect();

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(stampProviders()).not.toContain("WISE");
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    // Per-creator rails: the wise switch is EVALUATED (facts cover both lanes),
    // but the Connect OUTCOME is independent of it — flip it OFF and the close
    // still routes CONNECT identically (asserted in the next test's flip cases).
  });

  it("the CONNECT lane's OUTCOME is independent of the Wise kill switch (rails stay independent)", async () => {
    overrideCreatorOneToConnect();
    mockGetWisePayoutsEnabled.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(stampProviders()).not.toContain("WISE");
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  it("STRIPE_CONNECT rail without a usable funding source → LEGACY (regression)", async () => {
    overrideCreatorOneToConnect();
    mockUsableFunding.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toHaveLength(0);
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  // Owner ruling (2026-07-23): `User.brandPayoutMethod` is VESTIGIAL —
  // resolveRailFacts never reads it, so there is no "missing column defaults
  // to STRIPE_CONNECT" back-compat behaviour left to pin. These two tests now
  // prove the OPPOSITE: the legacy column's value (missing, present, or the
  // brand row itself gone) has ZERO effect on routing — only the per-creator
  // membership setting decides, exactly as `rail-resolution.test.ts` pins at
  // the pure-function layer.
  it("MUTATION PIN: a missing/legacy brandPayoutMethod column has NO effect — an explicit per-creator STRIPE_CONNECT override still routes CONNECT", async () => {
    // A pre-existing brand row with no method column at all — the vestigial
    // legacy shape. resolveRailFacts must never even read it.
    mockPrisma.user.findUnique.mockResolvedValue({});
    overrideCreatorOneToConnect();

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-1", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  it("MUTATION PIN: a null brand row (deleted mid-close) has NO effect on routing — the per-creator override alone still resolves CONNECT", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    overrideCreatorOneToConnect();

    await closePayCycle("cycle-1");

    expect(stampProviders()).toContain("STRIPE_CONNECT");
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });

  it("MUTATION PIN: with NO per-creator override at all (file default is WISE, not overridden here) — a legacy STRIPE_CONNECT column NEVER makes a creator route to Connect", async () => {
    // The vestigial column says STRIPE_CONNECT, but creator-1 has no rail
    // chosen (empty membership) — must resolve LEGACY_MANUAL, never CONNECT.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
    });
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    await closePayCycle("cycle-1");

    expect(stampProviders()).toHaveLength(0);
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
  });
});

describe("closePayCycle — WISE post-commit dispatch strand guard (Phase D / G6)", () => {
  it("enqueue failure alerts (WISE_BATCH_ENQUEUE_FAILED), leaves the outbox row PENDING, and returns dispatchPending:true (NO re-raise) — cycle stays CLOSED", async () => {
    mockEnqueueWiseBatch.mockRejectedValueOnce(new Error("redis unavailable"));

    // Phase D (spec 3.2 / §5 row 1 / G6): a post-commit enqueue failure NO LONGER re-raises
    // a generic 500. The committed close is answered truthfully with dispatchPending:true;
    // the durable PayoutDispatch outbox row stays PENDING (with lastError) for the sweeper.
    const result = await closePayCycle("cycle-1");
    expect(result.dispatchPending).toBe(true);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "WISE_BATCH_ENQUEUE_FAILED",
        entityType: "payCycle",
        entityId: "cycle-1",
      }),
    );
    // The close tx committed BEFORE the dispatch — the cycle was marked CLOSED...
    expect(mockPrisma.payCycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CLOSED" }),
      }),
    );
    // ...and wrote exactly ONE PENDING PayoutDispatch outbox row for the WISE_BATCH route,
    // which the failed dispatch left PENDING + attempted with its lastError for the sweeper.
    expect(mockPrisma.payoutDispatch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payCycleId: "cycle-1", route: "WISE_BATCH", state: "PENDING" }),
      }),
    );
    expect(dispatchRow).toMatchObject({ state: "PENDING", lastError: "redis unavailable" });
  });

  it("a successful post-commit dispatch marks the outbox row DONE and returns dispatchPending:false", async () => {
    const result = await closePayCycle("cycle-1");
    expect(result.dispatchPending).toBe(false);
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(dispatchRow).toMatchObject({ state: "DONE" });
  });
});
