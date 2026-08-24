import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);
const mockGetWisePayoutsEnabled = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getWisePayoutsEnabled: mockGetWisePayoutsEnabled,
  // Per-creator rails: resolveRailFacts consults the launch gate (real
  // launch-gate.ts reads this). Empty allowlist = every brand allowed.
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  // closePayCycle takes the best-effort boundary lock via tx.$executeRaw first.
  $executeRaw: vi.fn(async () => 0),
  // The routing resolver reads the brand's chosen rail FRESH (brandPayoutMethod).
  user: {
    findUnique: vi.fn(),
  },
  paymentIntegration: {
    findFirst: vi.fn(),
  },
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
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
  payCycleFunding: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by the era-mutual-
  // exclusion check. No test in this file sets escrowEnabled on the `user`
  // mock, so the escrow branch stays fully inert regardless of this value.
  escrowReservation: {
    findUnique: vi.fn(async () => null),
  },
  // F1: closePayCycle now routes to Connect only when the brand has a usable
  // ACTIVE funding source (brandHasUsableConnectFundingSource reads this).
  brandFundingSource: {
    findUnique: vi.fn(),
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
  // Phase D (spec 3.2 / G6): the transactional-outbox row written in-tx and claimed
  // post-commit by the REAL dispatchPayoutIntent (which we let run so the REAL Connect prep
  // still fires post-commit — the funding/transfer-row assertions below depend on it).
  payoutDispatch: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  // Per-creator rails: loadRailOverrides reads the membership overrides in-tx.
  brandMembership: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Phase D outbox row: the close tx writes ONE PENDING row; post-commit dispatchPayoutIntent
// findUnique → CAS updateMany → update DONE (or PENDING+lastError on prep failure). This
// stateful stub gives the real dispatcher a route-correct row to claim.
let dispatchRow: Record<string, unknown> | null = null;
function installDispatchStub() {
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
  mockPrisma.payoutDispatch.updateMany.mockImplementation(async () => ({
    count: dispatchRow ? 1 : 0,
  }));
  mockPrisma.payoutDispatch.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      if (dispatchRow) Object.assign(dispatchRow, data);
      return dispatchRow ?? {};
    },
  );
}

const mockStripeConnectPayoutQueueAdd = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  stripeConnectPayoutQueue: {
    add: (...args: unknown[]) => mockStripeConnectPayoutQueueAdd(...args),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
    resolveAlert: vi.fn(async () => 0),
  }),
);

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
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockGetWisePayoutsEnabled.mockResolvedValue(true);
    // Brand chose the default STRIPE_CONNECT rail — routing evaluates the Connect
    // predicate exactly as before (byte-identical regression bar).
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
    });
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);
    // F1: brand has a usable ACTIVE funding source, so the cycle routes to Connect.
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripePaymentMethodId: "pm_1",
    });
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
      { userId: "creator-ready", country: "US" },
    ]);
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });
    // Per-creator rails (owner ruling, 2026-07-23 — no brand-level default):
    // both fixture creators have EXPLICITLY chosen STRIPE_CONNECT + auto
    // payout ON, matching what "inherit the STRIPE_CONNECT default" used to
    // mean — the regression bar for this file's Connect-routing assertions.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-ready",
        payoutRailOverride: "STRIPE_CONNECT",
        autoPayoutOverride: true,
      },
      {
        creatorId: "creator-no-account",
        payoutRailOverride: "STRIPE_CONNECT",
        autoPayoutOverride: true,
      },
    ]);
    installDispatchStub();
  });

  it("creates one funding batch and transfer rows while preserving legacy Payments", async () => {
    await closePayCycle("cycle-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledTimes(1);
    // NEW era (fresh close): only creator-ready ($100) is fundable. The brand's
    // debit is fee-inclusive (Codex G12 gross-up) — base = Σgross 10000 + payout
    // (25+25)=50 = 10050. I-7 FIXED POINT: ceil(10050*0.8%)=81, ceil(10131*0.8%)=82
    // (stable) → ACH 82; total = 10132 — and the five breakdown columns are persisted
    // (CB/FX 0 for a US creator).
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_132,
          creatorAmountCents: 10_000,
          achFeeCents: 82,
          payoutFeesCents: 50,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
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

  // C1 (per-creator payout rail, decided): the scoped `payableEntries` filter
  // (creatorId !== brandId) means a brand's own self-entry — however it got into
  // payCycleEntry — can NEVER enter the Connect funding plan, even when it has a
  // READY connected account that WOULD otherwise fund it. This is an intentional
  // deviation from the pre-per-creator-rail behavior, which fed computeFundingPlan
  // the unscoped entries and had no brandId guard of its own (a brand ACH-debiting
  // itself to pay itself is nonsense the new scoped path correctly prevents).
  it("C1: a brand self-entry (creatorId === brandId) is excluded from the Connect funding plan, even with a READY connected account", async () => {
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      ...cycle().entries,
      // The brand's own id, with positive pay — must never be Connect-funded.
      { creatorId: "brand-1", totalPay: dec("40.00") },
    ]);
    // Prove the exclusion is deliberate, not incidental "no account": brand-1
    // HAS a READY, payouts-enabled, transfers-active connected account.
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready", country: "US" },
      { userId: "brand-1", country: "US" },
    ]);

    await closePayCycle("cycle-1");

    // The funding totals are BYTE-IDENTICAL to the no-self-entry baseline above
    // (creator-ready's $100 only) — brand-1's $40 never entered the plan.
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmountCents: 10_132,
          creatorAmountCents: 10_000,
        }),
      }),
    );
    // brand-1 never appears in the transfer plan at all — not PENDING (funded),
    // not even INELIGIBLE (which is reserved for payable-but-unready creators).
    const transferCall = mockPrisma.payoutTransfer.createMany.mock.calls[0]?.[0] as
      | { data: Array<{ userId: string }> }
      | undefined;
    expect(transferCall?.data.map((t) => t.userId)).not.toContain("brand-1");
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

// ── #3: close-window double-pay ────────────────────────────────────────────
// Helpers scan the payment.updateMany calls (the mock records every call) to
// distinguish the pre-stamp (no creatorId filter) from the per-creator lock/
// unlock in prepareStripeConnectPayoutsForCycle.
type PaymentUpdateManyArg = {
  where: {
    payCycleId?: string;
    status?: unknown;
    provider?: unknown;
    creatorId?: { in?: string[]; notIn?: string[] } | undefined;
  };
  data: { provider?: unknown };
};

function paymentUpdateManyCalls(): PaymentUpdateManyArg[] {
  return mockPrisma.payment.updateMany.mock.calls.map(
    (c) => c[0] as PaymentUpdateManyArg,
  );
}

/** The pessimistic pre-stamp: every legacy row of the cycle → sentinel, no creatorId filter. */
function preStampCall(): PaymentUpdateManyArg | undefined {
  return paymentUpdateManyCalls().find(
    (c) =>
      c.where.payCycleId === "cycle-1" &&
      c.where.provider === null &&
      c.where.creatorId === undefined &&
      c.data.provider === "STRIPE_CONNECT",
  );
}

/** The prep unlock: sentinel-stamped rows of NON-eligible creators → back to null. */
function unlockCall(): PaymentUpdateManyArg | undefined {
  return paymentUpdateManyCalls().find(
    (c) =>
      c.where.payCycleId === "cycle-1" &&
      c.where.provider === "STRIPE_CONNECT" &&
      c.data.provider === null,
  );
}

describe("closePayCycle — #3 close-window double-pay guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockGetWisePayoutsEnabled.mockResolvedValue(true);
    // Brand chose the default STRIPE_CONNECT rail — routing evaluates the Connect
    // predicate exactly as before (byte-identical regression bar).
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
    });
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);
    // F1: brand has a usable ACTIVE funding source, so the cycle routes to Connect.
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripePaymentMethodId: "pm_1",
    });
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycle.findUnique.mockResolvedValue(cycle());
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
      _sum: { totalPay: dec("150.00") },
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue(cycle().entries);
    mockPrisma.payCycle.update.mockResolvedValue({
      id: "cycle-1",
      totalAmount: dec("150.00"),
      entries: [],
    });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
    mockPrisma.payment.findFirst.mockResolvedValue(null);
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payment.create.mockResolvedValue({});
    mockPrisma.payment.update.mockResolvedValue({});
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 2 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    // Only creator-ready has a READY account → creator-no-account is INELIGIBLE.
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });
    // Per-creator rails (owner ruling, 2026-07-23 — no brand-level default):
    // both fixture creators have EXPLICITLY chosen STRIPE_CONNECT + auto
    // payout ON, matching what "inherit the STRIPE_CONNECT default" used to
    // mean — the regression bar for this file's Connect-routing assertions.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-ready",
        payoutRailOverride: "STRIPE_CONNECT",
        autoPayoutOverride: true,
      },
      {
        creatorId: "creator-no-account",
        payoutRailOverride: "STRIPE_CONNECT",
        autoPayoutOverride: true,
      },
    ]);
    installDispatchStub();
  });

  it("pre-stamps EVERY Connect-cycle Payment row with the sentinel provider inside the close tx", async () => {
    await closePayCycle("cycle-1");

    const stamp = preStampCall();
    expect(stamp).toBeDefined();
    // Only still-payable rows are stamped (never a SENT/CONFIRMED row).
    expect(stamp?.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    expect(stamp?.data.provider).toBe("STRIPE_CONNECT");
  });

  it("unlocks the ineligible creator's row back to legacy-payable after prep", async () => {
    await closePayCycle("cycle-1");

    const unlock = unlockCall();
    expect(unlock).toBeDefined();
    // Everyone NOT in the eligible set (here: creator-no-account) is unlocked.
    expect(unlock?.where.creatorId).toEqual({ notIn: ["creator-ready"] });
    expect(unlock?.data.provider).toBeNull();
  });

  it("does NOT pre-stamp and does NOT run Connect prep when the toggle is OFF", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(false);

    await closePayCycle("cycle-1");

    // No sentinel is written anywhere (no pre-stamp, no lock) → all rows stay
    // legacy-payable, and prep never creates a funding batch.
    expect(preStampCall()).toBeUndefined();
    const anySentinelWrite = paymentUpdateManyCalls().some(
      (c) => c.data.provider === "STRIPE_CONNECT",
    );
    expect(anySentinelWrite).toBe(false);
    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.createMany).not.toHaveBeenCalled();
  });

  it("F1: routes WHOLLY to legacy when the toggle is ON but the brand has NO usable funding source (no sentinel, no prep)", async () => {
    // Default-ON deploy, brand with no ACTIVE BrandFundingSource. Close must NOT
    // take the Connect lane: no sentinel stamp, no funding — exactly pre-Connect
    // behaviour — so the cycle can't strand (sentinel-locked + FAILED funding).
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue(null);

    await closePayCycle("cycle-1");

    expect(preStampCall()).toBeUndefined();
    const anySentinelWrite = paymentUpdateManyCalls().some(
      (c) => c.data.provider === "STRIPE_CONNECT",
    );
    expect(anySentinelWrite).toBe(false);
    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.createMany).not.toHaveBeenCalled();
  });

  it("F1: an ACTIVE source MISSING its payment method also stays wholly legacy (unusable = not routed)", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    // Status ACTIVE but no payment method → the fund job could not debit it, so it
    // must not be routed into Connect (matches the fund job's usability predicate).
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripePaymentMethodId: null,
    });

    await closePayCycle("cycle-1");

    expect(preStampCall()).toBeUndefined();
    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
  });

  it("prep failing AFTER the close tx committed alerts once (STRIPE_CONNECT_PREP_FAILED), leaves the outbox row PENDING, and returns dispatchPending:true (NO re-raise) — cycle stays CLOSED", async () => {
    // The close tx commits first (payCycle.update → CLOSED + a PENDING PayoutDispatch row),
    // THEN the post-commit dispatchPayoutIntent runs Connect prep, which throws (a DB error
    // creating the funding row). Phase D (spec 3.2 / §5 row 1 / G6): the committed close is
    // NO LONGER answered by a generic 500 — it returns dispatchPending:true, the outbox row
    // stays PENDING (with lastError) for the sweeper, and an operator alert is recorded.
    mockPrisma.payCycleFunding.create.mockRejectedValue(
      new Error("db connection lost"),
    );

    const result = await closePayCycle("cycle-1");
    expect(result.dispatchPending).toBe(true);

    // The close tx committed — the cycle was marked CLOSED before prep ran.
    expect(mockPrisma.payCycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cycle-1" },
        data: expect.objectContaining({ status: "CLOSED" }),
      }),
    );

    // Exactly ONE PENDING outbox row for the CONNECT route, left PENDING + lastError by the
    // failed dispatch (re-claimable by the worker sweeper — unit d2).
    expect(mockPrisma.payoutDispatch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payCycleId: "cycle-1", route: "CONNECT", state: "PENDING" }),
      }),
    );
    expect(dispatchRow).toMatchObject({ state: "PENDING", lastError: "db connection lost" });

    // Exactly one operator alert with the code + the cycle id in context.
    const prepFailedAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_PREP_FAILED",
    );
    expect(prepFailedAlerts).toHaveLength(1);
    expect(prepFailedAlerts[0][0]).toEqual(
      expect.objectContaining({
        severity: "ERROR",
        code: "STRIPE_CONNECT_PREP_FAILED",
        entityType: "payCycle",
        entityId: "cycle-1",
        context: expect.objectContaining({
          payCycleId: "cycle-1",
          brandId: "brand-1",
        }),
      }),
    );
  });
});
