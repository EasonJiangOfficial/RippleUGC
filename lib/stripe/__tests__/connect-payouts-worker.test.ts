import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  payCycle: { findUnique: vi.fn(), findMany: vi.fn() },
  payCycleFunding: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  payCycleEntry: { findMany: vi.fn() },
  // D4.2: rearm + the transfer job's fresh-account check both persist the live
  // snapshot via syncConnectedPayoutAccountFromStripe (real, unmocked helper),
  // which calls prisma.connectedPayoutAccount.updateMany.
  connectedPayoutAccount: { findMany: vi.fn(), updateMany: vi.fn() },
  payoutTransfer: {
    createMany: vi.fn(),
    create: vi.fn(),
    findMany: vi.fn(),
    // N-1 [run-8 #6]: handlePayoutTransferEvent reads the terminal row via findFirst when a
    // stale non-reversed event matches 0 rows (already REVERSED/FAILED), to alert the rejection.
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
    // Codex G10: OFF-branch FUNDS_AVAILABLE-with-PENDING-transfer detection groups
    // PENDING transfers by funding. Codex G11(a): dispute-with-transfers uses aggregate.
    groupBy: vi.fn(async () => []),
    aggregate: vi.fn(async () => ({ _count: { _all: 0 }, _sum: { amountCents: 0 } })),
    count: vi.fn(async () => 0),
  },
  payment: { updateMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  brandFundingSource: { findUnique: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockStripe = vi.hoisted(() => ({
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), search: vi.fn() },
  charges: { retrieve: vi.fn() },
  // D7: handleConnectedAccountPayoutEvent correlates a payout to its transfers
  // via balanceTransactions.list (paged, scoped to the connected account).
  balanceTransactions: { retrieve: vi.fn(), list: vi.fn() },
  transfers: { list: vi.fn() },
  // F6: payout tracking now POLLS Stripe payouts for stale IN_TRANSIT transfers.
  // O-1: handleConnectedAccountPayoutEvent re-retrieves the payout FRESH (webhook path) to
  // defeat out-of-order delivery, so it now also calls payouts.retrieve.
  payouts: { list: vi.fn(), retrieve: vi.fn() },
  // Codex B4: rearm now confirms READY from a FRESH accounts.retrieve, not the
  // (possibly stale, out-of-order) account.updated payload.
  accounts: { retrieve: vi.fn() },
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

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

import {
  handleConnectedAccountPayoutEvent,
  prepareStripeConnectPayoutsForCycle,
  runStripeConnectFundJob,
  runStripeConnectFundingReconciliation,
  runStripeConnectTransferJob,
  runStripeConnectStrandRecoveryJob,
  runStripeConnectPayoutTracking,
  rearmIneligibleTransfersOnAccountReady,
  payoutFeeCents,
  crossBorderFeeCents,
  fxEstimateCents,
  stripeAchFeeCents,
  achFeeGrossedUpCents,
  previewCycleFundingBreakdown,
  handleFundingChargeDisputeCreated,
  handleFundingChargeDisputeClosed,
  handleFundingChargeRefunded,
  handlePayoutTransferEvent,
} from "@/lib/stripe/connect-payouts-worker";

const dec = (value: string) => new Prisma.Decimal(value);

// runStripeConnectFundingReconciliation now runs an M2 orphan-backfill pre-pass
// (`payCycleFunding.findMany` where status=PAYMENT_PROCESSING + stripePaymentIntentId=null)
// BEFORE the main settle-wait scan (`stripePaymentIntentId: { not: null }`). The
// fixtures here have no orphans, so the pre-pass must resolve to [] — otherwise
// the where-blind mock would feed PAYMENT_SUCCEEDED rows (which lack payCycleId)
// into the orphan path. This helper keys off the orphan query's null filter.
const reconcilerFindMany =
  (mainRows: unknown[]) =>
  async (args: { where?: { stripePaymentIntentId?: unknown } }) =>
    args?.where?.stripePaymentIntentId === null ? [] : mainRows;

describe("Stripe Connect payout worker helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks does NOT restore implementations, so a prior test's OFF toggle
    // would otherwise leak — re-arm the default (enabled) every test explicitly.
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
      fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    // Defaults so the TOCTOU Payment-lock + #6 stalled-transfer recovery + the
    // #3 past-PENDING divergence query are no-ops unless a test exercises them.
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });
    // F2 belt-and-braces: computeFundingPlan queries already-paid (SENT/CONFIRMED)
    // Payments — no creator is pre-paid unless a test overrides. F5(b) re-arm reads
    // the sentinel Payment via findFirst — default "no locked Payment".
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payment.findFirst.mockResolvedValue(null);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    // Codex G10/G11: reset the new query mocks each test (clearAllMocks keeps a
    // persistent mockResolvedValue, so re-arm the no-op defaults explicitly).
    mockPrisma.payoutTransfer.groupBy.mockResolvedValue([]);
    mockPrisma.payoutTransfer.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { amountCents: 0 },
    });
    mockPrisma.payoutTransfer.count.mockResolvedValue(0);
    mockStripe.transfers.list.mockResolvedValue({ data: [] });
    // D4.2: default the live-snapshot persist to a harmless success so tests that
    // don't care about it (most of the file) never throw on the new sync call.
    mockPrisma.connectedPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
    // D7: default an empty payout batch (no correlated transfers) unless a test
    // overrides — mirrors the fail-safe "nothing correlated" WARN path.
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [],
      has_more: false,
    });
    // O-1: handleConnectedAccountPayoutEvent re-retrieves the payout FRESH. Default the retrieve
    // to ECHO the requested id with status "paid" (the common case), so PAID-flavored tests keep
    // their input id (the balanceTransactions.list correlation is keyed on freshPayout.id). FAILED
    // tests override this with a status:"failed" resolve. clearAllMocks keeps implementations, so
    // re-arm every test.
    mockStripe.payouts.retrieve.mockImplementation(async (id: string) => ({
      id,
      status: "paid",
      // Q1 (fix-round Q): Stripe ALWAYS sets `created`; settlement now REJECTS a payout with no
      // `created` (the cross-payout ordering key). Default a valid one so common-case tests settle.
      created: 1_700_000_000,
    }));
    // N-2 [run-8 #4]: the transfer job's final under-lock re-read asserts the cycle is
    // CONNECT+CLOSED before createTransfer. Default a correct CONNECT+CLOSED cycle so a
    // legitimate transfer passes transparently (the prepare/close tests override this with
    // their own {id, brandId, entries} shape; the assert only reads route/status). This is
    // re-armed EVERY test because clearAllMocks does not reset mock implementations.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "CONNECT",
      status: "CLOSED",
    });
  });

  it("Test 1 (NEW era, US-only): fresh close pays creators FULL GROSS, brand debit = Σgross + ACH + payout fees, breakdown persisted, ineligibles recorded", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null); // create path → NEW era
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-ready", totalPay: dec("100.00") },
        { creatorId: "creator-no-account", totalPay: dec("75.00") },
        { creatorId: "creator-small", totalPay: dec("10.00") },
      ],
    });
    // The one eligible creator is a US connected account → no cross-border / FX.
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready", country: "US" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 3 });

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Brand debit (Codex G12 gross-up): ACH fee is computed on the FULL debit base,
    // not creator-gross alone. base = Σgross 10000 + payout (0.25%*10000=25 + 25
    // fixed)=50 + CB 0 + FX 0 = 10050. I-7 FIXED POINT: Stripe assesses 0.8% against the
    // FINAL debit, so the fee is grossed up until stable — ceil(10050*0.8%)=81, then
    // ceil(10131*0.8%)=82 (stable) → ACH 82 (one-pass 81 under-collected 1¢); total 10132.
    expect(result).toEqual(
      expect.objectContaining({
        created: true,
        pendingTransferCount: 1,
        ineligibleTransferCount: 2,
        totalFundingAmountCents: 10_132,
      }),
    );
    // funding.create carries the fee-inclusive total AND the five breakdown columns.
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
          status: "PENDING",
        }),
      }),
    );
    const transferRows = mockPrisma.payoutTransfer.createMany.mock.calls[0][0].data;
    expect(transferRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "creator-ready",
          // NEW era: the creator is paid the FULL $100 gross (brand eats the fees).
          amountCents: 10_000,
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
      { jobId: "stripe-connect-fund-cycle-1" },
    );
  });

  it("Test 2 (NEW era, mixed US + CA): per-creator fee lines exact — CA creator carries CB 0.25% + FX 1%, US carries neither; transfers = each creator's gross", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-us", totalPay: dec("100.00") }, // 10000¢
        { creatorId: "creator-ca", totalPay: dec("200.00") }, // 20000¢
      ],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-us", country: "US" },
      { userId: "creator-ca", country: "CA" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    // creatorAmount 30000.
    // payout: (25+25) + (50+25) = 50 + 75 = 125.
    // CB: US 0 + CA roundHalfUp(20000*0.25%)=50 → 50.
    // FX: US 0 + CA roundHalfUp(20000*1%)=200 → 200.
    // Codex G12 gross-up: ACH base = 30000 + 125 + 50 + 200 = 30375.
    // I-7 FIXED POINT: ceil(30375*0.8%)=243, then ceil(30618*0.8%)=245 (stable) → ACH 245
    // (one-pass 243 under-collected 2¢); total = 30375 + 245 = 30620.
    expect(result).toEqual(
      expect.objectContaining({ totalFundingAmountCents: 30_620 }),
    );
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmountCents: 30_620,
          creatorAmountCents: 30_000,
          achFeeCents: 245,
          payoutFeesCents: 125,
          crossBorderFeesCents: 50,
          fxEstimateCents: 200,
        }),
      }),
    );
    // Fee lines (excluding ACH) sum to total − Σgross − ACH.
    expect(125 + 50 + 200).toBe(30_620 - 30_000 - 245);
    const transferRows = mockPrisma.payoutTransfer.createMany.mock.calls[0][0].data;
    // Every eligible creator is paid their FULL gross regardless of country.
    expect(transferRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "creator-us",
          amountCents: 10_000,
          transferStatus: "PENDING",
        }),
        expect.objectContaining({
          userId: "creator-ca",
          amountCents: 20_000,
          transferStatus: "PENDING",
        }),
      ]),
    );
  });

  it("Test 3 (NEW era): a creator with no READY Connect account contributes ZERO to every fee line and no transfer", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-ready", totalPay: dec("100.00") },
        { creatorId: "creator-no-account", totalPay: dec("500.00") }, // big, but no account
      ],
    });
    // Only creator-ready has a READY account (and thus a country); the other has none.
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready", country: "US" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Only the $100 ready creator is fundable (Codex G12 gross-up): base = 10000 +
    // payout 50 = 10050. I-7 FIXED POINT: ceil(10050*0.8%)=81, ceil(10131*0.8%)=82
    // (stable) → ACH 82; total = 10132. The $500 no-account creator adds NOTHING.
    expect(result).toEqual(
      expect.objectContaining({
        pendingTransferCount: 1,
        ineligibleTransferCount: 1,
        totalFundingAmountCents: 10_132,
      }),
    );
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorAmountCents: 10_000,
          achFeeCents: 82,
          payoutFeesCents: 50,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
        }),
      }),
    );
    const transferRows = mockPrisma.payoutTransfer.createMany.mock.calls[0][0].data;
    expect(transferRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "creator-no-account",
          amountCents: 50_000, // gross recorded, but INELIGIBLE → never sent
          transferStatus: "INELIGIBLE",
          failureReason:
            "Creator does not have a READY Stripe Connect payout account",
        }),
      ]),
    );
  });

  it("Test 5 (NEW era, idempotency / no retro-bill): re-closing a still-PENDING NEW-era funding recomputes the SAME totals + breakdown (no fee doubling)", async () => {
    // achFeeCents is NON-NULL → NEW era pinned. Re-close must recompute to the
    // SAME numbers and re-write the SAME breakdown (idempotent, never additive).
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 10_130,
      achFeeCents: 80,
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-ready", totalPay: dec("100.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready", country: "US" },
    ]);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt-ready", userId: "creator-ready", transferStatus: "PENDING" },
    ]);

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({ totalFundingAmountCents: 10_132 }),
    );
    // The in-place update re-writes the SAME total AND the SAME five breakdown
    // columns — proving a second pass does not add fees on top of fees. (I-7 fixed
    // point: total 10132 — ACH grossed up to 82 on the fee-inclusive base 10050.)
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "funding-1",
          status: "PENDING",
          stripePaymentIntentId: null,
        },
        data: {
          totalAmountCents: 10_132,
          creatorAmountCents: 10_000,
          achFeeCents: 82,
          payoutFeesCents: 50,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
        },
      }),
    );
    // Creator still paid FULL gross on the re-close (NEW era).
    expect(mockPrisma.payoutTransfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt-ready" },
        data: {
          transferStatus: "PENDING",
          amountCents: 10_000,
          failureReason: null,
        },
      }),
    );
  });

  it("Test 6 (TRANSITION BOUNDARY): an OLD-era funding (achFeeCents NULL) reconciled AFTER this change keeps NET transfers + Σ-gross total + breakdown NULL (never retro-billed)", async () => {
    // Multi-creator OLD-era funding (preserves the old net + ineligible coverage).
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 10_000,
      achFeeCents: null, // OLD era
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-ready", totalPay: dec("100.00") },
        { creatorId: "creator-no-account", totalPay: dec("75.00") },
      ],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready", country: "US" },
    ]);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt-ready", userId: "creator-ready", transferStatus: "PENDING" },
      {
        id: "pt-noacct",
        userId: "creator-no-account",
        transferStatus: "INELIGIBLE",
      },
    ]);

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Total stays Σ-gross ($100 only — the no-account creator is ineligible).
    expect(result).toEqual(
      expect.objectContaining({ totalFundingAmountCents: 10_000 }),
    );
    // The claim update sets ONLY totalAmountCents — NO breakdown columns written,
    // so the era discriminator (achFeeCents) stays NULL.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "funding-1",
          status: "PENDING",
          stripePaymentIntentId: null,
        },
        data: { totalAmountCents: 10_000 },
      }),
    );
    // The eligible creator's transfer stays NET ($100 − 0.8% ACH = 9920), NOT gross.
    expect(mockPrisma.payoutTransfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt-ready" },
        data: {
          transferStatus: "PENDING",
          amountCents: 9_920,
          failureReason: null,
        },
      }),
    );
  });

  it("Test 6b (D2 predicate, OLD era): reconciliation advances an OLD-era funding when the PI equals its Σ-gross total (predicate TRUE for the old-era PI/total pair)", async () => {
    // The OLD-era funding stored total = Σ-gross (10000). Its PI debited exactly
    // that, so fundingPaymentIntentMatches must return TRUE and funds advance.
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_000, // === the old Σ-gross total
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-1",
      },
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
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("Test 4 (NEW era, rounding + eligibility floor): odd-cent gross rounds half-up; a sub-$20 amount is INELIGIBLE and adds no fee", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-odd", totalPay: dec("100.01") }, // 10001¢
        { creatorId: "creator-sub", totalPay: dec("15.00") }, // 1500¢ < $20 min
      ],
    });
    // Both are READY US accounts; the $15 one is STILL ineligible (below the floor).
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-odd", country: "US" },
      { userId: "creator-sub", country: "US" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Only $100.01 is fundable. payout(10001)=roundHalfUp(25.0025)+25=50, so ACH base =
    // 10001 + 50 = 10051. I-7 FIXED POINT: ceil(10051*0.8%)=81, ceil(10132*0.8%)=82
    // (stable) → ACH 82; total = 10051 + 82 = 10133. The $15 creator is below the floor
    // → contributes 0 to creatorAmount + every fee line.
    expect(result).toEqual(
      expect.objectContaining({
        pendingTransferCount: 1,
        ineligibleTransferCount: 1,
        totalFundingAmountCents: 10_133,
      }),
    );
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorAmountCents: 10_001,
          achFeeCents: 82,
          payoutFeesCents: 50,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
        }),
      }),
    );
    const transferRows = mockPrisma.payoutTransfer.createMany.mock.calls[0][0].data;
    expect(transferRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "creator-odd",
          amountCents: 10_001,
          transferStatus: "PENDING",
        }),
        expect.objectContaining({
          userId: "creator-sub",
          amountCents: 1_500,
          transferStatus: "INELIGIBLE",
          failureReason: "Below $20 minimum payout threshold",
        }),
      ]),
    );
  });

  it("Test 7 (D2 predicate, NEW era): reconciliation ADVANCES when the PI equals the fee-inclusive total", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_130, // fee-inclusive
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_130, // === the fee-inclusive total
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-1",
      },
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
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("Test 7 (D2 predicate, NEW era): reconciliation REJECTS + HOLDS a PI equal to the bare Σgross (would-be false-match against the fee-inclusive total)", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_130, // fee-inclusive stored total
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    // A PI that only debited the bare Σgross (10000), NOT the fee-inclusive 10130 —
    // must be rejected as a mismatch (never advanced to FUNDS_AVAILABLE).
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-1",
      },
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

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_RECONCILIATION_DIVERGENCE" }),
    );
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("TOCTOU: prep stamps the sentinel provider on eligible creators' legacy Payment rows only", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null); // create path
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [
        { creatorId: "creator-ready", totalPay: dec("100.00") }, // eligible
        { creatorId: "creator-small", totalPay: dec("10.00") }, // below min → ineligible
      ],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });

    await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Only the eligible creator is locked; the ineligible one stays legacy-payable.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payCycleId: "cycle-1",
          creatorId: { in: ["creator-ready"] },
          status: { in: ["PENDING", "APPROVED"] },
          provider: null,
        }),
        data: { provider: "STRIPE_CONNECT" },
      }),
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
      { jobId: "stripe-connect-fund-cycle-1" },
    );
  });

  it("M3 (OLD era): re-close with PENDING funding recomputes the total + re-points the existing transfer at the NET (achFeeCents NULL discriminator)", async () => {
    // First close created funding for $100. Before the debit fired, the brand
    // bumped the creator's pay to $150 and re-closed. The PENDING funding must
    // be recomputed in place so the upcoming ACH debit + transfer match $150,
    // not the stale $100. achFeeCents is NULL → OLD era: NET transfers, Σ-gross
    // total, breakdown stays NULL (never retro-billed onto the new fee model).
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-ready", totalPay: dec("150.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    // Same creator set on re-close — one existing PENDING row for creator-ready.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt-ready", userId: "creator-ready", transferStatus: "PENDING" },
    ]);

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({
        payCycleFundingId: "funding-1",
        created: false,
        pendingTransferCount: 1,
        totalFundingAmountCents: 15_000,
      }),
    );
    // Never re-creates the funding or bulk-creates rows on a re-close.
    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.createMany).not.toHaveBeenCalled();
    // Same roster → no NEW row created.
    expect(mockPrisma.payoutTransfer.create).not.toHaveBeenCalled();
    // Funding total updated only while still PENDING.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "funding-1",
          status: "PENDING",
          stripePaymentIntentId: null,
        },
        data: { totalAmountCents: 15_000 },
      }),
    );
    // The existing PENDING row is re-pointed at the fresh net ($150 less 0.8%).
    expect(mockPrisma.payoutTransfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt-ready" },
        data: {
          transferStatus: "PENDING",
          amountCents: 14_880,
          failureReason: null,
        },
      }),
    );
    // Unchanged roster → no divergence alert.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("M3 (#118): re-close with a CHANGED creator set surgically creates the added row + cancels the dropped one", async () => {
    // First close had creator-old (PENDING). Re-close drops them and adds
    // creator-new — #118 surgically CREATES the new row and CANCELS the dropped
    // one (INELIGIBLE, 0¢) instead of merely alerting.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-new", totalPay: dec("100.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-new" },
    ]);
    // The existing PENDING row is for the OLD creator, now gone from the cycle.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt-old", userId: "creator-old", transferStatus: "PENDING" },
    ]);

    await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Newly-eligible creator gets a fresh PENDING row with the deterministic key.
    expect(mockPrisma.payoutTransfer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payCycleFundingId: "funding-1",
          payCycleId: "cycle-1",
          userId: "creator-new",
          amountCents: 9_920,
          transferStatus: "PENDING",
          idempotencyKey: "payout:cycle-1:creator-new",
        }),
      }),
    );
    // The dropped creator's stale PENDING row is cancelled so it can't transfer.
    expect(mockPrisma.payoutTransfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt-old" },
        data: {
          transferStatus: "INELIGIBLE",
          amountCents: 0,
          failureReason: "Creator no longer in pay cycle",
        },
      }),
    );
    // No more alert-only handling for a changed creator set on a PENDING funding.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("M3 (#118): re-close dropping ALL creators cancels every row + zeros the total (no stale PENDING survives)", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "PENDING" }],
    });
    // No positive entries remain on re-close.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([]);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt-1", userId: "creator-1", transferStatus: "PENDING" },
    ]);

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({ totalFundingAmountCents: 0 }),
    );
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { totalAmountCents: 0 } }),
    );
    // The orphaned PENDING row is flipped to INELIGIBLE so the transfer job
    // never fires it once funding flips to FUNDS_AVAILABLE (the audit hazard).
    expect(mockPrisma.payoutTransfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt-1" },
        data: expect.objectContaining({
          transferStatus: "INELIGIBLE",
          amountCents: 0,
        }),
      }),
    );
  });

  it("M3 (#118): a creator who becomes eligible has their INELIGIBLE row flipped to PENDING", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 0,
      achFeeCents: null,
      transfers: [{ transferStatus: "INELIGIBLE" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-1", totalPay: dec("100.00") }],
    });
    // Now READY (connected their account between closes).
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-1" },
    ]);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt-1", userId: "creator-1", transferStatus: "INELIGIBLE" },
    ]);

    await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(mockPrisma.payoutTransfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt-1" },
        data: {
          transferStatus: "PENDING",
          amountCents: 9_920,
          failureReason: null,
        },
      }),
    );
  });

  it("M3 (#118): a PENDING funding that already has a PaymentIntent is treated as past-PENDING (alerts, no row mutation)", async () => {
    // An ambiguous fund-job failure can reset status to PENDING while leaving the
    // PI attached — mutating rows then would diverge from the in-flight debit.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: "pi_1",
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-ready", totalPay: dec("150.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);

    await prepareStripeConnectPayoutsForCycle("cycle-1");

    // Falls to the past-PENDING divergence path — no surgical row mutation.
    expect(mockPrisma.payoutTransfer.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.update).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_RECONCILIATION_DIVERGENCE" }),
    );
  });

  it("M3 (#118): a re-close that races the funding lifecycle (guarded update matches 0 rows) alerts and mutates nothing", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PENDING",
      stripePaymentIntentId: null,
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-ready", totalPay: dec("150.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    // The guarded funding update matches 0 rows — the funding left PENDING (or a
    // PI attached) between our read and the write.
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 0 });

    await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_RECONCILIATION_DIVERGENCE",
        message: expect.stringContaining("raced the funding lifecycle"),
      }),
    );
    expect(mockPrisma.payoutTransfer.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.update).not.toHaveBeenCalled();
  });

  it("M3: re-close past PENDING records a divergence alert and leaves the debit alone", async () => {
    // The debit already fired (PAYMENT_PROCESSING). We must NOT silently pay a
    // stale amount, but also can't rewrite an in-flight debit — alert instead.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PAYMENT_PROCESSING",
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "PENDING" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-ready", totalPay: dec("150.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({
        payCycleFundingId: "funding-1",
        created: false,
        totalFundingAmountCents: 10_000,
      }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_RECONCILIATION_DIVERGENCE",
        context: expect.objectContaining({
          payCycleId: "cycle-1",
          debitedTotalCents: 10_000,
          recomputedTotalCents: 15_000,
        }),
      }),
    );
    // A past-PENDING re-close must not rewrite the in-flight debit total.
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { totalAmountCents: 15_000 } }),
    );
  });

  it("#3: past-PENDING re-close with a creator SWAP at an equal total still alerts (set change)", async () => {
    // Debit already in flight (PAYMENT_PROCESSING). A swap creator-OLD → creator-NEW
    // at the same gross total has totalChanged=false, but the set changed — a
    // total-only check would miss it and silently pay the wrong creator.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      status: "PAYMENT_PROCESSING",
      stripePaymentIntentId: "pi_1",
      totalAmountCents: 10_000,
      achFeeCents: null,
      transfers: [{ transferStatus: "TRANSFERRED" }],
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-NEW", totalPay: dec("100.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-NEW" },
    ]);
    // The existing paying row is for the OLD creator (same gross/net).
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { userId: "creator-OLD", amountCents: 9_920 },
    ]);

    await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_RECONCILIATION_DIVERGENCE",
        context: expect.objectContaining({ setChanged: true }),
      }),
    );
  });

  it("fund job creates the ACH PaymentIntent with the row idempotency key", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
    });
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      totalAmountCents: 10_000,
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

  it("F5(a) / Codex test 2: fund job with an unusable source flips FAILED and RELEASES the cycle to legacy (never a terminal strand)", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
    });
    // ACTIVE status but NO payment method → not debitable (the requires_payment_
    // method / missing-PM class). Must NOT land as FAILED + PENDING transfer +
    // sentinel-locked; it must recover to a legacy-payable state.
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: null,
      stripeMandateId: null,
    });
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runStripeConnectFundJob({ payCycleId: "cycle-1" });

    // No debit was attempted.
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
    // Funding flipped to FAILED — Codex B1: this flip is now co-committed inside
    // the release helper's $transaction (fromStatuses gates it), so the WHERE uses
    // status:{in:[...]} rather than a bare status equality.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "funding-1", status: { in: ["PENDING"] } },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    // RELEASE: PENDING transfers cancelled INELIGIBLE...
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { payCycleId: "cycle-1", transferStatus: "PENDING" },
        data: expect.objectContaining({ transferStatus: "INELIGIBLE" }),
      }),
    );
    // ...and sentinel-locked Payments unlocked back to the legacy lane.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          payCycleId: "cycle-1",
          provider: "STRIPE_CONNECT",
          status: { in: ["PENDING", "APPROVED"] },
        },
        data: { provider: null },
      }),
    );
    // ...and an operator alert names the released cycle.
    const releasedAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_RELEASED",
    );
    expect(releasedAlerts).toHaveLength(1);
    expect(releasedAlerts[0][0]).toEqual(
      expect.objectContaining({ entityType: "payCycle", entityId: "cycle-1" }),
    );
    // Codex B1: the whole release (funding→FAILED + cancel + unlock) ran inside one
    // $transaction — all-or-nothing, no split-brain if it crashes mid-release.
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });

  it("Codex B1: the release is ATOMIC — a guarded FAILED-flip that matches 0 rows cancels NO transfers, unlocks NO Payments, emits no release alert", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
    });
    // Unusable source → release path. But a concurrent worker already advanced the
    // funding past PENDING, so the guarded FAILED flip inside the tx matches 0 rows.
    // The transfer-cancel + Payment-unlock MUST NOT run — they are co-committed and
    // gated on that flip. Mutation-smoke: move the cancel/unlock outside the flip
    // guard (or make it unconditional) and this goes RED.
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: null,
      stripeMandateId: null,
    });
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 5 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 5 });

    await runStripeConnectFundJob({ payCycleId: "cycle-1" });

    expect(mockPrisma.$transaction).toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "INELIGIBLE" }),
      }),
    );
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { provider: null } }),
    );
    const releasedAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_RELEASED",
    );
    expect(releasedAlerts).toHaveLength(0);
  });

  it("Q1: fund job debits the re-read (re-closed) total, not the stale pre-claim amount", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 10_000, // stale pre-claim read
      idempotencyKey: "funding:cycle-1",
    });
    // A re-close bumped the total to $150 before the claim landed.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      totalAmountCents: 15_000,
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

    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 15_000 }),
      { idempotencyKey: "funding:cycle-1" },
    );
  });

  it("#4: a fund-job create that throws does NOT reset funding to PENDING — it alerts + leaves PAYMENT_PROCESSING", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
    });
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      totalAmountCents: 10_000,
    });
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: "pm_bank",
      stripeMandateId: "mandate_1",
    });
    mockStripe.paymentIntents.create.mockRejectedValue(
      new Error("network drop after create"),
    );

    await expect(
      runStripeConnectFundJob({ payCycleId: "cycle-1" }),
    ).rejects.toThrow(/network drop/);

    // Must NOT reset PAYMENT_PROCESSING back to PENDING.
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "PENDING" } }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_RECONCILIATION_DIVERGENCE" }),
    );
  });

  it("#2: a 0-total funding that a re-close made positive does NOT release unfunded — it falls through to debit", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 0, // stale zero read
      idempotencyKey: "funding:cycle-1",
    });
    // The guarded zero-release matches 0 rows (a re-close made the total
    // positive); later updateMany calls (claim, post-PI) use the {count:1} default.
    mockPrisma.payCycleFunding.updateMany.mockResolvedValueOnce({ count: 0 });
    // Post-claim re-read sees the new positive total.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      totalAmountCents: 15_000,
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

    // A real debit was created for the new total — NOT released unfunded.
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 15_000 }),
      { idempotencyKey: "funding:cycle-1" },
    );
  });

  // ── M-4 [run-7 #5]: symmetric CONNECT route assert at the ACH-debit boundary ─
  it("M-4 [run-7 #5]: the fund job REFUSES to debit a cycle whose durable payoutRoute is not CONNECT (fail-closed, symmetric to the Wise K-2 guard) — no PaymentIntent, no claim, alert, skipped", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
      // A PayCycleFunding row exists but the cycle is (impossibly, by construction) routed
      // WISE_BATCH — a future-refactor mis-route. The ACH debit must NOT fire.
      payCycle: { payoutRoute: "WISE_BATCH", status: "CLOSED" },
    });
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: "pm_bank",
      stripeMandateId: "mandate_1",
    });

    const res = await runStripeConnectFundJob({ payCycleId: "cycle-1" });

    // No ACH debit was fired.
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
    // The funding was NOT claimed PENDING→PAYMENT_PROCESSING (the guard returns before the claim).
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalled();
    expect(res).toEqual({ scanned: 1, updated: 0, skipped: 1 });
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { payoutRoute?: unknown } }).context?.payoutRoute ===
          "WISE_BATCH",
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({ entityType: "payCycle", entityId: "cycle-1" }),
    );
  });

  it("M-4 [run-7 #5]: a NULL durable route (legacy pre-payoutRoute cycle) also fails closed at the fund-job debit boundary — no debit", async () => {
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-1",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
      payCycle: { payoutRoute: null, status: "CLOSED" },
    });
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: "pm_bank",
      stripeMandateId: "mandate_1",
    });

    const res = await runStripeConnectFundJob({ payCycleId: "cycle-1" });

    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
    expect(res).toEqual({ scanned: 1, updated: 0, skipped: 1 });
  });

  it("settle-wait reconciliation does not advance until the balance transaction is available", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: { kind: "pay_cycle_funding", payCycleId: "cycle-1" },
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
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: { kind: "pay_cycle_funding", payCycleId: "cycle-1" },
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

  it("#5: reconciliation HOLDS + alerts when the funding PaymentIntent amount doesn't match the funding total", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    // Succeeded + funds available, but the PI debited only HALF the funding total
    // (a stale/duplicate/wrong PI attached). Must NOT release funds.
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 5_000,
      metadata: { kind: "pay_cycle_funding", payCycleId: "cycle-1" },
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

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_RECONCILIATION_DIVERGENCE" }),
    );
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("#5: reconciliation HOLDS + alerts when the PI brandId metadata doesn't match the funding", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    // Right amount + payCycle, but a DIFFERENT brand on the PI metadata.
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-OTHER",
      },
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

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_RECONCILIATION_DIVERGENCE" }),
    );
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("Codex C2: reconciliation FAILED branch does NOT fail/release on a MIS-ATTACHED PI (mirrors the succeeded-branch guard)", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    // The attached PI is CANCELED but its metadata names a DIFFERENT pay cycle — a
    // mis-attached/stale PI. The FAILED branch must NOT flip THIS funding to FAILED
    // and release it to legacy on a foreign PI's status (would false-fail + risk a
    // legacy double-pay of a cycle whose real debit is fine). Guard → alert + hold.
    // Mutation-smoke: delete the fundingPaymentIntentMatches check in the FAILED
    // branch and this goes RED (it would flip→FAILED and emit a release alert).
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "canceled",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-OTHER",
        brandId: "brand-1",
      },
    });

    await runStripeConnectFundingReconciliation();

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "STRIPE_RECONCILIATION_DIVERGENCE" }),
    );
    // NOT failed, NOT released.
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    const releasedAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_RELEASED",
    );
    expect(releasedAlerts).toHaveLength(0);
  });

  it("Codex C2/B1: reconciliation FAILED branch on a MATCHING canceled PI atomically flips→FAILED and releases the cycle to legacy", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-1",
          payCycleId: "cycle-1",
          brandId: "brand-1",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_1",
          status: "PAYMENT_PROCESSING",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "canceled",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-1",
      },
    });
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runStripeConnectFundingReconciliation();

    // funding→FAILED is co-committed inside the atomic release helper (B1); the
    // fromStatuses gate is the WHERE.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "funding-1",
          status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] },
        },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    // Cycle released to the legacy lane.
    const releasedAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_RELEASED",
    );
    expect(releasedAlerts).toHaveLength(1);
  });

  it("M2: reconciler backfills an orphaned PAYMENT_PROCESSING row with a null PaymentIntent id", async () => {
    // A crash between paymentIntents.create and writing stripePaymentIntentId
    // leaves the row PAYMENT_PROCESSING with a null PI id — invisible to both
    // the fund job and the main reconciler scan. The backfill pre-pass finds the
    // PI via metadata search and attaches it so the row re-enters reconciliation.
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: { where?: { stripePaymentIntentId?: unknown } }) =>
        args?.where?.stripePaymentIntentId === null
          ? [{ id: "funding-orphan", payCycleId: "cycle-1" }]
          : [],
    );
    mockStripe.paymentIntents.search.mockResolvedValue({
      data: [{ id: "pi_found", created: 100 }],
    });

    const result = await runStripeConnectFundingReconciliation();

    expect(mockStripe.paymentIntents.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.stringContaining("cycle-1"),
      }),
    );
    // The PI id is attached only while the row is STILL the orphan we read
    // (status PAYMENT_PROCESSING + null id), so a concurrent webhook can't be
    // clobbered.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "funding-orphan",
          status: "PAYMENT_PROCESSING",
          stripePaymentIntentId: null,
        },
        data: { stripePaymentIntentId: "pi_found" },
      }),
    );
    expect(result.updated).toBeGreaterThanOrEqual(1);
  });

  it("F3 / Codex tests 4+5: reconciliation rediscovers a PENDING funding orphaned by a skipped/failed enqueue and funds it exactly once", async () => {
    // A committed PENDING funding whose fund job was never queued — the enqueue
    // returned silently while OFF, or a Redis/BullMQ enqueue simply failed. Neither
    // the settle-wait scan (stripePaymentIntentId != null) nor the strand sweep
    // (funding:null) ever sees it; only this durable discovery does. It must be
    // claimed + debited EXACTLY once (the fund job's atomic claim guarantees it).
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: { where?: { status?: unknown; stripePaymentIntentId?: unknown } }) =>
        args?.where?.status === "PENDING" &&
        args?.where?.stripePaymentIntentId === null
          ? [{ id: "funding-orphan" }]
          : [],
    );
    mockPrisma.payCycleFunding.findFirst.mockResolvedValue({
      id: "funding-orphan",
      payCycleId: "cycle-1",
      brandId: "brand-1",
      // M-4: the fund job now fail-closed-asserts the cycle's durable route + status.
      payCycle: { payoutRoute: "CONNECT", status: "CLOSED" },
      totalAmountCents: 10_000,
      idempotencyKey: "funding:cycle-1",
    });
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      totalAmountCents: 10_000,
    });
    mockPrisma.brandFundingSource.findUnique.mockResolvedValue({
      status: "ACTIVE",
      stripeCustomerId: "cus_brand",
      stripePaymentMethodId: "pm_bank",
      stripeMandateId: "mandate_1",
    });
    mockStripe.paymentIntents.create.mockResolvedValue({
      id: "pi_orphan",
      status: "processing",
    });

    await runStripeConnectFundingReconciliation();

    expect(mockStripe.paymentIntents.create).toHaveBeenCalledTimes(1);
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 10_000,
        metadata: expect.objectContaining({ payCycleId: "cycle-1" }),
      }),
      { idempotencyKey: "funding:cycle-1" },
    );
  });

  it("Codex C1: with the kill switch OFF, an orphaned PENDING funding is DETECTED + ALERTED (STRAND_DETECTED) but NOT auto-healed (no debit)", async () => {
    // The whole reconciler used to sit behind the enabled() gate, so an orphaned
    // PENDING funding (committed, never enqueued) while Connect was OFF silently
    // stranded forever with no signal. Detection must run REGARDLESS of the toggle;
    // OFF = alert-only (never initiate a debit). Mutation-smoke: put the detection
    // back behind the enabled() gate and this goes RED (no alert emitted).
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: {
        where?: { status?: unknown; stripePaymentIntentId?: unknown };
      }) =>
        args?.where?.status === "PENDING" &&
        args?.where?.stripePaymentIntentId === null
          ? [{ id: "funding-orphan", payCycleId: "cycle-1" }]
          : [],
    );

    const result = await runStripeConnectFundingReconciliation();

    // Detected + alerted, entity-scoped to the stranded cycle.
    const strandAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_STRAND_DETECTED",
    );
    expect(strandAlerts).toHaveLength(1);
    expect(strandAlerts[0][0]).toEqual(
      expect.objectContaining({ entityType: "payCycle", entityId: "cycle-1" }),
    );
    // NOT healed while OFF: no debit initiated at all.
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
    expect(mockStripe.paymentIntents.retrieve).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ scanned: 1, updated: 0, skipped: 1 }),
    );
  });

  it("Codex test 3 / D3: with the kill switch OFF, held PAYMENT_PROCESSING/PAYMENT_SUCCEEDED fundings alert per-row and are NEVER advanced", async () => {
    // D3: while OFF, the reconciler also scans PAYMENT_PROCESSING/PAYMENT_SUCCEEDED
    // rows with a live PaymentIntent (ACH debit already in flight) and alerts each
    // instead of silently freezing with no signal. It must NOT retrieve/advance
    // them (money-state machine stays frozen while OFF).
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: {
        where?: { status?: unknown; stripePaymentIntentId?: unknown };
      }) => {
        const status = args?.where?.status;
        const isHeldQuery =
          status !== null &&
          typeof status === "object" &&
          "in" in (status as object);
        return isHeldQuery
          ? [
              { id: "funding-held-1", payCycleId: "cycle-held-1", status: "PAYMENT_PROCESSING" },
              { id: "funding-held-2", payCycleId: "cycle-held-2", status: "PAYMENT_SUCCEEDED" },
            ]
          : [];
      },
    );

    const result = await runStripeConnectFundingReconciliation();

    expect(result).toEqual({ scanned: 2, updated: 0, skipped: 2 });
    const heldAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_STRAND_DETECTED",
    );
    expect(heldAlerts).toHaveLength(2);
    expect(
      heldAlerts.map((c) => (c[0] as { entityId?: string }).entityId).sort(),
    ).toEqual(["cycle-held-1", "cycle-held-2"]);
    expect(heldAlerts.every((c) => (c[0] as { severity?: string }).severity === "WARN")).toBe(
      true,
    );
    // No money initiation of any kind: no PI retrieve/create, no funding advance.
    expect(mockStripe.paymentIntents.retrieve).not.toHaveBeenCalled();
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalled();
  });

  it("transfer job only processes rows whose funding is already FUNDS_AVAILABLE", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).not.toHaveBeenCalled();
  });

  it("Codex C3(b): after a pre-debit release the transfer job selects the cycle NOT AT ALL — its scan requires transferStatus PENDING AND funding FUNDS_AVAILABLE", async () => {
    // A released cycle's transfer is INELIGIBLE with funding FAILED, so it can never
    // be paid via Connect after the cycle was handed to the legacy lane. The job's
    // selection is the guard: it pulls ONLY transferStatus=PENDING rows whose funding
    // is FUNDS_AVAILABLE. Assert the WHERE carries BOTH predicates — mutation-smoke:
    // drop `funding: { status: FUNDS_AVAILABLE }` (or the PENDING filter) from the
    // source scan and this assertion goes RED, because a released row would surface.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);

    await runStripeConnectTransferJob();

    expect(mockPrisma.payoutTransfer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: "PENDING",
          funding: { status: "FUNDS_AVAILABLE" },
        }),
      }),
    );
    expect(mockCreateTransfer).not.toHaveBeenCalled();
  });

  // ── #1: alert on the silent money-strand ────────────────────────────────
  function pendingScan(row: unknown) {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING" ? [row] : [],
    );
  }

  it("#1: a funded creator whose account is not READY at transfer time is flipped INELIGIBLE AND alerts once", async () => {
    pendingScan({
      id: "pt_strand",
      payCycleId: "cycle-9",
      payCycleFundingId: "funding-9",
      userId: "creator-9",
      amountCents: 7_500,
      idempotencyKey: "payout:cycle-9:creator-9",
      funding: { payCycleId: "cycle-9" },
      user: {
        connectedPayoutAccount: {
          stripeAccountId: "acct_9",
          status: "PENDING", // NOT READY → strand
          payoutsEnabled: false,
          transfersActive: false,
        },
      },
    });

    await runStripeConnectTransferJob();

    // No transfer fires, the row is flipped to INELIGIBLE...
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_strand", transferStatus: "PENDING" },
        data: expect.objectContaining({ transferStatus: "INELIGIBLE" }),
      }),
    );
    // ...and EXACTLY ONE alert is recorded with the new code + full context.
    const ineligibleAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code?: string }).code === "STRIPE_PAYOUT_ACCOUNT_INELIGIBLE",
    );
    expect(ineligibleAlerts).toHaveLength(1);
    expect(ineligibleAlerts[0][0]).toEqual(
      expect.objectContaining({
        severity: "ERROR",
        code: "STRIPE_PAYOUT_ACCOUNT_INELIGIBLE",
        entityType: "payoutTransfer",
        entityId: "pt_strand",
        context: expect.objectContaining({
          payCycleId: "cycle-9",
          fundingId: "funding-9",
          creatorId: "creator-9",
          amountCents: 7_500,
        }),
      }),
    );
  });

  it("#1: a funded creator whose transfer is zero after fees is flipped INELIGIBLE AND alerts once (distinct code)", async () => {
    pendingScan({
      id: "pt_zero",
      payCycleId: "cycle-8",
      payCycleFundingId: "funding-8",
      userId: "creator-8",
      amountCents: 0, // zero after fees → strand
      idempotencyKey: "payout:cycle-8:creator-8",
      funding: { payCycleId: "cycle-8" },
      user: {
        connectedPayoutAccount: {
          stripeAccountId: "acct_8",
          status: "READY",
          payoutsEnabled: true,
          transfersActive: true,
        },
      },
    });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).not.toHaveBeenCalled();
    const zeroAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code?: string }).code === "STRIPE_PAYOUT_ZERO_AMOUNT",
    );
    expect(zeroAlerts).toHaveLength(1);
    expect(zeroAlerts[0][0]).toEqual(
      expect.objectContaining({
        code: "STRIPE_PAYOUT_ZERO_AMOUNT",
        entityId: "pt_zero",
        context: expect.objectContaining({
          payCycleId: "cycle-8",
          fundingId: "funding-8",
          creatorId: "creator-8",
          amountCents: 0,
        }),
      }),
    );
  });

  it("#1: no alert fires when the flip loses the race (updateMany count 0)", async () => {
    // Another worker already claimed the row — our conditional updateMany
    // reports count 0, so we must NOT alert (no strand happened here).
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    pendingScan({
      id: "pt_race",
      payCycleId: "cycle-7",
      payCycleFundingId: "funding-7",
      userId: "creator-7",
      amountCents: 5_000,
      idempotencyKey: "payout:cycle-7:creator-7",
      funding: { payCycleId: "cycle-7" },
      user: {
        connectedPayoutAccount: {
          stripeAccountId: "acct_7",
          status: "RESTRICTED",
          payoutsEnabled: false,
          transfersActive: false,
        },
      },
    });

    await runStripeConnectTransferJob();

    const strandAlerts = mockRecordAlert.mock.calls.filter((c) =>
      String((c[0] as { code?: string }).code).startsWith("STRIPE_PAYOUT_"),
    );
    expect(strandAlerts).toHaveLength(0);
  });

  it("transfer job claims PENDING before Stripe, then stores stripeTransferId before status advance", async () => {
    // where-aware: the #6 recovery query (transferStatus PROCESSING) sees no
    // stalled rows; the main scan (PENDING) sees the one row to pay.
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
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
            ]
          : [],
    );
    // D4: a FRESH accounts.retrieve confirms READY immediately before the claim —
    // the DB mirror alone (already READY above) is no longer sufficient.
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_1",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    // F3: the transfer job re-reads funding status FRESH before the send — available.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });

    await runStripeConnectTransferJob();

    expect(mockStripe.accounts.retrieve).toHaveBeenCalledWith("acct_1");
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

  // ── N-2 [run-8 #4]: extend the M-4 CONNECT+CLOSED assert to the TRANSFER execution boundary ──
  // A send-ready PENDING row (READY account, funding FUNDS_AVAILABLE at both the claim and the
  // final under-lock re-read) — so the ONLY thing that can stop the send is the N-2 route/status
  // assert. Each negative test overrides ONLY payCycle.findUnique to a bad route/status.
  function armSendReadyRowN2() {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
              {
                id: "pt_n2",
                payCycleId: "cycle-n2",
                payCycleFundingId: "funding-n2",
                userId: "creator-n2",
                amountCents: 9_920,
                idempotencyKey: "payout:cycle-n2:creator-n2",
                funding: { payCycleId: "cycle-n2" },
                user: {
                  connectedPayoutAccount: {
                    stripeAccountId: "acct_n2",
                    status: "READY",
                    payoutsEnabled: true,
                    transfersActive: true,
                  },
                },
              },
            ]
          : [],
    );
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_n2",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_SEND" });
  }

  function expectN2HeldFailedNoSend() {
    // ZERO transfer fired. On the PRE-N-2 code (no route assert) createTransfer WOULD fire for a
    // Wise/null-route/reopened cycle — so this assertion FAILS on the old code.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    // The durably-claimed row is terminalized FAILED (never sent, never reset PROCESSING→PENDING).
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_n2", transferStatus: "PROCESSING", stripeTransferId: null },
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
    // The invariant violation is surfaced for manual reconciliation.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { routeMismatch?: boolean } }).context
          ?.routeMismatch === true,
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt_n2",
      }),
    );
  }

  it("N-2 [run-8 #4]: a transfer whose cycle route is WISE_BATCH (not CONNECT) at the execution boundary is HELD (FAILED) + alert, ZERO Stripe transfer", async () => {
    armSendReadyRowN2();
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "WISE_BATCH",
      status: "CLOSED",
    });

    await runStripeConnectTransferJob();

    expectN2HeldFailedNoSend();
  });

  it("N-2 [run-8 #4]: a transfer whose cycle is not CLOSED (reopened) is HELD (FAILED) + alert, ZERO Stripe transfer", async () => {
    armSendReadyRowN2();
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "CONNECT",
      status: "OPEN",
    });

    await runStripeConnectTransferJob();

    expectN2HeldFailedNoSend();
  });

  it("N-2 [run-8 #4]: a transfer whose cycle route is NULL (legacy) at the execution boundary is HELD (FAILED) + alert, ZERO Stripe transfer", async () => {
    armSendReadyRowN2();
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: null,
      status: "CLOSED",
    });

    await runStripeConnectTransferJob();

    expectN2HeldFailedNoSend();
  });

  it("N-2 [run-8 #4]: a correct CONNECT+CLOSED cycle sends normally (the assert is transparent to a legitimate transfer)", async () => {
    armSendReadyRowN2();
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "CONNECT",
      status: "CLOSED",
    });
    mockCreateTransfer.mockResolvedValue({ id: "tr_n2_ok" });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 9_920,
        destinationAccountId: "acct_n2",
        idempotencyKey: "payout:cycle-n2:creator-n2",
      }),
    );
    // NOT terminalized FAILED on the happy path.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
  });

  // ── Codex test 1 / D1: classify createTransfer failures ─────────────────
  function pendingRow(id: string) {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
              {
                id,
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
            ]
          : [],
    );
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_1",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    // F3: the transfer job now re-reads the funding status FRESH immediately before
    // the send and skips anything not FUNDS_AVAILABLE. For a normal transferable row
    // the funding IS available.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
  }

  it("Codex test 1(a): an INDETERMINATE createTransfer failure holds PROCESSING (no PENDING reset) and alerts the divergence", async () => {
    pendingRow("pt_indet");
    // A plain Error (no .type) is Stripe's connection/5xx/timeout/unknown class —
    // classifyStripeTransferCreateError treats it as INDETERMINATE.
    mockCreateTransfer.mockRejectedValue(new Error("socket hang up"));

    await expect(runStripeConnectTransferJob()).rejects.toThrow(
      "socket hang up",
    );

    // Exactly ONE transfer attempt this tick — no blind retry.
    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    // NEVER reset to PENDING for an indeterminate result — that is the
    // double-transfer path (mutation-smoke: flip the classify branch and this
    // call appears → RED).
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_indet", transferStatus: "PROCESSING", stripeTransferId: null },
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // Only failureReason is written; transferStatus stays PROCESSING (held).
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith({
      where: { id: "pt_indet", transferStatus: "PROCESSING", stripeTransferId: null },
      data: {
        failureReason: expect.stringContaining("socket hang up"),
      },
    });
    const divergenceAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE",
    );
    expect(divergenceAlerts).toHaveLength(1);
  });

  it("Codex test 1(b): a DEFINITE createTransfer rejection resets the row to PENDING for a fresh idempotency-keyed retry", async () => {
    pendingRow("pt_definite");
    // Stripe POSITIVELY rejected the request (400 invalid request) — definitely
    // never created.
    mockCreateTransfer.mockRejectedValue(
      Object.assign(new Error("destination account is not fully onboarded"), {
        type: "StripeInvalidRequestError",
      }),
    );

    await expect(runStripeConnectTransferJob()).rejects.toThrow(
      "destination account is not fully onboarded",
    );

    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith({
      where: { id: "pt_definite", transferStatus: "PROCESSING", stripeTransferId: null },
      data: {
        transferStatus: "PENDING",
        failureReason: "destination account is not fully onboarded",
      },
    });
    // A definite rejection does NOT fire the indeterminate-divergence alert.
    const divergenceAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE",
    );
    expect(divergenceAlerts).toHaveLength(0);
  });

  it("cross-border: a READY Canadian account is transferred to (USD), NOT flipped INELIGIBLE", async () => {
    // Seed a fully-onboarded Canadian creator account. The eligibility predicate
    // keys only on status/payoutsEnabled/transfersActive — never country/currency —
    // so a CA account must be paid exactly like a US one, and the transfer stays USD.
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
              {
                id: "pt_ca",
                payCycleId: "cycle-1",
                userId: "creator-ca",
                amountCents: 9_920,
                idempotencyKey: "payout:cycle-1:creator-ca",
                funding: { payCycleId: "cycle-1" },
                user: {
                  connectedPayoutAccount: {
                    stripeAccountId: "acct_ca",
                    country: "CA",
                    status: "READY",
                    payoutsEnabled: true,
                    transfersActive: true,
                  },
                },
              },
            ]
          : [],
    );
    // D4: the fresh accounts.retrieve must ALSO report READY for the CA account —
    // country is never part of the readiness gate.
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_ca",
      country: "CA",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    // F3: fresh funding re-read before the send — available.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
    mockCreateTransfer.mockResolvedValue({ id: "tr_ca" });

    await runStripeConnectTransferJob();

    expect(mockStripe.accounts.retrieve).toHaveBeenCalledWith("acct_ca");
    // The CA account is paid — a transfer is issued to its account id.
    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 9_920,
        destinationAccountId: "acct_ca",
        idempotencyKey: "payout:cycle-1:creator-ca",
      }),
    );
    // It is NEVER flipped INELIGIBLE for being non-US.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "INELIGIBLE" }),
      }),
    );
  });

  it("#6: recovers a stalled PROCESSING transfer by recording the EXISTING Stripe transfer (no re-issue)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_stuck",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    // Stripe DID create the transfer — found in the cycle's transfer_group.
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_existing",
          metadata: { payoutTransferId: "pt_stuck" },
          destination: "acct_1",
          amount: 9_920,
        },
      ],
    });

    await runStripeConnectTransferJob();

    // Records the existing transfer; NEVER re-issues (no double-pay).
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_stuck",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: expect.objectContaining({
          stripeTransferId: "tr_existing",
          transferStatus: "TRANSFERRED",
        }),
      }),
    );
  });

  it("O-3 (T3): stalled-transfer recovery matches a FULLY reversed transfer → records REVERSED/FAILED (NOT live) + a reversal alert", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_rev_recover",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    // Stripe created the transfer but it is now FULLY reversed (money came back).
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_reversed",
          metadata: { payoutTransferId: "pt_rev_recover" },
          destination: "acct_1",
          amount: 9_920,
          reversed: true,
          amount_reversed: 9_920,
        },
      ],
      has_more: false,
    });

    await runStripeConnectTransferJob();

    // NEVER adopts the reversed transfer as live TRANSFERRED/IN_TRANSIT.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "TRANSFERRED" }),
      }),
    );
    // Records the terminal REVERSED/FAILED bookkeeping instead.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_rev_recover",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: expect.objectContaining({
          stripeTransferId: "tr_reversed",
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
        }),
      }),
    );
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED",
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt_rev_recover",
        context: expect.objectContaining({ reversed: true }),
      }),
    );
  });

  it("O-3 (T3): stalled-transfer recovery matches a PARTIALLY reversed transfer → held OUT of settlement (REVERSED, distinct reason) + a divergence alert carrying the ACTUAL reversed amount, NOT adopted as clean live", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_partial_recover",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_partial",
          metadata: { payoutTransferId: "pt_partial_recover" },
          destination: "acct_1",
          amount: 9_920,
          reversed: false,
          amount_reversed: 4_000,
        },
      ],
      has_more: false,
    });

    await runStripeConnectTransferJob();

    // NOT adopted as clean live.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "TRANSFERRED" }),
      }),
    );
    // Held out of settlement: REVERSED with the distinct partial-reversal reason.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_partial_recover",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
          failureReason: expect.stringContaining("PARTIALLY reversed"),
        }),
      }),
    );
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { partialReversal?: boolean } }).context
          ?.partialReversal === true,
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        context: expect.objectContaining({ amountReversedCents: 4_000 }),
      }),
    );
  });

  it("Q3 (test5-full): stalled-transfer recovery of a FULLY-reversed PROCESSING transfer terminalizes REVERSED/FAILED AND couples the sentinel Payment → FAILED atomically (shared helper) — reversal reason correct, alert fires (mutation-smoke c: a recovery direct-write bypassing terminalizeReversedTransfer drops the coupling → RED)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_q3full",
                userId: "creator-q3",
                payCycleId: "cycle-q3",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-q3", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_q3rev",
          metadata: { payoutTransferId: "pt_q3full" },
          destination: "acct_1",
          amount: 9_920,
          reversed: true,
          amount_reversed: 9_920,
        },
      ],
      has_more: false,
    });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runStripeConnectTransferJob();

    // Transfer terminalized REVERSED/FAILED (full-reversal reason)...
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_q3full", transferStatus: "PROCESSING", stripeTransferId: null },
        data: expect.objectContaining({
          stripeTransferId: "tr_q3rev",
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
          failureReason: "Stripe transfer reversed",
        }),
      }),
    );
    // ...AND the sentinel Payment coupled to FAILED in the SAME reversal tx. mutation-smoke c: a
    // recovery path that writes the transfer via a bare prisma.payoutTransfer.updateMany (bypassing
    // terminalizeReversedTransfer) never issues this coupling → RED.
    const coupling = mockPrisma.payment.updateMany.mock.calls.find(
      (c) =>
        (c[0] as { where?: { provider?: string; creatorId?: { in?: string[] } } }).where
          ?.provider === "STRIPE_CONNECT" &&
        ((c[0] as { where: { creatorId: { in: string[] } } }).where.creatorId.in ?? []).includes(
          "creator-q3",
        ),
    );
    expect(coupling).toBeDefined();
    expect((coupling![0] as { where: { payCycleId: { in: string[] } } }).where.payCycleId).toEqual({
      in: ["cycle-q3"],
    });
    expect((coupling![0] as { where: { status: { in: string[] } } }).where.status.in).toContain(
      "CONFIRMED",
    );
    expect(
      (coupling![0] as { data: { status?: string; confirmedAt?: unknown; failureReason?: string } })
        .data,
    ).toEqual(
      expect.objectContaining({
        status: "FAILED",
        confirmedAt: null,
        failureReason: "Stripe transfer reversed",
      }),
    );
    const alert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED",
    );
    expect(alert).toBeDefined();
  });

  it("Q3 (test5-partial): stalled-transfer recovery of a PARTIALLY-reversed PROCESSING transfer terminalizes REVERSED/FAILED (partial reason) AND couples the sentinel Payment → FAILED (shared helper), NOT adopted as clean live", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_q3part",
                userId: "creator-q3p",
                payCycleId: "cycle-q3p",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-q3p", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_q3part",
          metadata: { payoutTransferId: "pt_q3part" },
          destination: "acct_1",
          amount: 9_920,
          reversed: false,
          amount_reversed: 4_000,
        },
      ],
      has_more: false,
    });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runStripeConnectTransferJob();

    // Never adopted as clean live.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "TRANSFERRED" }),
      }),
    );
    // Transfer terminalized REVERSED/FAILED with the PARTIAL reason...
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_q3part", transferStatus: "PROCESSING", stripeTransferId: null },
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
          failureReason: expect.stringContaining("PARTIALLY reversed"),
        }),
      }),
    );
    // ...AND the sentinel Payment coupled to FAILED with the SAME partial reason.
    const coupling = mockPrisma.payment.updateMany.mock.calls.find(
      (c) =>
        (c[0] as { where?: { provider?: string; creatorId?: { in?: string[] } } }).where
          ?.provider === "STRIPE_CONNECT" &&
        ((c[0] as { where: { creatorId: { in: string[] } } }).where.creatorId.in ?? []).includes(
          "creator-q3p",
        ),
    );
    expect(coupling).toBeDefined();
    expect(
      (coupling![0] as { data: { status?: string; failureReason?: string } }).data.status,
    ).toBe("FAILED");
    expect(
      (coupling![0] as { data: { failureReason?: string } }).data.failureReason,
    ).toEqual(expect.stringContaining("PARTIALLY reversed"));
  });

  it("R1 (fix-round R, recovery FULL): a FULLY-reversed recovery whose guarded transfer CAS matches 0 rows (a concurrent webhook/newer payout already terminalized it) does NOT couple the sentinel Payment and does NOT fire a reversal alert (mutation-smoke a: remove the count===0 early-return in terminalizeReversedTransfer → the CONFIRMED sentinel is silently re-FAILED → RED)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_lostfull",
                userId: "creator-lost",
                payCycleId: "cycle-lost",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-lost", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_lostfull",
          metadata: { payoutTransferId: "pt_lostfull" },
          destination: "acct_1",
          amount: 9_920,
          reversed: true,
          amount_reversed: 9_920,
        },
      ],
      has_more: false,
    });
    // The guarded transfer CAS LOSES the race — 0 rows updated.
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    // If the coupling were (wrongly) still issued it would return a nonempty count; make that
    // observable so a regression can't hide behind a 0-count default.
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runStripeConnectTransferJob();

    // NO sentinel coupling to FAILED for the lost-race creator (the winner already owns the row).
    const coupling = mockPrisma.payment.updateMany.mock.calls.find(
      (c) =>
        (c[0] as { where?: { provider?: string; creatorId?: { in?: string[] } } }).where
          ?.provider === "STRIPE_CONNECT" &&
        ((c[0] as { where?: { creatorId?: { in?: string[] } } }).where?.creatorId?.in ?? []).includes(
          "creator-lost",
        ),
    );
    expect(coupling).toBeUndefined();
    // And NO reversal alert for a terminalization this call did not perform.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { entityId?: string }).entityId === "pt_lostfull" &&
        ((c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED" ||
          (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE"),
    );
    expect(alert).toBeUndefined();
  });

  it("R1 (fix-round R, recovery PARTIAL): a PARTIALLY-reversed recovery whose guarded transfer CAS matches 0 rows does NOT couple the sentinel Payment and does NOT fire a divergence alert", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_lostpart",
                userId: "creator-lostp",
                payCycleId: "cycle-lostp",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-lostp", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_lostpart",
          metadata: { payoutTransferId: "pt_lostpart" },
          destination: "acct_1",
          amount: 9_920,
          reversed: false,
          amount_reversed: 4_000,
        },
      ],
      has_more: false,
    });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runStripeConnectTransferJob();

    const coupling = mockPrisma.payment.updateMany.mock.calls.find(
      (c) =>
        (c[0] as { where?: { provider?: string; creatorId?: { in?: string[] } } }).where
          ?.provider === "STRIPE_CONNECT" &&
        ((c[0] as { where?: { creatorId?: { in?: string[] } } }).where?.creatorId?.in ?? []).includes(
          "creator-lostp",
        ),
    );
    expect(coupling).toBeUndefined();
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { entityId?: string }).entityId === "pt_lostpart" &&
        (c[0] as { context?: { partialReversal?: boolean } }).context?.partialReversal === true,
    );
    expect(alert).toBeUndefined();
  });

  it("N-3 [run-8 #5]: a COMPLETE scan with NO match STAYS PROCESSING (never requeued on a negative list-search) + alerts", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_stuck",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    // A single page, has_more absent/false → the scan is COMPLETE with no matching transfer.
    // N-3: a negative list-search — even a complete one — is NOT authoritative proof "no
    // transfer created" (Stripe search can transiently omit a just-created transfer), so the
    // row must NOT be requeued (an expired-idempotency-key re-issue could double-pay).
    mockStripe.transfers.list.mockResolvedValue({ data: [], has_more: false });

    await runStripeConnectTransferJob();

    // NEVER reset PROCESSING→PENDING on a negative list-search.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // No re-send.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    // The row is HELD PROCESSING with an annotation (failureReason only — status untouched).
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_stuck",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: { failureReason: expect.stringContaining("HELD in PROCESSING") },
      }),
    );
    // The complete-but-non-authoritative scan is surfaced for manual reconciliation.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { scanComplete?: boolean; requeued?: boolean } })
          .context?.scanComplete === true,
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt_stuck",
        context: expect.objectContaining({ scanComplete: true, requeued: false }),
      }),
    );
  });

  // ── N-3 supersedes the L-3 requeue-strand path: there is NO requeue on a negative
  //    list-search anymore, so a REFUNDED/DISPUTED funding can never be silently re-stranded
  //    PENDING — the row is HELD in PROCESSING + alerted regardless of funding status. ─────────
  it("N-3 (ex-L-3): a stalled row whose funding is REFUNDED STAYS PROCESSING (never requeued) + alerts", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_strand",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "REFUNDED" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({ data: [], has_more: false }); // none found

    await runStripeConnectTransferJob();

    // No re-send, and NEVER a requeue to PENDING (N-3: negative list-search is not authoritative).
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // The row is HELD PROCESSING (annotation only) and the divergence is surfaced.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_strand",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: { failureReason: expect.stringContaining("HELD in PROCESSING") },
      }),
    );
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { scanComplete?: boolean } }).context
          ?.scanComplete === true,
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt_strand",
        context: expect.objectContaining({
          scanComplete: true,
          requeued: false,
          fundingStatus: "REFUNDED",
        }),
      }),
    );
  });

  it("N-3 (ex-L-3): a stalled row whose funding is FUNDS_AVAILABLE ALSO STAYS PROCESSING on a negative complete scan (no requeue)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_normal",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    mockStripe.transfers.list.mockResolvedValue({ data: [], has_more: false });

    await runStripeConnectTransferJob();

    // N-3: even a FUNDS_AVAILABLE row (the pre-N-3 "normal crash recovery" requeue case) is now
    // HELD, not requeued — a complete negative list-search is not authoritative proof of no send.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_normal",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: { failureReason: expect.stringContaining("HELD in PROCESSING") },
      }),
    );
  });

  // ── M-2 [run-7 #6]: an INCOMPLETE recovery scan must NOT requeue ─────────────
  it("M-2 [run-7 #6]: a stalled row whose account has >2000 transfers and NO match within the 20-page cap (has_more STILL true) STAYS PROCESSING (NOT requeued) + alerts", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_huge",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    // Every page returns a NON-matching transfer AND has_more:true → the scan never completes
    // within the 20-page cap (a >2000-transfer cycle).
    mockStripe.transfers.list.mockResolvedValue({
      data: [{ id: "tr_other", destination: "acct_OTHER", amount: 1, metadata: {} }],
      has_more: true,
    });

    await runStripeConnectTransferJob();

    // The scan hit the 20-page cap (never authoritatively "not found").
    expect(mockStripe.transfers.list).toHaveBeenCalledTimes(20);
    // NEVER reset PROCESSING→PENDING — an expired-idempotency-key re-issue could double-pay.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // No re-send.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    // The incomplete scan is surfaced for manual reconciliation.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { scanIncomplete?: boolean } }).context
          ?.scanIncomplete === true,
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt_huge",
      }),
    );
  });

  it("N-3 [run-8 #5] (was M-2 complete-scan requeue): a COMPLETE scan with NO match STAYS PROCESSING (NOT requeued) and emits the complete-scan divergence alert (not the incomplete-scan one)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_complete",
                payCycleId: "cycle-1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-1", status: "FUNDS_AVAILABLE" },
                user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
              },
            ]
          : [],
    );
    // A single page, has_more:false, no matching transfer → the scan is COMPLETE. Pre-N-3 this
    // authoritatively concluded "no transfer created" and requeued; N-3 forbids that (Stripe
    // search can transiently omit a just-created transfer → an idempotency-key re-issue could
    // double-pay), so the row is HELD instead.
    mockStripe.transfers.list.mockResolvedValue({ data: [], has_more: false });

    await runStripeConnectTransferJob();

    // NEVER requeue on a negative list-search, even a complete one.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // Held in PROCESSING with an annotation.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_complete",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: { failureReason: expect.stringContaining("HELD in PROCESSING") },
      }),
    );
    // The complete-scan divergence alert fires (scanComplete:true) — NOT the incomplete one.
    const completeAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { context?: { scanComplete?: boolean } }).context
          ?.scanComplete === true,
    );
    expect(completeAlert).toBeDefined();
    const incompleteAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { context?: { scanIncomplete?: boolean } }).context
          ?.scanIncomplete === true,
    );
    expect(incompleteAlert).toBeUndefined();
  });

  it("F-P1/F-P3: payout.paid batches the flip (monotonic guard + persisted payout provenance) and confirms the sentinel Payment in ONE bounded tx", async () => {
    // D7: correlate to THIS payout's batch via balanceTransactions.list.
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_1" }],
      has_more: false,
    });
    // O-1: the fresh retrieve carries the payout's Stripe `created` (freshness key persisted below).
    mockStripe.payouts.retrieve.mockResolvedValue({
      id: "po_1",
      status: "paid",
      created: 1_700_000_000,
    });
    // F-P3: the settled re-read (rows now bearing THIS payout's PAID stamp) drives the batched
    // sentinel confirm — the whole payout batch is one creator/account.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", userId: "creator-1" },
    ]);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_1", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    expect(mockStripe.balanceTransactions.list).toHaveBeenCalledWith(
      expect.objectContaining({ payout: "po_1", limit: 100 }),
      { stripeAccount: "acct_1" },
    );
    // F-P1: the flip is the direction-aware CAS (NOT the old direction-blind
    // `payoutStatus: { not: "PAID" }`) and PERSISTS the payout provenance.
    const flip = mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "PAID",
    );
    expect(flip).toBeDefined();
    const flipWhere = (flip![0] as { where: Record<string, unknown> }).where;
    expect(flipWhere.transferStatus).toBe("TRANSFERRED");
    expect(flipWhere.stripeTransferId).toEqual({ in: ["tr_1"] });
    expect(flipWhere.user).toEqual({
      connectedPayoutAccount: { stripeAccountId: "acct_1" },
    });
    // Direction-aware: the guard is an OR (non-terminal | newer-different-payout), NOT `not:PAID`.
    expect(Array.isArray(flipWhere.OR)).toBe(true);
    expect(flipWhere.payoutStatus).toBeUndefined();
    expect((flip![0] as { data: Record<string, unknown> }).data).toEqual(
      expect.objectContaining({
        payoutStatus: "PAID",
        stripePayoutId: "po_1",
        eventCreated: 1_700_000_000,
        failureReason: null,
        payoutStatusUpdatedAt: expect.any(Date),
      }),
    );
    // F-P3: ONE batched sentinel confirm keyed by creator + settled cycle ids (no per-row loop).
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          payCycleId: { in: ["cycle-1"] },
          creatorId: { in: ["creator-1"] },
          provider: "STRIPE_CONNECT",
          status: { in: ["PENDING", "APPROVED", "SENT"] },
        },
        data: expect.objectContaining({ status: "CONFIRMED" }),
      }),
    );
    // F-P3: the settlement runs in a bounded interactive tx (explicit {timeout, maxWait}).
    const txCall = mockPrisma.$transaction.mock.calls.find(
      (c) => typeof c[0] === "function",
    );
    expect(txCall).toBeDefined();
    expect(txCall![1]).toEqual(
      expect.objectContaining({ timeout: expect.any(Number), maxWait: expect.any(Number) }),
    );
    expect(result).toEqual({ count: 1 });
  });

  it("N-1 [run-8 #6]: a delayed payout.paid does NOT flip the sentinel Payment CONFIRMED for a REVERSED transfer — the settle query requires transferStatus=TRANSFERRED, so a reversed row (settling set empty) is never confirmed", async () => {
    // The payout batch correlates a transfer id...
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_rev" }],
      has_more: false,
    });
    // ...but the correlated PayoutTransfer is REVERSED (terminal, kept so by the N-1 terminal-CAS
    // in handlePayoutTransferEvent), so the settle query (transferWhere requires
    // transferStatus=TRANSFERRED) matches NOTHING — the settling set is empty.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_rev", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    // The sentinel Payment is NEVER flipped to CONFIRMED for the reversed transfer — the
    // reversal is not hidden behind a CONFIRMED sentinel.
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(result).toEqual({ count: 0 });
  });

  it("F-P1 brief#3: a FAILED payout COUPLES the sentinel Payment to FAILED in the same tx (creator returns to owed totals; confirmedAt cleared)", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_1" }],
      has_more: false,
    });
    // O-1: the handler re-retrieves the payout FRESH; return the failed status + reason.
    mockStripe.payouts.retrieve.mockResolvedValue({
      id: "po_bounced",
      status: "failed",
      failure_message: "account_closed",
      created: 1_700_000_100,
    });
    // The settled re-read (rows now bearing THIS payout's FAILED stamp) drives the coupling.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", userId: "creator-1" },
    ]);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_bounced", status: "failed", failure_message: "account_closed" } as never,
      "acct_1",
      "FAILED",
    );

    expect(result).toEqual({ count: 1 });
    // The transfer flip persists the payout provenance + failure reason.
    const flip = mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "FAILED",
    );
    expect(flip).toBeDefined();
    expect((flip![0] as { data: Record<string, unknown> }).data).toEqual(
      expect.objectContaining({
        payoutStatus: "FAILED",
        stripePayoutId: "po_bounced",
        eventCreated: 1_700_000_100,
        failureReason: "account_closed",
      }),
    );
    // brief#3 CHANGE (pending-owner-ratification): the sentinel is coupled CONFIRMED→FAILED — the
    // source set INCLUDES CONFIRMED (to catch a paid→failed bounce), confirmedAt is cleared, and
    // the failureReason is set, so the creator returns to owed totals instead of staying CONFIRMED
    // against bounced money. (Reverses the pre-P "FAILED not propagated" behaviour.)
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payCycleId: { in: ["cycle-1"] },
          creatorId: { in: ["creator-1"] },
          provider: "STRIPE_CONNECT",
          status: { in: ["PENDING", "APPROVED", "SENT", "CONFIRMED"] },
        }),
        data: { status: "FAILED", confirmedAt: null, failureReason: "account_closed" },
      }),
    );
  });

  it("Codex test 7: payout batch correlation — a batch containing only transfer A's id flips ONLY A", async () => {
    // The account has (in reality) more than one TRANSFERRED row, but THIS
    // payout's balance transactions source only transfer A — a second balance
    // txn with no transfer-shaped source must be filtered out, not just ignored.
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_a" }, { source: null }],
      has_more: false,
    });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", userId: "creator-a" },
    ]);

    await handleConnectedAccountPayoutEvent(
      { id: "po_batch", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    const call = mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "PAID",
    );
    expect(call).toBeDefined();
    expect((call![0] as { where: { stripeTransferId: unknown } }).where.stripeTransferId).toEqual({
      in: ["tr_a"],
    });
  });

  it("D7: a balanceTransactions.list failure does NOT flip the whole account — alerts + count 0", async () => {
    mockStripe.balanceTransactions.list.mockRejectedValue(new Error("stripe 500"));

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_err", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    expect(result).toEqual({ count: 0 });
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    const divergenceAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE",
    );
    expect(divergenceAlerts).toHaveLength(1);
  });

  it("F4: passive payout bookkeeping RUNS even when the toggle is OFF (kill switch gates initiation, not lifecycle)", async () => {
    // Codex F4: the kill switch stops NEW debits/transfers, NOT lifecycle updates
    // for money already in flight. A payout.failed that lands while OFF must still
    // be recorded — the webhook 200-acks it and Stripe never retries a 200. Gating
    // here would leave the creator recorded as paid and block the legacy fallback.
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    // D7: still needs a correlated batch — the correlation itself is not gated.
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_off" }],
      has_more: false,
    });
    // O-1: fresh retrieve returns the failed status (delivery-order-independent authority).
    // Q1: include `created` — the settlement now rejects a payout without it.
    mockStripe.payouts.retrieve.mockResolvedValue({
      id: "po_off",
      status: "failed",
      failure_message: "insufficient funds",
      created: 1_700_000_000,
    });

    const result = await handleConnectedAccountPayoutEvent(
      {
        id: "po_off",
        status: "failed",
        failure_message: "insufficient funds",
      } as never,
      "acct_1",
      "FAILED",
    );

    expect(result).toEqual({ count: 1 });
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: "TRANSFERRED",
          stripeTransferId: { in: ["tr_off"] },
          user: { connectedPayoutAccount: { stripeAccountId: "acct_1" } },
        }),
        data: expect.objectContaining({ payoutStatus: "FAILED" }),
      }),
    );
  });

  it("F4: still no-ops without a connected-account id (the only remaining structural guard)", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_x", status: "paid" } as never,
      undefined,
      "PAID",
    );
    expect(result).toEqual({ count: 0 });
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    // Structural guard fires BEFORE any Stripe correlation call.
    expect(mockStripe.balanceTransactions.list).not.toHaveBeenCalled();
  });

  // ── O-1: payout status is authoritative from a FRESH retrieve, not the event snapshot ──
  it("O-1 (T1): a DELAYED stale payout.paid whose payout has since FAILED does NOT confirm the sentinel — the fresh retrieve sees 'failed' and applies FAILED (delivery order is irrelevant)", async () => {
    // The webhook delivers payout.paid (snapshot says 'paid'), but Stripe has since transitioned
    // the payout to FAILED (paid → bank bounce). The handler must trust the CURRENT retrieved
    // status, never the stale snapshot — otherwise a delayed PAID overwrites an authoritative
    // FAILED, clears the reason, and confirms the sentinel.
    mockStripe.payouts.retrieve.mockResolvedValue({
      id: "po_race",
      status: "failed",
      failure_message: "account_closed",
      created: 1_700_000_200,
    });
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_race" }],
      has_more: false,
    });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    // The settled re-read returns the row now bearing the FAILED stamp → sentinel is FAILED.
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", userId: "creator-1" },
    ]);

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_race", status: "paid" } as never, // STALE snapshot
      "acct_1",
      "PAID", // event-type hint — must be overridden by the fresh retrieve
    );

    // FAILED bookkeeping applied (payoutStatus FAILED)...
    const failWrite = mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "FAILED",
    );
    expect(failWrite).toBeDefined();
    // ...via the F-P1 direction-aware CAS (an OR guard), NOT the old direction-blind `not:FAILED`.
    const failWhere = (failWrite![0] as { where: Record<string, unknown> }).where;
    expect(Array.isArray(failWhere.OR)).toBe(true);
    expect(failWhere.payoutStatus).toBeUndefined();
    // CRUCIALLY the sentinel Payment is NEVER confirmed — the failure is not hidden. Under brief#3
    // it is actively COUPLED to FAILED (not left CONFIRMED), so any payment write here is a FAIL.
    const sentinelWrite = mockPrisma.payment.updateMany.mock.calls[0];
    expect(sentinelWrite).toBeDefined();
    expect((sentinelWrite![0] as { data: { status?: string } }).data.status).toBe("FAILED");
    expect(result).toEqual({ count: 1 });
  });

  it("O-1: a NON-terminal fresh payout status (in_transit) is a NO-OP — no settlement, no correlation, no sentinel confirm (strictly-safer)", async () => {
    mockStripe.payouts.retrieve.mockResolvedValue({
      id: "po_inflight",
      status: "in_transit",
    });
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_x" }],
      has_more: false,
    });

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_inflight", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    expect(result).toEqual({ count: 0 });
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    expect(mockStripe.balanceTransactions.list).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("O-1: a FRESH retrieve failure FAILS CLOSED — the handler throws (→ webhook 500 → Stripe redelivers), never applying the stale snapshot", async () => {
    mockStripe.payouts.retrieve.mockRejectedValue(new Error("stripe 503"));

    await expect(
      handleConnectedAccountPayoutEvent(
        { id: "po_err_retrieve", status: "paid" } as never,
        "acct_1",
        "PAID",
      ),
    ).rejects.toThrow("stripe 503");
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  // ── O-5: an INCOMPLETE batch-correlation scan must NOT settle a partial set ──
  it("O-5 (T5): an INCOMPLETE balance-transaction scan (20 pages, has_more STILL true) applies ZERO settlement writes + a divergence alert", async () => {
    // Every page returns has_more:true → the 20-page cap is exhausted without completing.
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_partial" }],
      has_more: true,
    });

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_big", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    expect(result).toEqual({ count: 0 });
    // NO settlement write and NO sentinel confirm on an untrustworthy partial batch.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { scanIncomplete?: boolean } }).context
          ?.scanIncomplete === true,
    );
    expect(alert).toBeDefined();
    // The scan hit exactly the 20-page cap.
    expect(mockStripe.balanceTransactions.list).toHaveBeenCalledTimes(20);
  });

  it("O-5: a COMPLETE scan (has_more false) settles normally — the incomplete-scan refusal is transparent to the common case", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_ok" }],
      has_more: false,
    });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_ok", payCycleId: "cycle-1", userId: "creator-1" },
    ]);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_ok", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    expect(result).toEqual({ count: 1 });
    expect(mockPrisma.payment.updateMany).toHaveBeenCalled();
  });

  // ── O-6 (F-P3): sentinel confirms derive ONLY from rows the batched flip actually changed ──
  it("O-6/F-P3: the settled re-read (post-flip) drives the batched sentinel confirm — a row concurrently REVERSED is NOT in the re-read (transferStatus!=TRANSFERRED) so it is NOT confirmed, while a genuinely-settled row IS", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_a" }, { source: "tr_b" }],
      has_more: false,
    });
    mockStripe.payouts.retrieve.mockResolvedValue({
      id: "po_race6",
      status: "paid",
      created: 1_700_000_300,
    });
    // F-P3: the batched flip runs ONE guarded updateMany (no per-row loop). The settled re-read
    // returns ONLY the genuinely-settled row — pt_b was concurrently REVERSED, so it is
    // transferStatus!=TRANSFERRED and excluded by the batchBase filter (never re-confirmed).
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", userId: "creator-a" },
    ]);

    const result = await handleConnectedAccountPayoutEvent(
      { id: "po_race6", status: "paid" } as never,
      "acct_1",
      "PAID",
    );

    // F-P3: the transfer flip is a SINGLE batched updateMany (no per-row N+1) — exactly one PAID
    // flip call, not one-per-candidate.
    const paidFlips = mockPrisma.payoutTransfer.updateMany.mock.calls.filter(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "PAID",
    );
    expect(paidFlips).toHaveLength(1);
    // Only creator-a's sentinel is confirmed (ONE batched update keyed by the settled ids);
    // creator-b (concurrently reversed, absent from the re-read) is NOT.
    const confirmCalls = mockPrisma.payment.updateMany.mock.calls;
    expect(confirmCalls).toHaveLength(1);
    expect(
      (confirmCalls[0][0] as { where: { creatorId: unknown } }).where.creatorId,
    ).toEqual({ in: ["creator-a"] });
    expect(result).toEqual({ count: 1 });
  });

  // ── F-P1 monotonic settlement state machine (RUN10 #1) ──────────────────────
  // These are MOCK-PRISMA tests (where-blind): they assert the direction-aware CAS WHERE-guard
  // SHAPE and drive the mock returns to simulate a sequence. Real row-lock ordering / READ
  // COMMITTED interleavings / real Stripe event ordering are NOT exercised (see ledger CONCERN).
  const paidFlipCall = () =>
    mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "PAID",
    );
  const failedFlipCall = () =>
    mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "FAILED",
    );

  // Q1 (fix-round Q): settlement now issues TWO distinct payoutTransfer.findMany reads —
  // the reconciliation PRE-SCAN (where.payoutStatus is `{ in: ["PAID","FAILED"] }`, an object)
  // and the post-flip SETTLED RE-READ (where.payoutStatus is the settled status STRING). This
  // where-aware helper routes each so a reconciliation fixture never pollutes the settled re-read
  // (and vice-versa). Mirrors the trackerFindMany helper used by the polling tests.
  const settlementFindMany = (opts: {
    settled?: unknown[];
    reconciliation?: unknown[];
  } = {}) => {
    const { settled = [], reconciliation = [] } = opts;
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { payoutStatus?: unknown } }) => {
        const ps = args?.where?.payoutStatus;
        if (ps && typeof ps === "object" && Array.isArray((ps as { in?: unknown }).in)) {
          return reconciliation; // reconciliation pre-scan
        }
        return settled; // post-flip settled re-read
      },
    );
  };

  it("F-P1 (test1): FAILED for the SAME payout DOMINATES a stale PAID — the PAID guard excludes a same-payout FAILED row (differentPayout branch only), and the FAILED guard has the paid→failed bounce branch (mutation-smoke A: revert to {not} → RED)", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [{ source: "tr_1" }],
      has_more: false,
    });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);

    // PAID call — the guard must NOT be able to match a same-payout FAILED row.
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_x", status: "paid", created: 100 });
    await handleConnectedAccountPayoutEvent({ id: "po_x", status: "paid" } as never, "acct_1", "PAID");
    const paidWhere = (paidFlipCall()![0] as { where: { OR?: unknown[] } }).where;
    // Direction-aware OR (mutation-smoke A: a revert to `payoutStatus: { not: "PAID" }` removes this).
    expect(Array.isArray(paidWhere.OR)).toBe(true);
    // The only way PAID reaches a terminal row is a STRICTLY-NEWER DIFFERENT payout (never
    // same-payout FAILED). Q1: the guard is now `eventCreated < incoming` (strict).
    const paidJson = JSON.stringify(paidWhere.OR);
    expect(paidJson).toContain('"not":"po_x"'); // differentPayoutStrictlyOlder: stripePayoutId not po_x
    expect(paidJson).toContain('"lt":100'); // Q1: STRICT older-than on eventCreated (was lte)
    // Q1: a NULL-provenance (legacy) row is NO LONGER auto-accepted by the flip guard — it is
    // routed to the reconciliation pre-scan instead, so the flip WHERE must NOT admit it.
    expect(paidJson).not.toContain('"stripePayoutId":null');
    expect(paidJson).not.toContain('"lte"'); // the pre-Q lte guard is gone
    expect(paidJson).not.toContain('"payoutStatus":"PAID"'); // PAID guard never re-targets a PAID/FAILED-same row

    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma));
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_1" }], has_more: false });

    // FAILED call — the guard MUST carry the same-payout paid→failed bounce branch.
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_x", status: "failed", created: 100 });
    await handleConnectedAccountPayoutEvent({ id: "po_x", status: "failed" } as never, "acct_1", "FAILED");
    const failWhere = (failedFlipCall()![0] as { where: { OR?: unknown[] } }).where;
    expect(Array.isArray(failWhere.OR)).toBe(true);
    const failJson = JSON.stringify(failWhere.OR);
    // Bounce: same payout id + payoutStatus PAID → FAILED dominates (mutation-smoke A target).
    expect(failJson).toContain('"stripePayoutId":"po_x"');
    expect(failJson).toContain('"payoutStatus":"PAID"');
  });

  it("F-P1 (test2): SEQUENTIAL paid→failed for the SAME payout flips the transfer AND couples the sentinel CONFIRMED→FAILED with confirmedAt cleared", async () => {
    // Call 1: PAID confirms the sentinel.
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_seq" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_seq", status: "paid", created: 500 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([{ payCycleId: "cycle-1", userId: "creator-1" }]);
    await handleConnectedAccountPayoutEvent({ id: "po_seq", status: "paid" } as never, "acct_1", "PAID");
    expect((mockPrisma.payment.updateMany.mock.calls[0][0] as { data: { status: string } }).data.status).toBe("CONFIRMED");

    // Call 2: the SAME payout bounces to failed → the sentinel is re-FAILED, confirmedAt cleared.
    mockPrisma.payment.updateMany.mockClear();
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_seq", status: "failed", failure_message: "bounced", created: 500 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([{ payCycleId: "cycle-1", userId: "creator-1" }]);
    await handleConnectedAccountPayoutEvent({ id: "po_seq", status: "failed" } as never, "acct_1", "FAILED");
    const coupling = mockPrisma.payment.updateMany.mock.calls[0][0] as {
      where: { status: { in: string[] } };
      data: { status: string; confirmedAt: unknown };
    };
    expect(coupling.data).toEqual({ status: "FAILED", confirmedAt: null, failureReason: "bounced" });
    // The source set INCLUDES CONFIRMED so the bounce actually un-confirms a settled creator.
    expect(coupling.where.status.in).toContain("CONFIRMED");
  });

  it("F-P1 (test3): a NEWER (different) payout id may settle a previously-FAILED transfer — the PAID guard's differentPayout branch admits it, and the flip persists the NEW payout provenance", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_new" }], has_more: false });
    // A brand-new payout (po_new2, created later) paying a transfer whose prior payout (po_old) failed.
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_new2", status: "paid", created: 9_000 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([{ payCycleId: "cycle-1", userId: "creator-1" }]);

    await handleConnectedAccountPayoutEvent({ id: "po_new2", status: "paid" } as never, "acct_1", "PAID");

    const flip = paidFlipCall()!;
    const where = (flip[0] as { where: { OR?: unknown[] } }).where;
    // differentPayout branch is what lets a FAILED (by po_old) transfer flip to PAID by po_new2.
    expect(JSON.stringify(where.OR)).toContain('"not":"po_new2"');
    // The winning payout's provenance is persisted so a later stale po_old event can't regress it.
    expect((flip[0] as { data: Record<string, unknown> }).data).toEqual(
      expect.objectContaining({ payoutStatus: "PAID", stripePayoutId: "po_new2", eventCreated: 9_000 }),
    );
  });

  it("Q1 (test1): two DIFFERENT payout ids sharing the SAME `created` second do NOT overwrite each other — the flip guard is STRICT `<` (excludes equal-time) and the equal-time collision is a reconciliation alert, in BOTH PAID and FAILED orderings (mutation-smoke a: revert < to <= → RED)", async () => {
    // ORDER 1 — incoming PAID @created 100; a stored FAILED terminal from a DIFFERENT payout @100.
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_c" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_A", status: "paid", created: 100 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    settlementFindMany({
      settled: [],
      reconciliation: [
        { id: "pt_collide", payCycleId: "cycle-1", userId: "creator-1", stripePayoutId: "po_B", eventCreated: 100, payoutStatus: "FAILED" },
      ],
    });

    await handleConnectedAccountPayoutEvent({ id: "po_A", status: "paid" } as never, "acct_1", "PAID");

    // STRICT `<` (mutation-smoke a: reverting to `<=`/`lte` breaks these two assertions).
    const paidJson = JSON.stringify((paidFlipCall()![0] as { where: { OR?: unknown[] } }).where.OR);
    expect(paidJson).toContain('"lt":100');
    expect(paidJson).not.toContain('"lte"');
    // The equal-`created` different-payout collision is surfaced (NOT clobbered), NOT null-provenance.
    const collide1 = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { entityId?: string }).entityId === "pt_collide" &&
        (c[0] as { context?: { reconciliationRequired?: boolean } }).context?.reconciliationRequired === true,
    );
    expect(collide1).toBeDefined();
    expect((collide1![0] as { context: { nullProvenance?: boolean } }).context.nullProvenance).toBe(false);

    // ORDER 2 — incoming FAILED @created 100; a stored PAID terminal from a DIFFERENT payout @100.
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma));
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_c" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_A", status: "failed", failure_message: "x", created: 100 });
    settlementFindMany({
      settled: [],
      reconciliation: [
        { id: "pt_collide2", payCycleId: "cycle-1", userId: "creator-1", stripePayoutId: "po_B", eventCreated: 100, payoutStatus: "PAID" },
      ],
    });

    await handleConnectedAccountPayoutEvent({ id: "po_A", status: "failed" } as never, "acct_1", "FAILED");

    const failJson = JSON.stringify((failedFlipCall()![0] as { where: { OR?: unknown[] } }).where.OR);
    expect(failJson).toContain('"lt":100');
    expect(failJson).not.toContain('"lte"');
    const collide2 = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { entityId?: string }).entityId === "pt_collide2",
    );
    expect(collide2).toBeDefined();
  });

  it("R2 (fix-round R): an equal-second DIFFERENT-payout settlement LOSER (flip CAS matches 0 rows) re-runs the reconciliation candidate scan POST-FLIP inside the settlement tx and STILL emits the unorderable alert naming BOTH payout ids (mutation-smoke: revert to a pre-tx-only scan → the scan precedes the flip → the ordering assertion goes RED)", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_race" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_loser", status: "paid", created: 100 });
    // The loser's strict-`<` CAS matches 0 rows — the concurrent equal-second WINNER already
    // stamped the row (its `created` == this payout's, so neither can order against the other),
    // so this settlement correctly writes nothing.
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    // POST-FLIP the row bears the WINNER's DIFFERENT payout id at the SAME created-second. The
    // where-shape router returns it to the reconciliation scan (payoutStatus is `{ in: [...] }`)
    // and [] to the settled re-read (payoutStatus is a status STRING).
    settlementFindMany({
      settled: [],
      reconciliation: [
        { id: "pt_race", payCycleId: "cycle-1", userId: "creator-1", stripePayoutId: "po_winner", eventCreated: 100, payoutStatus: "PAID" },
      ],
    });

    await handleConnectedAccountPayoutEvent({ id: "po_loser", status: "paid" } as never, "acct_1", "PAID");

    // The reconciliation candidate scan now runs AFTER the flip updateMany (post-CAS, in-tx) — NOT
    // as the removed pre-tx pre-scan. invocationCallOrder is a global monotonic counter across
    // mocks, so recon-scan order > flip order proves the move. Reverting to a pre-tx-only scan
    // makes recon order < flip order → this assertion RED (the named mutation-smoke).
    const flipIdx = mockPrisma.payoutTransfer.updateMany.mock.calls.findIndex((c) => {
      const ps = (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus;
      return ps === "PAID" || ps === "FAILED";
    });
    expect(flipIdx).toBeGreaterThanOrEqual(0);
    const flipOrder = mockPrisma.payoutTransfer.updateMany.mock.invocationCallOrder[flipIdx];
    const reconIdx = mockPrisma.payoutTransfer.findMany.mock.calls.findIndex((c) => {
      const ps = (c[0] as { where?: { payoutStatus?: unknown } }).where?.payoutStatus;
      return !!ps && typeof ps === "object" && Array.isArray((ps as { in?: unknown }).in);
    });
    expect(reconIdx).toBeGreaterThanOrEqual(0);
    const reconOrder = mockPrisma.payoutTransfer.findMany.mock.invocationCallOrder[reconIdx];
    expect(reconOrder).toBeGreaterThan(flipOrder);

    // ...and the loser emits the unorderable reconciliation alert naming BOTH payout ids.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { entityId?: string }).entityId === "pt_race",
    );
    expect(alert).toBeDefined();
    expect((alert![0] as { context: { incomingPayoutId?: string } }).context.incomingPayoutId).toBe("po_loser");
    expect((alert![0] as { context: { storedPayoutId?: string } }).context.storedPayoutId).toBe("po_winner");
    expect((alert![0] as { context: { reconciliationRequired?: boolean } }).context.reconciliationRequired).toBe(true);
    expect((alert![0] as { context: { nullProvenance?: boolean } }).context.nullProvenance).toBe(false);
  });

  it("R2 (fix-round R): the settlement WINNER (flip CAS matches rows) excludes its OWN freshly-stamped rows from the post-flip reconciliation scan → NO spurious unorderable alert; the sentinel is CONFIRMED (winner path unchanged)", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_win" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_win", status: "paid", created: 200 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    // The winner's own rows now bear stripePayoutId == po_win → excluded from candidates (empty).
    settlementFindMany({ settled: [{ payCycleId: "cycle-1", userId: "creator-1" }], reconciliation: [] });

    await handleConnectedAccountPayoutEvent({ id: "po_win", status: "paid" } as never, "acct_1", "PAID");

    // No unorderable/divergence reconciliation alert for the winner.
    const recon = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { reconciliationRequired?: boolean } }).context?.reconciliationRequired === true,
    );
    expect(recon).toBeUndefined();
    // The sentinel is CONFIRMED (winner settled normally) — winner path unchanged.
    const confirm = mockPrisma.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CONFIRMED",
    );
    expect(confirm).toBeDefined();
  });

  it("Q1 (test2): a payout with NO Stripe `created` is REFUSED — no flip, no sentinel write, a missing-`created` reconciliation alert (never substitutes now())", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_nc" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_nc", status: "paid" }); // NO created
    settlementFindMany({ settled: [{ payCycleId: "cycle-1", userId: "creator-1" }] });

    const result = await handleConnectedAccountPayoutEvent({ id: "po_nc", status: "paid" } as never, "acct_1", "PAID");

    expect(result).toEqual({ count: 0 });
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { missingEventCreated?: boolean } }).context?.missingEventCreated === true,
    );
    expect(alert).toBeDefined();
  });

  it("Q1 (test3): a terminal row with NULL provenance (legacy/migrated) is NOT auto-accepted by a different payout — it is routed to reconciliation (alert + the flip guard never admits it)", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_legacy" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_incoming", status: "paid", created: 50 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    settlementFindMany({
      settled: [],
      reconciliation: [
        { id: "pt_legacy", payCycleId: "cycle-9", userId: "creator-9", stripePayoutId: null, eventCreated: null, payoutStatus: "FAILED" },
      ],
    });

    await handleConnectedAccountPayoutEvent({ id: "po_incoming", status: "paid" } as never, "acct_1", "PAID");

    // A NULL-provenance row can never be admitted by the flip guard (Prisma `not` drops nulls;
    // `{ lt }` excludes a null eventCreated) — so no `stripePayoutId:null` auto-advance branch.
    const paidJson = JSON.stringify((paidFlipCall()![0] as { where: { OR?: unknown[] } }).where.OR);
    expect(paidJson).not.toContain('"stripePayoutId":null');
    // The legacy row is surfaced for reconciliation, flagged null-provenance — never auto-accepted.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { entityId?: string }).entityId === "pt_legacy",
    );
    expect(alert).toBeDefined();
    expect((alert![0] as { context: { nullProvenance?: boolean } }).context.nullProvenance).toBe(true);
  });

  it("Q1/P-full (test7): one creator with cycles split across TWO payouts — settling payout A confirms ONLY payout A's cycle sentinel, never payout B's (coupling scope derives from A's settled re-read)", async () => {
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_A" }], has_more: false });
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_A", status: "paid", created: 1_000 });
    // A's post-flip settled re-read returns ONLY cycle-A's row (payout B's transfer is a different
    // batch → never in A's correlated set). The coupling scope is derived from THIS set.
    settlementFindMany({ settled: [{ payCycleId: "cycle-A", userId: "creator-1" }], reconciliation: [] });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    await handleConnectedAccountPayoutEvent({ id: "po_A", status: "paid" } as never, "acct_1", "PAID");

    const confirm = mockPrisma.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CONFIRMED",
    );
    expect(confirm).toBeDefined();
    expect((confirm![0] as { where: { payCycleId: { in: string[] } } }).where.payCycleId).toEqual({ in: ["cycle-A"] });
    expect((confirm![0] as { where: { creatorId: { in: string[] } } }).where.creatorId).toEqual({ in: ["creator-1"] });
  });

  it("F-P3 (test6): batch settlement at 100/500/2000 correlated ids is ONE bounded tx with ONE flip updateMany (no per-row N+1) + explicit {timeout, maxWait}", async () => {
    for (const n of [100, 500, 2000]) {
      vi.clearAllMocks();
      mockGetStripeConnectEnabled.mockResolvedValue(true);
      mockPrisma.$transaction.mockImplementation(
        async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
      );
      mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: n });
      mockPrisma.payoutTransfer.findMany.mockResolvedValue([{ payCycleId: "cycle-1", userId: "creator-1" }]);
      const ids = Array.from({ length: n }, (_, i) => ({ source: `tr_${i}` }));
      mockStripe.balanceTransactions.list.mockResolvedValue({ data: ids, has_more: false });
      mockStripe.payouts.retrieve.mockResolvedValue({ id: `po_${n}`, status: "paid", created: 1 });

      await handleConnectedAccountPayoutEvent({ id: `po_${n}`, status: "paid" } as never, "acct_1", "PAID");

      // NO per-row N+1: exactly ONE PAID flip updateMany regardless of batch size.
      const paidFlips = mockPrisma.payoutTransfer.updateMany.mock.calls.filter(
        (c) => (c[0] as { data?: { payoutStatus?: string } }).data?.payoutStatus === "PAID",
      );
      expect(paidFlips).toHaveLength(1);
      // The flip targets the whole correlated id set in one WHERE.
      expect(
        ((paidFlips[0][0] as { where: { stripeTransferId: { in: string[] } } }).where.stripeTransferId.in),
      ).toHaveLength(n);
      // ONE batched sentinel coupling (not one-per-row).
      expect(mockPrisma.payment.updateMany.mock.calls).toHaveLength(1);
      // Bounded interactive tx.
      const txCall = mockPrisma.$transaction.mock.calls.find((c) => typeof c[0] === "function");
      expect(txCall![1]).toEqual(
        expect.objectContaining({ timeout: expect.any(Number), maxWait: expect.any(Number) }),
      );
    }
  });

  it("F-P1 (test4/polling): payout tracking RE-RETRIEVES rather than trusting a stale list snapshot — a list 'paid' whose fresh retrieve says 'failed' applies FAILED (never confirms the sentinel)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { payoutStatus?: unknown } }) => {
        const ps = args?.where?.payoutStatus;
        if (ps === "UNKNOWN") return [];
        if (ps === "IN_TRANSIT")
          return [
            { id: "pt_poll", updatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000), user: { connectedPayoutAccount: { stripeAccountId: "acct_poll" } } },
          ];
        // settled re-read inside the handler → the FAILED-stamped row.
        if (ps === "FAILED") return [{ payCycleId: "cycle-1", userId: "creator-1" }];
        return [];
      },
    );
    mockStripe.payouts.list.mockResolvedValue({ data: [{ id: "po_poll", status: "paid" }], has_more: false });
    // The list said "paid" but the payout has since FAILED — the FRESH retrieve is authoritative.
    mockStripe.payouts.retrieve.mockResolvedValue({ id: "po_poll", status: "failed", failure_message: "bounced", created: 42 });
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [{ source: "tr_poll" }], has_more: false });

    await runStripeConnectPayoutTracking();

    // It re-retrieved (did NOT trust the stale list snapshot).
    expect(mockStripe.payouts.retrieve).toHaveBeenCalledWith("po_poll", { stripeAccount: "acct_poll" });
    // It applied FAILED (a FAILED flip), and coupled the sentinel FAILED — never CONFIRMED.
    expect(failedFlipCall()).toBeDefined();
    const sentinelWrites = mockPrisma.payment.updateMany.mock.calls.map(
      (c) => (c[0] as { data: { status?: string } }).data.status,
    );
    expect(sentinelWrites).not.toContain("CONFIRMED");
    expect(sentinelWrites).toContain("FAILED");
  });

  // ── F5(b) / Codex test 7: auto-retry a post-debit INELIGIBLE on account READY ──
  const readyAccount = {
    id: "acct_ready",
    payouts_enabled: true,
    capabilities: { transfers: "active" },
    details_submitted: true,
    requirements: { currently_due: [], past_due: [] },
  };

  it("F5(b): re-arms a POST-DEBIT INELIGIBLE transfer to PENDING when a sentinel-locked creator becomes READY", async () => {
    // Codex B4: the live account read (not the webhook payload) is authoritative.
    mockStripe.accounts.retrieve.mockResolvedValue(readyAccount);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_1", payCycleId: "cycle-1", userId: "creator-1", amountCents: 5_000 },
    ]);
    // The Payment is STILL Connect-sentinel-locked → this creator was eligible at
    // prep (funds collected) and only lost READY at transfer time. Safe to re-arm.
    mockPrisma.payment.findFirst.mockResolvedValue({ id: "pay-1" });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    const result = await rearmIneligibleTransfersOnAccountReady(
      readyAccount as never,
    );

    expect(result).toEqual({ rearmed: 1 });
    // Codex B4: readiness was confirmed from a FRESH accounts.retrieve.
    expect(mockStripe.accounts.retrieve).toHaveBeenCalledWith("acct_ready");
    // D4.2: the fresh live snapshot is persisted BEFORE the candidates scan, so
    // the DB mirror can't flip the re-armed transfer straight back. syncConnected
    // PayoutAccountFromStripe is called WITH a timestamp here, so the D4.1
    // monotonic-guard WHERE shape applies too.
    expect(mockPrisma.connectedPayoutAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ stripeAccountId: "acct_ready" }),
      }),
    );
    // Candidates are POST-debit (FUNDS_AVAILABLE), positive-amount, this-account
    // only, AND — Codex B2 — ONLY the not-READY producer (failureReason discriminator).
    expect(mockPrisma.payoutTransfer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: "INELIGIBLE",
          failureReason:
            "Creator does not have a READY Stripe Connect payout account",
          amountCents: { gt: 0 },
          funding: { status: "FUNDS_AVAILABLE" },
          user: { connectedPayoutAccount: { stripeAccountId: "acct_ready" } },
        }),
      }),
    );
    // Flipped INELIGIBLE → PENDING so the next transfer tick pays them via Connect.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_1", transferStatus: "INELIGIBLE" },
        data: { transferStatus: "PENDING", failureReason: null },
      }),
    );
    const rearmAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REARMED",
    );
    expect(rearmAlerts).toHaveLength(1);
  });

  it("F5(b): does NOT re-arm a prep-time-ineligible creator whose Payment was already unlocked to legacy (no double-pay)", async () => {
    mockStripe.accounts.retrieve.mockResolvedValue(readyAccount);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_prep", payCycleId: "cycle-1", userId: "creator-1", amountCents: 5_000 },
    ]);
    // Payment is NOT sentinel-locked → prep-time ineligible, already legacy-payable.
    // Re-arming it would open BOTH lanes → refuse.
    mockPrisma.payment.findFirst.mockResolvedValue(null);

    const result = await rearmIneligibleTransfersOnAccountReady(
      readyAccount as never,
    );

    expect(result).toEqual({ rearmed: 0 });
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
  });

  it("F5(b): a live-NOT-READY account re-arms nothing (never even queries)", async () => {
    // Codex B4: readiness comes from the live read, so mock the live account NOT READY.
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_x",
      payouts_enabled: false,
      capabilities: { transfers: "inactive" },
    });

    const result = await rearmIneligibleTransfersOnAccountReady({
      id: "acct_x",
      payouts_enabled: false,
      capabilities: { transfers: "inactive" },
    } as never);

    expect(result).toEqual({ rearmed: 0 });
    expect(mockPrisma.payoutTransfer.findMany).not.toHaveBeenCalled();
  });

  it("Codex B4: a STALE READY payload whose LIVE account is NOT READY re-arms nothing (event ordering hazard)", async () => {
    // The webhook payload SAYS READY (out-of-order/late delivery), but the fresh
    // accounts.retrieve reports the account has regressed. Readiness MUST come from
    // the live read — trusting the stale payload would reopen the Connect lane on an
    // account that can no longer receive transfers. Mutation-smoke: if the source
    // derives readiness from the payload instead of the live read, this goes RED.
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_ready",
      payouts_enabled: false, // regressed since the stale event
      capabilities: { transfers: "inactive" },
      details_submitted: true,
      requirements: { currently_due: ["external_account"], past_due: [] },
    });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_stale", payCycleId: "cycle-1", userId: "creator-1", amountCents: 5_000 },
    ]);
    mockPrisma.payment.findFirst.mockResolvedValue({ id: "pay-1" });

    // Pass the STALE-but-READY payload as the event object.
    const result = await rearmIneligibleTransfersOnAccountReady(
      readyAccount as never,
    );

    expect(result).toEqual({ rearmed: 0 });
    expect(mockPrisma.payoutTransfer.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
  });

  it("Codex test 5: a late RESTRICTED payload does NOT block re-arm when the LIVE account is actually READY", async () => {
    // Inverse of the stale-READY hazard above: the webhook payload SAYS
    // RESTRICTED (out-of-order/late delivery of an older event), but the fresh
    // accounts.retrieve confirms the account is now genuinely READY. Readiness
    // still comes ONLY from the live read — a stale-restricted payload must
    // never suppress a legitimate re-arm.
    const staleRestrictedPayload = {
      id: "acct_ready",
      payouts_enabled: false,
      capabilities: { transfers: "inactive" },
      details_submitted: true,
      requirements: { currently_due: ["external_account"], past_due: [] },
    };
    mockStripe.accounts.retrieve.mockResolvedValue(readyAccount);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_1", payCycleId: "cycle-1", userId: "creator-1", amountCents: 5_000 },
    ]);
    mockPrisma.payment.findFirst.mockResolvedValue({ id: "pay-1" });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    const result = await rearmIneligibleTransfersOnAccountReady(
      staleRestrictedPayload as never,
    );

    expect(result).toEqual({ rearmed: 1 });
    expect(mockStripe.accounts.retrieve).toHaveBeenCalledWith("acct_ready");
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_1", transferStatus: "INELIGIBLE" },
        data: { transferStatus: "PENDING", failureReason: null },
      }),
    );
  });

  it("Codex test 5: a failed live accounts.retrieve fails SAFE — re-arms nothing and never queries candidates", async () => {
    mockStripe.accounts.retrieve.mockRejectedValue(new Error("stripe 500"));
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_x", payCycleId: "cycle-1", userId: "creator-1", amountCents: 5_000 },
    ]);
    mockPrisma.payment.findFirst.mockResolvedValue({ id: "pay-1" });

    const result = await rearmIneligibleTransfersOnAccountReady(
      readyAccount as never,
    );

    expect(result).toEqual({ rearmed: 0 });
    expect(mockPrisma.payoutTransfer.findMany).not.toHaveBeenCalled();
    const warnAlerts = mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_PAYOUT_ACCOUNT_INELIGIBLE",
    );
    expect(warnAlerts.length).toBeGreaterThanOrEqual(1);
  });

  it("Codex C3(a): after a pre-debit release, an account.updated READY re-arms NOTHING — the funding-status guard is the sole defense here", async () => {
    // Reconstruct the DB shape a release leaves behind, but with the transfer's
    // failureReason set to the not-READY constant so the B2 failureReason guard does
    // NOT also exclude it — this ISOLATES the funding-status guard as the only thing
    // keeping the row out. Funding is FAILED (the release flipped it), so the query
    // predicate `funding: { status: "FUNDS_AVAILABLE" }` must select nothing.
    // Mutation-smoke: delete that predicate from the source WHERE and this goes RED.
    mockStripe.accounts.retrieve.mockResolvedValue(readyAccount);
    const releasedRow = {
      id: "pt_released",
      payCycleId: "cycle-1",
      userId: "creator-1",
      amountCents: 5_000,
      _fundingStatus: "FAILED",
      _failureReason:
        "Creator does not have a READY Stripe Connect payout account",
    };
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: {
        where?: {
          funding?: { status?: string };
          failureReason?: string;
        };
      }) => {
        const wantFunding = args?.where?.funding?.status;
        const wantReason = args?.where?.failureReason;
        const matches =
          (wantFunding === undefined ||
            wantFunding === releasedRow._fundingStatus) &&
          (wantReason === undefined ||
            wantReason === releasedRow._failureReason);
        return matches ? [releasedRow] : [];
      },
    );
    // Even if the sentinel lock somehow still existed, the funding guard must win.
    mockPrisma.payment.findFirst.mockResolvedValue({ id: "pay-1" });

    const result = await rearmIneligibleTransfersOnAccountReady(
      readyAccount as never,
    );

    expect(result).toEqual({ rearmed: 0 });
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
  });
});

// ── CONCERN-A: crash-strand recovery sweep ──────────────────────────────────
describe("runStripeConnectStrandRecoveryJob", () => {
  const STRAND = { id: "cycle-strand", brandId: "brand-1" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    // Prep (create path) mocks — used when the sweep re-preps an ENABLED strand.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: STRAND.id,
      brandId: STRAND.brandId,
      entries: [
        { creatorId: "creator-ready", totalPay: dec("100.00") },
        { creatorId: "creator-no-account", totalPay: dec("50.00") },
      ],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-ready" },
    ]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-strand" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 2 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });
    // F2 belt-and-braces query inside computeFundingPlan (re-prep path).
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payment.findFirst.mockResolvedValue(null);
  });

  it("uses the precise strand predicate: CLOSED + sentinel Payment + ZERO funding", async () => {
    mockPrisma.payCycle.findMany.mockResolvedValue([]);

    await runStripeConnectStrandRecoveryJob();

    expect(mockPrisma.payCycle.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: "CLOSED",
          // A cycle that already HAS a funding row is NOT a strand candidate —
          // it belongs to reconcileExistingFundingOnReclose, never this sweep.
          funding: null,
          payments: {
            some: {
              provider: "STRIPE_CONNECT",
              status: { in: ["PENDING", "APPROVED"] },
            },
          },
        },
      }),
    );
  });

  it("ENABLED: re-preps a crash-stranded cycle (funding + PENDING transfer created) and alerts the recovery", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.payCycle.findMany.mockResolvedValue([STRAND]);

    const result = await runStripeConnectStrandRecoveryJob();

    // Prep ran: a funding row + a PENDING transfer for the eligible creator.
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.payoutTransfer.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: expect.arrayContaining([
          expect.objectContaining({
            userId: "creator-ready",
            transferStatus: "PENDING",
          }),
        ]),
      }),
    );
    expect(result).toEqual({ scanned: 1, reprepared: 1, alerted: 0 });

    // The recovery is observable via an alert scoped to the cycle.
    const recoveryAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_PREP_FAILED",
    );
    expect(recoveryAlerts).toHaveLength(1);
    expect(recoveryAlerts[0][0]).toEqual(
      expect.objectContaining({
        code: "STRIPE_CONNECT_PREP_FAILED",
        entityType: "payCycle",
        entityId: STRAND.id,
        context: expect.objectContaining({
          payCycleId: STRAND.id,
          brandId: STRAND.brandId,
          recovered: true,
        }),
      }),
    );
  });

  it("ENABLED idempotency: a healed cycle drops out of the predicate — a second tick creates no duplicate funding/transfer", async () => {
    // Tick 1 sees the strand; tick 2 sees nothing (the cycle now HAS funding, so
    // `funding: null` excludes it). The unique constraints
    // (PayCycleFunding.payCycleId @unique, PayoutTransfer @@unique([payCycleId,
    // userId]) + skipDuplicates) enforce this at the DB; the predicate is the
    // first-line guard proven here.
    mockPrisma.payCycle.findMany
      .mockResolvedValueOnce([STRAND])
      .mockResolvedValueOnce([]);

    await runStripeConnectStrandRecoveryJob();
    await runStripeConnectStrandRecoveryJob();

    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.payoutTransfer.createMany).toHaveBeenCalledTimes(1);
  });

  it("DISABLED: does NOT re-prep; records exactly one STRAND_DETECTED alert per cycle across two ticks (dedup key)", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockPrisma.payCycle.findMany.mockResolvedValue([STRAND]);

    const r1 = await runStripeConnectStrandRecoveryJob();
    const r2 = await runStripeConnectStrandRecoveryJob();

    // No re-prep and no sentinel mutation while Connect is OFF.
    expect(mockPrisma.payCycleFunding.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(r1).toEqual({ scanned: 1, reprepared: 0, alerted: 1 });
    expect(r2).toEqual({ scanned: 1, reprepared: 0, alerted: 1 });

    // Both ticks alert with the SAME (code, entityType, entityId) — that tuple is
    // recordAlert's dedup fingerprint, so the two ticks collapse into ONE row.
    const detected = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_STRAND_DETECTED",
    );
    expect(detected).toHaveLength(2);
    for (const call of detected) {
      expect(call[0]).toEqual(
        expect.objectContaining({
          code: "STRIPE_CONNECT_STRAND_DETECTED",
          entityType: "payCycle",
          entityId: STRAND.id,
          context: expect.objectContaining({
            payCycleId: STRAND.id,
            brandId: STRAND.brandId,
          }),
        }),
      );
    }
  });
});

// Test 8 — pure fee-helper unit tests (no prisma/Stripe). Exercises US/non-US,
// zero/negative, $0.01, large amounts, and the exact half-up rounding boundaries.
describe("brand-borne fee helpers (pure)", () => {
  it("payoutFeeCents: 0.25% (half-up) + $0.25 fixed; zero/negative → 0", () => {
    expect(payoutFeeCents(0)).toBe(0);
    expect(payoutFeeCents(-500)).toBe(0);
    // $0.01: the percentage rounds to 0, leaving only the fixed 25¢.
    expect(payoutFeeCents(1)).toBe(25);
    // Half-up boundary: 200¢ * 0.25% = 0.5 → rounds UP to 1, +25 = 26.
    expect(payoutFeeCents(200)).toBe(26);
    // Just below the boundary: 199¢ * 0.25% = 0.4975 → 0, +25 = 25.
    expect(payoutFeeCents(199)).toBe(25);
    expect(payoutFeeCents(10_000)).toBe(50); // 25 + 25
    expect(payoutFeeCents(1_000_000)).toBe(2_525); // 2500 + 25
  });

  it("crossBorderFeeCents: 0.25% (half-up), non-US only; US / zero → 0", () => {
    expect(crossBorderFeeCents(10_000, "US")).toBe(0);
    expect(crossBorderFeeCents(0, "CA")).toBe(0);
    expect(crossBorderFeeCents(1, "GB")).toBe(0); // rounds to 0
    // Half-up boundary: 200¢ * 0.25% = 0.5 → 1.
    expect(crossBorderFeeCents(200, "CA")).toBe(1);
    expect(crossBorderFeeCents(199, "CA")).toBe(0);
    expect(crossBorderFeeCents(20_000, "CA")).toBe(50);
  });

  it("fxEstimateCents: ~1% (half-up) ESTIMATE, non-US only; US / zero → 0", () => {
    expect(fxEstimateCents(10_000, "US")).toBe(0);
    expect(fxEstimateCents(0, "CA")).toBe(0);
    expect(fxEstimateCents(1, "GB")).toBe(0); // rounds to 0
    // Half-up boundary: 50¢ * 1% = 0.5 → 1.
    expect(fxEstimateCents(50, "CA")).toBe(1);
    expect(fxEstimateCents(49, "CA")).toBe(0);
    expect(fxEstimateCents(20_000, "CA")).toBe(200);
  });
});

// ── C2: era-aware close-confirm funding preview ─────────────────────────────
// previewCycleFundingBreakdown must derive `applyFees` from an EXISTING funding
// row's achFeeCents-null era discriminator, not hard-code NEW — so a re-close
// preview never shows phantom NEW-era fees an OLD-era re-close won't charge.
describe("previewCycleFundingBreakdown — C2 era awareness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    // One fundable US creator, $100 gross, READY account, not already paid.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-1", totalPay: dec("100.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-1", country: "US" },
    ]);
    mockPrisma.payment.findMany.mockResolvedValue([]);
  });

  it("first close (no existing funding) → NEW era: returns a fee-inclusive breakdown", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);

    const preview = await previewCycleFundingBreakdown("cycle-1");

    expect(preview).not.toBeNull();
    expect(preview?.breakdown.creatorAmountCents).toBe(10_000);
    // NEW-era total is fee-inclusive (> Σ gross).
    expect(preview?.totalDebitCents).toBeGreaterThan(10_000);
  });

  it("re-close of an OLD-era funding (achFeeCents null) → OLD era: no phantom fees (null)", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({ achFeeCents: null });

    const preview = await previewCycleFundingBreakdown("cycle-1");

    // OLD era carries no fee breakdown → the preview returns null (modal shows none),
    // NEVER a fabricated NEW-era fee total the re-close would not actually debit.
    expect(preview).toBeNull();
  });

  it("re-close of a NEW-era funding (achFeeCents set) → NEW era: fee-inclusive breakdown", async () => {
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({ achFeeCents: 80 });

    const preview = await previewCycleFundingBreakdown("cycle-1");

    expect(preview).not.toBeNull();
    expect(preview?.totalDebitCents).toBeGreaterThan(10_000);
  });
});

// ─── Codex G10: OFF-branch observability of the three invisible strand shapes ───
describe("runStripeConnectFundingReconciliation — G10 OFF-branch strand shapes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(false); // kill switch OFF
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([]);
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    mockPrisma.payoutTransfer.groupBy.mockResolvedValue([]);
  });

  const strandAlerts = () =>
    mockRecordAlert.mock.calls.filter(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_STRAND_DETECTED",
    );

  it("emits STRIPE_CONNECT_STRAND_DETECTED for (a) FUNDS_AVAILABLE+PENDING transfer, (b) PAYMENT_PROCESSING+null PI, (c) PROCESSING transfer+null id — entity-scoped", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: {
        where?: { status?: unknown; stripePaymentIntentId?: unknown };
      }) => {
        const w = args?.where ?? {};
        const status = w.status;
        if (status && typeof status === "object" && "in" in (status as object))
          return []; // no legacy held rows here
        if (status === "PENDING" && w.stripePaymentIntentId === null) return []; // no orphan
        if (status === "FUNDS_AVAILABLE")
          return [{ id: "f-fa", payCycleId: "cycle-fa" }]; // shape (a)
        if (status === "PAYMENT_PROCESSING" && w.stripePaymentIntentId === null)
          return [{ id: "f-nopi", payCycleId: "cycle-nopi" }]; // shape (b)
        return [];
      },
    );
    // shape (a): the FUNDS_AVAILABLE funding has 2 PENDING transfers.
    mockPrisma.payoutTransfer.groupBy.mockResolvedValue([
      { payCycleFundingId: "f-fa", _count: { _all: 2 } },
    ] as never);
    // shape (c): a PROCESSING transfer with no stripeTransferId.
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: {
        where?: { transferStatus?: unknown; stripeTransferId?: unknown };
      }) => {
        const w = args?.where ?? {};
        if (w.transferStatus === "PROCESSING" && w.stripeTransferId === null)
          return [{ id: "pt-noid", payCycleId: "cycle-c", userId: "creator-c" }];
        return [];
      },
    );

    const result = await runStripeConnectFundingReconciliation();

    const alerts = strandAlerts();
    expect(alerts).toHaveLength(3);
    const byEntity = alerts.map((c) => ({
      entityType: (c[0] as { entityType?: string }).entityType,
      entityId: (c[0] as { entityId?: string }).entityId,
    }));
    expect(byEntity).toEqual(
      expect.arrayContaining([
        { entityType: "payCycle", entityId: "cycle-fa" },
        { entityType: "payCycle", entityId: "cycle-nopi" },
        { entityType: "payoutTransfer", entityId: "pt-noid" },
      ]),
    );
    // Detect-only: NO money movement, NO advancing mutation while OFF.
    expect(mockStripe.paymentIntents.retrieve).not.toHaveBeenCalled();
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ scanned: 3, updated: 0, skipped: 3 }),
    );
  });

  it("NEGATIVE: a FUNDS_AVAILABLE funding with ZERO pending transfers does NOT alert (only real strands surface)", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: { where?: { status?: unknown } }) =>
        args?.where?.status === "FUNDS_AVAILABLE"
          ? [{ id: "f-fa", payCycleId: "cycle-fa" }]
          : [],
    );
    mockPrisma.payoutTransfer.groupBy.mockResolvedValue([]); // no PENDING transfers

    const result = await runStripeConnectFundingReconciliation();

    expect(strandAlerts()).toHaveLength(0);
    expect(result).toEqual(
      expect.objectContaining({ scanned: 0, updated: 0, skipped: 0 }),
    );
  });

  it("NEGATIVE (toggle ON): the OFF-branch shape queries never run and emit no OFF alerts", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    // With Connect ON the reconciler takes the normal settle path; no rows to settle.
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([]);

    await runStripeConnectFundingReconciliation();

    expect(strandAlerts()).toHaveLength(0);
    // The FUNDS_AVAILABLE grouping is an OFF-only probe — never queried while ON.
    expect(mockPrisma.payoutTransfer.groupBy).not.toHaveBeenCalled();
  });
});

// ─── Codex G11(a): dispute on a funding whose cycle already has TRANSFERRED rows ──
describe("handleFundingChargeDisputeCreated — G11(a) transferred-cycle alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f1", payCycleId: "cycle-1" },
    ]);
    // K-4: the handler now reads status before + after the CAS (in one tx). A normal dispute
    // moves a non-REFUNDED funding to DISPUTED — read 1 (before) = FUNDS_AVAILABLE, read 2
    // (after) = DISPUTED — so transitionedToDisputed is TRUE. Deterministic call-order impl
    // (one funding → exactly two reads) rather than a leaked persistent mockResolvedValue.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    let disputeRead = 0;
    mockPrisma.payCycleFunding.findUnique.mockImplementation(async () => {
      disputeRead += 1;
      return { status: disputeRead % 2 === 1 ? "FUNDS_AVAILABLE" : "DISPUTED" };
    });
    mockPrisma.payoutTransfer.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { amountCents: 0 },
    });
  });

  const dispute = {
    charge: { id: "ch_1", payment_intent: "pi_1" },
  } as unknown as import("stripe").Stripe.Dispute;

  it("alerts (high-severity, named counts) AND still flips the funding DISPUTED when TRANSFERRED rows exist", async () => {
    mockPrisma.payoutTransfer.aggregate.mockResolvedValue({
      _count: { _all: 2 },
      _sum: { amountCents: 5_000 },
    });

    const res = await handleFundingChargeDisputeCreated(dispute);

    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code ===
        "STRIPE_CONNECT_FUNDING_DISPUTED_WITH_TRANSFERS",
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        severity: "ERROR",
        entityType: "payCycle",
        entityId: "cycle-1",
        context: expect.objectContaining({
          transferredCount: 2,
          transferredAmountCents: 5_000,
          paymentIntentId: "pi_1",
        }),
      }),
    );
    // I-5: status flips DISPUTED via a per-funding MONOTONIC CAS — only from a
    // non-REFUNDED state (a refund that landed first must NOT be regressed to DISPUTED).
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "f1", status: { not: "REFUNDED" } },
        data: { status: "DISPUTED" },
      }),
    );
    expect(res).toEqual({ count: 1 });
  });

  it("F4: a ZERO-transfer dispute STILL records the base FUNDING_DISPUTED alert (visible), but NOT the higher-severity _WITH_TRANSFERS one, and flips DISPUTED", async () => {
    const res = await handleFundingChargeDisputeCreated(dispute);

    // F4 (the fix): the base alert now ALWAYS fires — a dispute that lands before
    // any transfer used to flip DISPUTED with ZERO signal. Assert it is recorded.
    const baseAlert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_DISPUTED",
    );
    expect(baseAlert).toBeDefined();
    expect(baseAlert![0]).toEqual(
      expect.objectContaining({
        entityType: "payCycle",
        entityId: "cycle-1",
        // K-4: a genuine non-REFUNDED→DISPUTED move reports transitioned TRUE (status-based,
        // not row-count-based).
        context: expect.objectContaining({
          transferredCount: 0,
          transitionedToDisputed: true,
        }),
      }),
    );
    // No money left the platform (0 transfers) → the WITH_TRANSFERS alert must NOT fire.
    expect(
      mockRecordAlert.mock.calls.filter(
        (c) =>
          (c[0] as { code?: string }).code ===
          "STRIPE_CONNECT_FUNDING_DISPUTED_WITH_TRANSFERS",
      ),
    ).toHaveLength(0);
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "DISPUTED" } }),
    );
    expect(res).toEqual({ count: 1 });
  });

  it("K-4: a DUPLICATE dispute delivery on an already-DISPUTED funding (CAS count 1) does NOT report transitionedToDisputed:true", async () => {
    // The row is ALREADY DISPUTED. The CAS `{ status: { not: REFUNDED } }` still MATCHES it
    // (DISPUTED ≠ REFUNDED) and re-writes DISPUTED→DISPUTED → count 1. The OLD `count > 0`
    // logic would wrongly report transitioned:true; K-4 reads the actual before/after status.
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "DISPUTED" })
      .mockResolvedValueOnce({ status: "DISPUTED" });

    await handleFundingChargeDisputeCreated(dispute);

    const baseAlert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_DISPUTED",
    );
    expect(baseAlert).toBeDefined();
    expect((baseAlert![0] as { message: string }).message).toContain("DUPLICATE");
    expect(
      (baseAlert![0] as { context?: { transitionedToDisputed?: boolean } }).context,
    ).toMatchObject({ transitionedToDisputed: false });
  });

  it("NEGATIVE: a charge with no payment_intent no-ops (no alert, no mutation)", async () => {
    const res = await handleFundingChargeDisputeCreated({
      charge: { id: "ch_x", payment_intent: null },
    } as unknown as import("stripe").Stripe.Dispute);

    expect(res).toEqual({ count: 0 });
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  // ── M-1 [run-7 #2]: orphan (null-PI) funding dispute matching ────────────────
  it("M-1 [run-7 #2]: an ORPHAN funding (stripePaymentIntentId still NULL) is matched by the PI's metadata.payCycleId + full ownership predicate and marked DISPUTED — NOT acked as a generic reversal", async () => {
    // Exact-PI lookup finds nothing (the orphan's id is still null after a crash before the
    // id-write); the handler retrieves the PI and matches the orphan by metadata.payCycleId +
    // fundingPaymentIntentMatches.
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: {
        where?: { stripePaymentIntentId?: unknown; payCycleId?: unknown };
      }) => {
        const where = args?.where ?? {};
        // Exact-PI query: the orphan's stripePaymentIntentId is null → no direct match.
        if (
          where.stripePaymentIntentId === "pi_orphan" &&
          where.payCycleId === undefined
        ) {
          return [];
        }
        // Orphan-by-metadata query.
        if (
          where.payCycleId === "cycle-orphan" &&
          where.stripePaymentIntentId === null
        ) {
          return [
            {
              id: "f_orphan",
              payCycleId: "cycle-orphan",
              brandId: "brand-1",
              totalAmountCents: 10_000,
            },
          ];
        }
        return [];
      },
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_orphan",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-orphan",
        brandId: "brand-1",
      },
    });
    // before/after reads for the monotonic CAS (PAYMENT_PROCESSING → DISPUTED).
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "PAYMENT_PROCESSING" })
      .mockResolvedValueOnce({ status: "DISPUTED" });

    const res = await handleFundingChargeDisputeCreated({
      charge: { id: "ch_orphan", payment_intent: "pi_orphan" },
    } as unknown as import("stripe").Stripe.Dispute);

    // Matched (count 1) → the webhook suppresses the generic platform-reversal ack.
    expect(res).toEqual({ count: 1 });
    // ...and the orphan is flipped DISPUTED via the monotonic CAS.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "f_orphan", status: { not: "REFUNDED" } },
        data: { status: "DISPUTED" },
      }),
    );
    const baseAlert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_DISPUTED",
    );
    expect(baseAlert).toBeDefined();
  });

  it("M-1 [run-7 #2] NEGATIVE: no exact match + a PI with no funding metadata (a plan/portfolio charge) → count 0, no DISPUTED flip (falls through to the generic reversal)", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([]); // no funding matches at all
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_plan",
      currency: "usd",
      amount: 4_900,
      metadata: {}, // not a funding PI — no payCycleId → orphan lookup is skipped
    });

    const res = await handleFundingChargeDisputeCreated({
      charge: { id: "ch_plan", payment_intent: "pi_plan" },
    } as unknown as import("stripe").Stripe.Dispute);

    expect(res).toEqual({ count: 0 });
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "DISPUTED" } }),
    );
  });

  it("M-1 [run-7 #2] NEGATIVE: an orphan candidate whose brand/amount does NOT match the disputed PI is REJECTED by the full ownership predicate → count 0 (a colliding payCycleId never false-flips DISPUTED)", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: {
        where?: { stripePaymentIntentId?: unknown; payCycleId?: unknown };
      }) => {
        const where = args?.where ?? {};
        if (
          where.payCycleId === "cycle-collide" &&
          where.stripePaymentIntentId === null
        ) {
          return [
            {
              id: "f_wrong",
              payCycleId: "cycle-collide",
              brandId: "brand-OTHER", // brand mismatch
              totalAmountCents: 999_999, // amount mismatch
            },
          ];
        }
        return [];
      },
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_collide",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-collide",
        brandId: "brand-1",
      },
    });

    const res = await handleFundingChargeDisputeCreated({
      charge: { id: "ch_collide", payment_intent: "pi_collide" },
    } as unknown as import("stripe").Stripe.Dispute);

    expect(res).toEqual({ count: 0 });
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "DISPUTED" } }),
    );
  });
});

// ─── Codex G11(c): alert on transfer.reversed ───────────────────────────────
describe("handlePayoutTransferEvent — G11(c) reversal alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
  });

  const reversedTransfer = {
    id: "tr_1",
    reversed: true,
    metadata: { payoutTransferId: "pt1", payCycleId: "cycle-1", userId: "u1" },
  } as unknown as import("stripe").Stripe.Transfer;

  it("F-P2 (test5): a reversal terminalizes the transfer AND couples the sentinel Payment to FAILED (CONFIRMED→FAILED) in ONE tx, with the awaited alert fired ONLY AFTER the state commit (mutation-smoke B: drop the sentinel write → RED)", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt1", payCycleId: "cycle-1", userId: "u1", amountCents: 5_000 },
    ]);

    await handlePayoutTransferEvent(reversedTransfer, "transfer.reversed");

    // Transfer terminalized REVERSED/FAILED...
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "REVERSED", payoutStatus: "FAILED" }),
      }),
    );
    // ...AND the sentinel is coupled to FAILED in the SAME tx (a settlement that CONFIRMED it is
    // undone; the source set INCLUDES CONFIRMED; confirmedAt cleared). mutation-smoke B: removing
    // this payment.updateMany from the reversal tx makes this assertion RED.
    const sentinel = mockPrisma.payment.updateMany.mock.calls[0]?.[0] as
      | { where: { status: { in: string[] }; provider: string }; data: { status: string; confirmedAt: unknown } }
      | undefined;
    expect(sentinel).toBeDefined();
    expect(sentinel!.where.provider).toBe("STRIPE_CONNECT");
    expect(sentinel!.where.status.in).toContain("CONFIRMED");
    expect(sentinel!.data).toEqual(
      expect.objectContaining({ status: "FAILED", confirmedAt: null }),
    );
    // Both writes ran inside a $transaction; the awaited alert fired AFTER that tx (never before,
    // so a slow alert can't widen the transfer↔sentinel divergence window).
    const txOrder = mockPrisma.$transaction.mock.invocationCallOrder[0];
    const alertOrder = mockRecordAlert.mock.invocationCallOrder[0];
    expect(txOrder).toBeLessThan(alertOrder);
  });

  it("R1 (fix-round R, webhook): a reversal whose guarded transfer CAS matches 0 rows (a concurrent newer payout/webhook already terminalized it) does NOT couple the sentinel Payment and does NOT fire a reversal alert (mutation-smoke a: remove the count===0 early-return → the CONFIRMED sentinel is silently re-FAILED → RED)", async () => {
    // The pre-read affected set is nonempty (the row exists)...
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt1", payCycleId: "cycle-1", userId: "u1", amountCents: 5_000 },
    ]);
    // ...but the guarded transfer CAS matches 0 rows — this call LOST the race.
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await handlePayoutTransferEvent(reversedTransfer, "transfer.reversed");

    // No sentinel coupling issued at all (the count===0 early-return short-circuits before it).
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    // And no reversal alert for a terminalization this call did not perform.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED" ||
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE",
    );
    expect(alert).toBeUndefined();
  });

  it("records STRIPE_CONNECT_TRANSFER_REVERSED (id, payment, amount) AND applies the REVERSED/FAILED bookkeeping", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt1", payCycleId: "cycle-1", userId: "u1", amountCents: 5_000 },
    ]);

    await handlePayoutTransferEvent(reversedTransfer, "transfer.reversed");

    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED",
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt1",
        context: expect.objectContaining({
          stripeTransferId: "tr_1",
          amountCents: 5_000,
          creatorId: "u1",
        }),
      }),
    );
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
        }),
      }),
    );
  });

  it("P-7: a PARTIAL reversal's terminalization is MONOTONIC — its updateMany WHERE excludes an already-FULL-reversed row so a delayed partial can never downgrade a committed full-reversal reason", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_partial", payCycleId: "cycle-1", userId: "u1", amountCents: 9_920 },
    ]);

    await handlePayoutTransferEvent(
      {
        id: "tr_partial",
        reversed: false,
        amount: 9_920,
        amount_reversed: 4_000,
        metadata: {
          payoutTransferId: "pt_partial",
          payCycleId: "cycle-1",
          userId: "u1",
        },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.reversed",
    );

    // The partial-reversal write carries the monotonic guard: it will NOT overwrite a row whose
    // failureReason is already the FULL-reversal reason. Mutation-smoke: revert to the single
    // unconditional updateMany (drop the NOT clause) and this assertion goes RED.
    const partialWrite = mockPrisma.payoutTransfer.updateMany.mock.calls.find((c) =>
      String(
        (c[0] as { data?: { failureReason?: string } }).data?.failureReason ?? "",
      ).includes("PARTIALLY reversed"),
    );
    expect(partialWrite).toBeDefined();
    expect(partialWrite![0]).toEqual(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "pt_partial",
          NOT: { failureReason: "Stripe transfer reversed" },
        }),
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
        }),
      }),
    );
  });

  it("P-7: a FULL reversal ALWAYS wins — its updateMany has NO monotonic guard, so it overwrites a prior partial reason with the full-reversal reason", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_full", payCycleId: "cycle-1", userId: "u1", amountCents: 9_920 },
    ]);

    await handlePayoutTransferEvent(
      {
        id: "tr_full",
        reversed: true,
        amount: 9_920,
        amount_reversed: 9_920,
        metadata: {
          payoutTransferId: "pt_full",
          payCycleId: "cycle-1",
          userId: "u1",
        },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.reversed",
    );

    const fullWrite = mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) =>
        (c[0] as { data?: { failureReason?: string } }).data?.failureReason ===
        "Stripe transfer reversed",
    );
    expect(fullWrite).toBeDefined();
    // The full path writes unconditionally — its WHERE carries NO NOT guard, so it overwrites a
    // prior partial reason (full is the strongest terminal reason).
    expect(
      (fullWrite![0] as { where?: { NOT?: unknown } }).where?.NOT,
    ).toBeUndefined();
  });

  it("NEGATIVE: transfer.created (not reversed) does NOT alert and applies TRANSFERRED/IN_TRANSIT", async () => {
    await handlePayoutTransferEvent(
      {
        id: "tr_2",
        reversed: false,
        metadata: { payoutTransferId: "pt2", payCycleId: "cycle-2", userId: "u2" },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.created",
    );

    expect(
      mockRecordAlert.mock.calls.filter(
        (c) =>
          (c[0] as { code?: string }).code ===
          "STRIPE_CONNECT_TRANSFER_REVERSED",
      ),
    ).toHaveLength(0);
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          transferStatus: "TRANSFERRED",
          payoutStatus: "IN_TRANSIT",
        }),
      }),
    );
  });

  it("N-1 [run-8 #6]: a non-reversed transfer.created/updated is guarded by the terminal-CAS — the updateMany WHERE excludes REVERSED/FAILED (a stale event cannot regress a terminal row)", async () => {
    await handlePayoutTransferEvent(
      {
        id: "tr_mono",
        reversed: false,
        metadata: { payoutTransferId: "pt_mono", payCycleId: "cycle-1", userId: "u1" },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.updated",
    );

    // The live TRANSFERRED transition applies ONLY to a non-terminal row: the WHERE MUST carry
    // transferStatus notIn [REVERSED, FAILED]. The pre-N-1 code's WHERE had NO such guard (a
    // stale created/updated overwrote a REVERSED row back to TRANSFERRED, then a delayed
    // payout.paid flipped the sentinel CONFIRMED, hiding the reversal), so this FAILS on old code.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: { notIn: ["REVERSED", "FAILED"] },
        }),
        data: expect.objectContaining({
          transferStatus: "TRANSFERRED",
          payoutStatus: "IN_TRANSIT",
        }),
      }),
    );
  });

  it("N-1 [run-8 #6]: a stale transfer.created arriving AFTER the transfer is REVERSED is REJECTED — the guarded updateMany matches 0 rows, the row STAYS REVERSED, and a divergence alert fires", async () => {
    // The guarded live transition matches nothing (the row is already terminal)...
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    // ...and the terminal-state lookup confirms the row is REVERSED.
    mockPrisma.payoutTransfer.findFirst.mockResolvedValue({
      id: "pt_rev",
      payCycleId: "cycle-1",
      userId: "u1",
      transferStatus: "REVERSED",
    });

    await handlePayoutTransferEvent(
      {
        id: "tr_rev",
        reversed: false,
        metadata: { payoutTransferId: "pt_rev", payCycleId: "cycle-1", userId: "u1" },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.created",
    );

    // No live transition was ever written with a non-guarded WHERE (the terminal row is protected).
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_rev" },
      }),
    );
    // The terminal-state lookup was scoped to REVERSED/FAILED...
    expect(mockPrisma.payoutTransfer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: { in: ["REVERSED", "FAILED"] },
        }),
      }),
    );
    // ...and the stale-event rejection is surfaced so the reversal is not silently hidden.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { rejectedStaleEvent?: boolean } }).context
          ?.rejectedStaleEvent === true,
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payoutTransfer",
        entityId: "pt_rev",
        context: expect.objectContaining({
          rejectedStaleEvent: true,
          currentStatus: "REVERSED",
        }),
      }),
    );
  });

  it("N-1 [run-8 #6]: a normal transfer.created on a LIVE row applies TRANSFERRED and fires NO stale-rejection alert (transparent to correct ordering)", async () => {
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });

    await handlePayoutTransferEvent(
      {
        id: "tr_live",
        reversed: false,
        metadata: { payoutTransferId: "pt_live", payCycleId: "c", userId: "u" },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.created",
    );

    // count===1 → the terminal-state lookup is never issued and no stale-rejection alert fires.
    expect(mockPrisma.payoutTransfer.findFirst).not.toHaveBeenCalled();
    const staleAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { context?: { rejectedStaleEvent?: boolean } }).context
          ?.rejectedStaleEvent === true,
    );
    expect(staleAlert).toBeUndefined();
  });

  it("O-2 (T2): a delayed transfer.created/updated does NOT regress a bank-terminal payout — the live-transition WHERE restricts payoutStatus to UNKNOWN/IN_TRANSIT (a PAID/FAILED row matches 0)", async () => {
    // A row that reached a bank-terminal payoutStatus (PAID or FAILED) is still
    // transferStatus=TRANSFERRED, so the pre-O-2 WHERE (guarded only on transferStatus) matched it
    // and regressed payoutStatus → IN_TRANSIT + nulled the failure reason. The WHERE MUST also
    // carry payoutStatus in [UNKNOWN, IN_TRANSIT], so a PAID/FAILED row matches 0 (no regression).
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payoutTransfer.findFirst.mockResolvedValue(null); // not transfer-terminal → no alert

    await handlePayoutTransferEvent(
      {
        id: "tr_delayed",
        reversed: false,
        metadata: {
          payoutTransferId: "pt_paid",
          payCycleId: "cycle-1",
          userId: "u1",
        },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.updated",
    );

    const liveWrite = mockPrisma.payoutTransfer.updateMany.mock.calls.find(
      (c) =>
        (c[0] as { data?: { transferStatus?: string } }).data?.transferStatus ===
        "TRANSFERRED",
    );
    expect(liveWrite).toBeDefined();
    // The bank-terminal guard (this is what O-2 adds; on old code it is absent → this FAILS).
    expect(
      (liveWrite![0] as { where: { payoutStatus?: unknown } }).where.payoutStatus,
    ).toEqual({ in: ["UNKNOWN", "IN_TRANSIT"] });
    // The transfer-terminal guard is still present.
    expect(
      (liveWrite![0] as { where: { transferStatus?: unknown } }).where
        .transferStatus,
    ).toEqual({ notIn: ["REVERSED", "FAILED"] });
    // A payoutStatus-guard miss on a still-TRANSFERRED row is a silent no-op — NO stale-rejection
    // alert (that alert is only for transfer-terminal REVERSED/FAILED rows).
    const staleAlert2 = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { context?: { rejectedStaleEvent?: boolean } }).context
          ?.rejectedStaleEvent === true,
    );
    expect(staleAlert2).toBeUndefined();
  });

  it("O-4 (T4): a PARTIAL reversal (reversed=false, amount_reversed<amount) does NOT alert a full reversal — it emits a DIVERGENCE with the ACTUAL reversed cents and terminalizes with the partial-reversal reason", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_partial", payCycleId: "cycle-1", userId: "u1", amountCents: 9_920 },
    ]);

    await handlePayoutTransferEvent(
      {
        id: "tr_partial",
        reversed: false,
        amount: 9_920,
        amount_reversed: 3_000,
        metadata: {
          payoutTransferId: "pt_partial",
          payCycleId: "cycle-1",
          userId: "u1",
        },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.reversed",
    );

    // NOT a full-reversal alert.
    const fullAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED",
    );
    expect(fullAlert).toBeUndefined();
    // A DIVERGENCE alert carrying the ACTUAL reversed amount (3000), NOT the row's full amount.
    const divergence = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        (c[0] as { context?: { partialReversal?: boolean } }).context
          ?.partialReversal === true,
    );
    expect(divergence).toBeDefined();
    expect(divergence![0]).toEqual(
      expect.objectContaining({
        context: expect.objectContaining({ amountReversedCents: 3_000 }),
      }),
    );
    // Terminalized OUT of settlement with the distinct partial reason.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
          failureReason: expect.stringContaining("PARTIALLY reversed"),
        }),
      }),
    );
  });

  it("O-4: a FULL reversal (reversed=true) keeps the existing terminal path — full-reversal alert + 'Stripe transfer reversed' reason", async () => {
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([
      { id: "pt_full", payCycleId: "cycle-1", userId: "u1", amountCents: 9_920 },
    ]);

    await handlePayoutTransferEvent(
      {
        id: "tr_full",
        reversed: true,
        amount: 9_920,
        amount_reversed: 9_920,
        metadata: {
          payoutTransferId: "pt_full",
          payCycleId: "cycle-1",
          userId: "u1",
        },
      } as unknown as import("stripe").Stripe.Transfer,
      "transfer.reversed",
    );

    const fullAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_TRANSFER_REVERSED",
    );
    expect(fullAlert).toBeDefined();
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          failureReason: "Stripe transfer reversed",
        }),
      }),
    );
  });
});

// ─── Codex G12: ACH fee grossed up against the full debit; $625 cap boundary ────
describe("prepareStripeConnectPayoutsForCycle — G12 ACH gross-up + cap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null); // fresh close → NEW era
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payCycleFunding.create.mockResolvedValue({ id: "funding-1" });
    mockPrisma.payoutTransfer.createMany.mockResolvedValue({ count: 1 });
  });

  it("caps the ACH fee at 500¢ once the fee-inclusive debit exceeds the $625 boundary", async () => {
    // One US creator, $700 gross. payout = roundHalfUp(70000*0.25%) + 25 = 175 + 25 = 200.
    // Codex G12: ACH base = 70000 + 200 = 70200; ceil(70200*0.8%)=562 → CAPPED to 500.
    // total = 70200 + 500 = 70700. The sum-of-lines invariant holds exactly.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      entries: [{ creatorId: "creator-big", totalPay: dec("700.00") }],
    });
    mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([
      { userId: "creator-big", country: "US" },
    ]);

    const result = await prepareStripeConnectPayoutsForCycle("cycle-1");

    expect(result).toEqual(
      expect.objectContaining({ totalFundingAmountCents: 70_700 }),
    );
    expect(mockPrisma.payCycleFunding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmountCents: 70_700,
          creatorAmountCents: 70_000,
          achFeeCents: 500, // capped
          payoutFeesCents: 200,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
        }),
      }),
    );
    // Σ of every persisted line equals the debit (no under/over-collection).
    expect(70_000 + 500 + 200 + 0 + 0).toBe(70_700);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Fix-round H — F3 (funding refund halts unsent transfers), F4 (dispute.closed),
// F5 (aged null-PI strand alert), F6 (payout tracking polls Stripe), F8-connect
// (kill switch re-checked mid-loop). Deep unit tests against the fully-mocked
// prisma/Stripe graph.
// ─────────────────────────────────────────────────────────────────────────────
describe("F3 — funding refund halts unsent transfers + reconcile refuses FUNDS_AVAILABLE", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 2 });
    mockRecordAlert.mockResolvedValue(undefined);
  });

  const refundedCharge = {
    id: "ch_ref",
    payment_intent: "pi_ref",
    refunded: true,
    amount_refunded: 1_000_000,
  } as unknown as import("stripe").Stripe.Charge;

  it("handleFundingChargeRefunded: a matched funding is flipped REFUNDED and its UNSENT (PENDING/INELIGIBLE) transfers halted to FAILED", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_ref", payCycleId: "cycle-ref" },
    ]);
    // K-4: before-read = a collected state, after-read = REFUNDED → the refund PERSISTED.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "REFUNDED" });

    const res = await handleFundingChargeRefunded(refundedCharge);

    expect(res).toEqual({ count: 1 });
    // Funding moved OUT of any collected/in-flight state → REFUNDED (never left FUNDS_AVAILABLE).
    // I-5: DISPUTED is in the source set too, so a dispute that landed first does not block
    // the refund from recording the terminal clawback (DISPUTED→REFUNDED is allowed).
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "f_ref",
          status: {
            in: [
              "PAYMENT_PROCESSING",
              "PAYMENT_SUCCEEDED",
              "FUNDS_AVAILABLE",
              "DISPUTED",
            ],
          },
        }),
        data: { status: "REFUNDED" },
      }),
    );
    // Unsent transfers halted so no creator is paid from clawed-back funds.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payCycleFundingId: "f_ref",
          transferStatus: { in: ["PENDING", "INELIGIBLE"] },
        }),
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_CONNECT_FUNDING_REFUNDED",
        message: expect.stringContaining("Funding moved to REFUNDED"),
        context: expect.objectContaining({
          previousStatus: "FUNDS_AVAILABLE",
          committedStatus: "REFUNDED",
          refundPersisted: true,
        }),
      }),
    );
  });

  it("K-4: a refund CAS that does NOT persist (funding in an unexpected/absent state) surfaces an ACCURATE 'did NOT persist' alert — never a false 'already refunded'", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_unexp", payCycleId: "cycle-unexp" },
    ]);
    // The refund CAS matched nothing (count 0) AND the funding is NOT REFUNDED — it is in an
    // unexpected state (e.g. FAILED) where the refund did not persist. The OLD count-only
    // wording called this "already REFUNDED" (a false idempotent-redelivery claim).
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FAILED" })
      .mockResolvedValueOnce({ status: "FAILED" });

    await handleFundingChargeRefunded(refundedCharge);

    const alert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_REFUNDED",
    );
    const message = (alert![0] as { message: string }).message;
    expect(message).toContain("did NOT persist");
    expect(message).toContain("INVESTIGATE");
    // Must NOT mislabel it as an idempotent redelivery.
    expect(message).not.toContain("ALREADY REFUNDED");
    expect(message).not.toContain("moved to REFUNDED");
    expect((alert![0] as { context?: { refundPersisted?: boolean; previousStatus?: string } }).context)
      .toMatchObject({ refundPersisted: false, previousStatus: "FAILED", committedStatus: "FAILED" });
  });

  it("handleFundingChargeRefunded: NO funding match → count 0, no flip, no halt, no alert (idempotent redelivery / non-funding charge)", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([]);

    const res = await handleFundingChargeRefunded(refundedCharge);

    expect(res).toEqual({ count: 0 });
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("reconcile: a succeeded PI whose latest charge is REFUNDED is NOT advanced to FUNDS_AVAILABLE — it is halted to REFUNDED instead", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-ref",
          payCycleId: "cycle-ref",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_ref",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_ref",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: { kind: "pay_cycle_funding", payCycleId: "cycle-ref" },
      // A late ACH return refunded the funding charge after the PI succeeded.
      latest_charge: { id: "ch_ref", refunded: true, amount_refunded: 10_000 },
    });

    await runStripeConnectFundingReconciliation();

    // NEVER advanced to FUNDS_AVAILABLE (which would open the transfer lane).
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
    // Instead the funding is halted → REFUNDED.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "REFUNDED" } }),
    );
  });

  // ── M-1 [run-7 #2]: reconcile HOLDS a disputed-not-refunded funding ──────────
  it("M-1 [run-7 #2]: reconcile HOLDS a succeeded PI whose latest charge is DISPUTED (not refunded) — marks the funding DISPUTED, never advances to FUNDS_AVAILABLE, never mislabels it REFUNDED", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-disp",
          payCycleId: "cycle-disp",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_disp",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_disp",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: { kind: "pay_cycle_funding", payCycleId: "cycle-disp" },
      // A chargeback landed after the PI succeeded — disputed but NOT refunded.
      latest_charge: {
        id: "ch_disp",
        disputed: true,
        refunded: false,
        amount_refunded: 0,
      },
    });

    await runStripeConnectFundingReconciliation();

    // NEVER advanced to FUNDS_AVAILABLE (which would open the transfer lane).
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
    // NOT mislabelled REFUNDED (the refund-halt path must NOT fire on a live dispute).
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "REFUNDED" } }),
    );
    // Held → marked DISPUTED via a monotonic CAS over the reconciled source states.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "funding-disp",
          status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] },
        },
        data: { status: "DISPUTED" },
      }),
    );
    const disputedAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_DISPUTED" &&
        (c[0] as { context?: { heldFromReconcile?: boolean } }).context
          ?.heldFromReconcile === true,
    );
    expect(disputedAlert).toBeDefined();
    expect(disputedAlert![0]).toEqual(
      expect.objectContaining({ entityType: "payCycle", entityId: "cycle-disp" }),
    );
  });

  it("M-1 [run-7 #2] NEGATIVE: a CLEAN (non-disputed, non-refunded) succeeded PI STILL advances to FUNDS_AVAILABLE — the disputed hold does not over-fire", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      reconcilerFindMany([
        {
          id: "funding-clean",
          payCycleId: "cycle-clean",
          totalAmountCents: 10_000,
          stripePaymentIntentId: "pi_clean",
          status: "PAYMENT_SUCCEEDED",
        },
      ]),
    );
    mockStripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_clean",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: { kind: "pay_cycle_funding", payCycleId: "cycle-clean" },
      latest_charge: {
        id: "ch_clean",
        disputed: false,
        refunded: false,
        amount_refunded: 0,
        balance_transaction: {
          id: "txn_clean",
          status: "available",
          available_on: 1_781_568_000,
        },
      },
    });

    await runStripeConnectFundingReconciliation();

    // Clean charge → advances normally.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
    // Not held DISPUTED, not REFUNDED.
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "DISPUTED" } }),
    );
  });

  // ── M-3 [run-7 #1]: refund-halt alert wording honesty ───────────────────────
  it("M-3 [run-7 #1]: the refund-halt alert no longer claims send-safety it cannot guarantee — it drops 'no payout fires' and states a mid-send transfer MAY already have been initiated", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_ref", payCycleId: "cycle-ref" },
    ]);
    // before = collected state, after = REFUNDED → the refund PERSISTED (movedToRefunded branch).
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "REFUNDED" });

    await handleFundingChargeRefunded({
      id: "ch_ref",
      payment_intent: "pi_ref",
      refunded: true,
      amount_refunded: 1_000_000,
    } as unknown as import("stripe").Stripe.Charge);

    const refundAlert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_REFUNDED",
    );
    expect(refundAlert).toBeDefined();
    const message = (refundAlert![0] as { message: string }).message;
    // The overstated send-safety claim is GONE.
    expect(message).not.toContain("no platform-funded payout fires");
    // ...replaced by an honest statement of the irreducible mid-send residual.
    expect(message).toContain("MAY already have been initiated");
    expect(message).toContain("reconcile");
  });

  it("transfer job: a row whose funding is no longer FUNDS_AVAILABLE (flipped REFUNDED post-selection) is SKIPPED — no createTransfer", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
              {
                id: "pt_ref",
                payCycleId: "cycle-ref",
                userId: "creator-1",
                payCycleFundingId: "f_ref",
                amountCents: 9_920,
                idempotencyKey: "payout:cycle-ref:creator-1",
                funding: { payCycleId: "cycle-ref" },
                user: {
                  connectedPayoutAccount: {
                    stripeAccountId: "acct_1",
                    status: "READY",
                    payoutsEnabled: true,
                    transfersActive: true,
                  },
                },
              },
            ]
          : [],
    );
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_1",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    // The TOCTOU re-read finds the funding REFUNDED (a charge.refunded flipped it
    // after this batch was selected).
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({ status: "REFUNDED" });

    await runStripeConnectTransferJob();

    // No money moved against the clawed-back funding, and the row was never claimed.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_ref", transferStatus: "PENDING" },
        data: expect.objectContaining({ transferStatus: "PROCESSING" }),
      }),
    );
  });
});

describe("Fix-round I — I-4 per-funding advisory lock + I-5 monotonic funding state", () => {
  // A tx client that DOES expose $executeRaw, so acquirePayCycleFundingLock takes the
  // REAL advisory-lock branch instead of the best-effort skip the default $executeRaw-less
  // mockPrisma triggers. This lets us PROVE the lock is acquired on the per-funding key
  // inside the tx (the I-4 serialization primitive), not just assert the surrounding logic.
  // NOTE (sim-vs-live): this exercises the lock CALL + key binding; it does NOT exercise
  // real Postgres advisory-lock mutual exclusion across the worker and the webhook process.
  let txExecuteRaw: ReturnType<typeof vi.fn>;
  function armLockCapture() {
    txExecuteRaw = vi.fn(async () => 1);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown, _opts?: unknown) =>
        fn({ ...mockPrisma, $executeRaw: txExecuteRaw }),
    );
  }
  function lockKeysAcquired(): string[] {
    return txExecuteRaw.mock.calls.flatMap((c) => {
      const sql = c[0] as { values?: readonly unknown[] } | undefined;
      return (sql?.values ?? []).filter(
        (v): v is string => typeof v === "string",
      );
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRecordAlert.mockResolvedValue(undefined);
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { amountCents: 0 },
    });
    // N-2 [run-8 #4]: default a correct CONNECT+CLOSED cycle so the transfer job's
    // execution-boundary route assert is transparent to a legitimate send.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "CONNECT",
      status: "CLOSED",
    });
    armLockCapture();
  });

  const refundedCharge = {
    id: "ch_rc",
    payment_intent: "pi_rc",
    refunded: true,
    amount_refunded: 500_000,
  } as unknown as import("stripe").Stripe.Charge;

  const dispute = {
    charge: { id: "ch_dc", payment_intent: "pi_dc" },
  } as unknown as import("stripe").Stripe.Dispute;

  // ── I-4: the refund halt acquires the per-funding lock as its FIRST statement ──
  it("I-4: haltFundingOnRefund takes the per-funding advisory lock BEFORE it reads/writes any state", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_lock", payCycleId: "cycle-lock" },
    ]);

    await handleFundingChargeRefunded(refundedCharge);

    // The lock was acquired on THIS funding's key (not the campaign/boundary key).
    expect(lockKeysAcquired()).toContain("pay-cycle-funding:f_lock");
    // ...and it was the FIRST statement in the tx — before the funding CAS flip. If the
    // lock were taken AFTER the read/write (or not at all), a refund could interleave with
    // an in-flight transfer send. Compare invocation order: lock < funding.updateMany.
    const lockOrder = txExecuteRaw.mock.invocationCallOrder[0];
    const flipOrder =
      mockPrisma.payCycleFunding.updateMany.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(flipOrder);
  });

  // ── I-4: a refund NEVER reverses an ALREADY-SENT transfer (transfer won the race) ──
  it("I-4: when the transfer already sent (TRANSFERRED), the refund halt matches only PENDING/INELIGIBLE and reverses nothing", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_sent", payCycleId: "cycle-sent" },
    ]);
    // The funding still flips REFUNDED (the ACH debit was clawed back)...
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    // ...but the only transfer is already TRANSFERRED, so the halt query (PENDING/INELIGIBLE
    // ONLY) matches zero rows. Money already left the platform is NOT clawed by us.
    mockPrisma.payoutTransfer.updateMany.mockImplementation(
      async (args: { where?: { transferStatus?: { in?: string[] } } }) => {
        const inSet = args?.where?.transferStatus?.in ?? [];
        // Sanity: the halt must never target already-initiated states.
        expect(inSet).not.toContain("TRANSFERRED");
        expect(inSet).not.toContain("PROCESSING");
        return { count: 0 };
      },
    );

    await handleFundingChargeRefunded(refundedCharge);

    // The halt query targeted EXACTLY the unsent states.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payCycleFundingId: "f_sent",
          transferStatus: { in: ["PENDING", "INELIGIBLE"] },
        }),
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
    // Alert reports the funding moved REFUNDED but ZERO transfers halted (the sent one stands).
    const alert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_REFUNDED",
    );
    expect(alert).toBeDefined();
    expect((alert![0] as { context?: { transfersHalted?: number } }).context)
      .toMatchObject({ transfersHalted: 0, fundingFlippedToRefunded: 1 });
  });

  // ── I-5: DISPUTED → REFUNDED is allowed (a dispute-first funding still records the clawback) ──
  it("I-5: a refund on a DISPUTED funding flips DISPUTED→REFUNDED and the alert wording says 'moved to REFUNDED'", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_disp", payCycleId: "cycle-disp" },
    ]);
    // CAS source set includes DISPUTED → the flip matches (count 1).
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    // K-4: status-based wording. before-read = DISPUTED (a dispute landed first), after-read
    // = REFUNDED (the CAS moved it) → "moved to REFUNDED".
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "DISPUTED" })
      .mockResolvedValueOnce({ status: "REFUNDED" });

    await handleFundingChargeRefunded(refundedCharge);

    // Source set proves DISPUTED is an allowed predecessor of REFUNDED.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "f_disp",
          status: {
            in: [
              "PAYMENT_PROCESSING",
              "PAYMENT_SUCCEEDED",
              "FUNDS_AVAILABLE",
              "DISPUTED",
            ],
          },
        }),
        data: { status: "REFUNDED" },
      }),
    );
    const alert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_REFUNDED",
    );
    expect((alert![0] as { message: string }).message).toContain(
      "Funding moved to REFUNDED",
    );
    expect((alert![0] as { context?: { fundingFlippedToRefunded?: number } }).context)
      .toMatchObject({ fundingFlippedToRefunded: 1 });
  });

  // ── I-5: an idempotent refund redelivery (already REFUNDED) claims NO status change ──
  it("I-5: a refund whose CAS matches nothing (already REFUNDED) uses the idempotent wording, never 'moved to REFUNDED'", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_idem", payCycleId: "cycle-idem" },
    ]);
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    // K-4: the funding is ALREADY REFUNDED (before AND after) → idempotent-redelivery wording.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "REFUNDED" })
      .mockResolvedValueOnce({ status: "REFUNDED" });

    await handleFundingChargeRefunded(refundedCharge);

    const alert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_REFUNDED",
    );
    const message = (alert![0] as { message: string }).message;
    expect(message).toContain("ALREADY REFUNDED");
    expect(message).not.toContain("moved to REFUNDED");
    expect((alert![0] as { context?: { fundingFlippedToRefunded?: number } }).context)
      .toMatchObject({ fundingFlippedToRefunded: 0 });
  });

  // ── I-5: a LATE dispute can NEVER regress a REFUNDED funding back to DISPUTED ──
  it("I-5: a dispute arriving AFTER a refund leaves the funding REFUNDED (CAS matches 0) and alerts 'NOT regressed to DISPUTED'", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_late", payCycleId: "cycle-late" },
    ]);
    // The funding is ALREADY REFUNDED, so the monotonic CAS `{ status: { not: REFUNDED } }`
    // matches nothing → count 0 → the dispute must NOT claim it flipped DISPUTED.
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 0 });
    // K-4: both status reads see REFUNDED (the refund won) → transitioned FALSE, "NOT
    // regressed to DISPUTED" wording — derived from actual status, not the row count.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "REFUNDED" })
      .mockResolvedValueOnce({ status: "REFUNDED" });

    const res = await handleFundingChargeDisputeCreated(dispute);

    // The CAS is monotonic: it can only move a NON-REFUNDED funding.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "f_late", status: { not: "REFUNDED" } },
        data: { status: "DISPUTED" },
      }),
    );
    const baseAlert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_DISPUTED",
    );
    expect(baseAlert).toBeDefined();
    const message = (baseAlert![0] as { message: string }).message;
    expect(message).toContain("ALREADY REFUNDED");
    expect(message).toContain("NOT regressed to DISPUTED");
    expect(
      (baseAlert![0] as { context?: { transitionedToDisputed?: boolean } }).context,
    ).toMatchObject({ transitionedToDisputed: false });
    // Still returns the matched-funding count so the webhook's reversal suppression holds.
    expect(res).toEqual({ count: 1 });
  });

  // ── L-4: the DISPUTE handler acquires the per-funding lock (symmetry with refund) ──
  it("L-4: handleFundingChargeDisputeCreated takes the per-funding advisory lock BEFORE its before-read (serialises with the refund path)", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_l4", payCycleId: "cycle-l4" },
    ]);
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    // A normal dispute: before-read = FUNDS_AVAILABLE, after-read = DISPUTED.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "DISPUTED" });

    await handleFundingChargeDisputeCreated(dispute);

    // The lock was acquired on THIS funding's key — the SAME key haltFundingOnRefund uses,
    // so the dispute's before/after reads now serialise against a concurrent refund.
    expect(lockKeysAcquired()).toContain("pay-cycle-funding:f_l4");
    // ...and it was taken BEFORE the funding CAS (lock-first, mirroring the refund handler).
    const lockOrder = txExecuteRaw.mock.invocationCallOrder[0];
    const flipOrder =
      mockPrisma.payCycleFunding.updateMany.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(flipOrder);
  });

  it("L-4: the single-writer dispute case is unchanged — a clean non-REFUNDED→DISPUTED move still reports transitioned TRUE under the lock", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_l4b", payCycleId: "cycle-l4b" },
    ]);
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "DISPUTED" });

    const res = await handleFundingChargeDisputeCreated(dispute);

    const baseAlert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_DISPUTED",
    );
    expect(
      (baseAlert![0] as { context?: { transitionedToDisputed?: boolean } }).context,
    ).toMatchObject({ transitionedToDisputed: true });
    // The money-state transition is unchanged — still a CAS scoped to { not: REFUNDED }.
    expect(mockPrisma.payCycleFunding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "f_l4b", status: { not: "REFUNDED" } },
        data: { status: "DISPUTED" },
      }),
    );
    expect(res).toEqual({ count: 1 });
  });

  // ── I-4 + K-1: the transfer job DURABLY commits the PROCESSING claim under the
  //    per-funding lock in its OWN short tx, then sends OUTSIDE the lock/tx ──
  it("I-4/K-1: the transfer job acquires the per-funding lock, commits the PROCESSING claim in a short tx, and calls createTransfer AFTER that tx (never inside it)", async () => {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
              {
                id: "pt_lock",
                payCycleId: "cycle-tx",
                payCycleFundingId: "f_tx",
                userId: "creator-tx",
                amountCents: 9_920,
                idempotencyKey: "payout:cycle-tx:creator-tx",
                funding: { payCycleId: "cycle-tx" },
                user: {
                  connectedPayoutAccount: {
                    stripeAccountId: "acct_tx",
                    status: "READY",
                    payoutsEnabled: true,
                    transfersActive: true,
                  },
                },
              },
            ]
          : [],
    );
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_tx",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    // The FRESH under-lock re-read finds the funding still available → send proceeds.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_lock" });

    // Capture the tx options so we can prove the hold time budgets the Stripe call.
    const txOpts: unknown[] = [];
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown, opts?: unknown) => {
        txOpts.push(opts);
        return fn({ ...mockPrisma, $executeRaw: txExecuteRaw });
      },
    );

    await runStripeConnectTransferJob();

    // The lock was taken on the funding key inside the durable-claim tx.
    expect(lockKeysAcquired()).toContain("pay-cycle-funding:f_tx");
    // K-1: the claim tx is a SHORT critical section — its budget no longer has to span the
    // Stripe call (which now runs outside it), so it uses the 15s budget, not the old 30s.
    expect(txOpts).toContainEqual(
      expect.objectContaining({ timeout: 15_000, maxWait: 5_000 }),
    );
    expect(txOpts).not.toContainEqual(
      expect.objectContaining({ timeout: 30_000 }),
    );
    // K-1 CORE: the PENDING→PROCESSING claim (first updateMany) is COMMITTED before the Stripe
    // send — durable intent before the side effect. If the claim were still inside the send tx
    // (the F-I4 regression), a crash after Stripe accepts would roll it back to PENDING.
    const claimOrder =
      mockPrisma.payoutTransfer.updateMany.mock.invocationCallOrder[0];
    const sendOrder = mockCreateTransfer.mock.invocationCallOrder[0];
    expect(claimOrder).toBeLessThan(sendOrder);
    // The transfer actually fired (funding was available under the lock).
    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 9_920,
        destinationAccountId: "acct_tx",
        idempotencyKey: "payout:cycle-tx:creator-tx",
      }),
    );
  });
});

describe("K-1 — durable PROCESSING claim BEFORE the Stripe call (F-I4 regression close)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRecordAlert.mockResolvedValue(undefined);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    mockPrisma.payCycleFunding.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payoutTransfer.findMany.mockResolvedValue([]);
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.connectedPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
    mockStripe.transfers.list.mockResolvedValue({ data: [] });
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_k1",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
    // N-2 [run-8 #4]: default a correct CONNECT+CLOSED cycle so the transfer job's
    // execution-boundary route assert is transparent to a legitimate send.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "CONNECT",
      status: "CLOSED",
    });
  });

  // A PENDING row selected by the main scan, with its funding id set (K-1 locks on it).
  function armPendingRow(id: string) {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [
              {
                id,
                payCycleId: "cycle-k1",
                payCycleFundingId: "f_k1",
                userId: "creator-k1",
                amountCents: 9_920,
                idempotencyKey: "payout:cycle-k1:creator-k1",
                funding: { payCycleId: "cycle-k1" },
                user: {
                  connectedPayoutAccount: {
                    stripeAccountId: "acct_k1",
                    status: "READY",
                    payoutsEnabled: true,
                    transfersActive: true,
                  },
                },
              },
            ]
          : [],
    );
  }

  it("Stripe ACCEPTS then the recording is LOST (crash-analog) → the row stays PROCESSING, is NEVER reset to PENDING, and the divergence is alerted", async () => {
    armPendingRow("pt_k1_crash");
    mockCreateTransfer.mockResolvedValue({ id: "tr_k1_crash" });
    // The claim (data PROCESSING) commits; the TRANSFERRED recording write is lost.
    mockPrisma.payoutTransfer.updateMany.mockImplementation(
      async (args: { data?: { transferStatus?: string } }) => {
        if (args?.data?.transferStatus === "TRANSFERRED") {
          throw new Error("connection reset while recording");
        }
        return { count: 1 };
      },
    );

    // The recording failure is caught (not thrown) — the tick continues.
    await expect(runStripeConnectTransferJob()).resolves.toBeDefined();

    // Exactly one send; the durable claim was committed before it.
    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    const claimOrder =
      mockPrisma.payoutTransfer.updateMany.mock.invocationCallOrder[0];
    expect(claimOrder).toBeLessThan(
      mockCreateTransfer.mock.invocationCallOrder[0],
    );
    // CRITICAL (K-1): the row is NEVER reset to PENDING after Stripe accepted — that was the
    // F-I4 double-transfer path. Mutation-smoke: remove the durable pre-claim and this holds.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // The created-but-unrecorded divergence is surfaced for recoverStalledTransfers.
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE" &&
        /CREATED but recording it failed/.test((c[0] as { message: string }).message),
    );
    expect(alert).toBeDefined();
  });

  it("a durably-claimed row (claim matches 0 because it is already PROCESSING) is NOT re-sent — zero createTransfer", async () => {
    armPendingRow("pt_k1_inflight");
    // The PENDING→PROCESSING claim matches 0 rows: the row was already claimed PROCESSING by
    // an earlier tick (durable). A refund committing AFTER that claim leaves it PROCESSING
    // (in-flight), never PENDING — so this scan can never re-send it.
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 0 });
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_BE_CALLED" });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).not.toHaveBeenCalled();
  });

  it("refund commits BEFORE the durable claim (funding re-read under the lock sees REFUNDED) → skip, ZERO createTransfer, no PROCESSING claim", async () => {
    armPendingRow("pt_k1_refund_first");
    // The under-lock FRESH re-read finds the funding REFUNDED (a charge.refunded won the lock).
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({ status: "REFUNDED" });
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_BE_CALLED" });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).not.toHaveBeenCalled();
    // No PROCESSING claim was made against the clawed-back funding.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_k1_refund_first", transferStatus: "PENDING" },
        data: expect.objectContaining({ transferStatus: "PROCESSING" }),
      }),
    );
  });

  it("DEFINITE not-created + a refund landed while the lock was released → the reset re-checks funding and terminalizes FAILED, NEVER re-arms PENDING", async () => {
    armPendingRow("pt_k1_definite_refund");
    // Three funding reads on the send path now: (1) TX1 claim, (2) L-1 pre-send re-read,
    // (3) the definite-fail post-send re-read. This scenario is "the refund lands DURING
    // the createTransfer network call" — the irreducible sub-gap L-1 acknowledges — so the
    // first two reads see FUNDS_AVAILABLE (send proceeds) and only the post-send re-read
    // sees REFUNDED (terminalize FAILED, never re-arm PENDING).
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "REFUNDED" });
    mockCreateTransfer.mockRejectedValue(
      Object.assign(new Error("No such destination"), {
        type: "StripeInvalidRequestError",
      }),
    );

    await expect(runStripeConnectTransferJob()).rejects.toThrow(
      "No such destination",
    );

    // NEVER re-armed to PENDING against clawed-back money.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_k1_definite_refund",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // Terminalized FAILED exactly as the refund halt would have.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_k1_definite_refund",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: {
          transferStatus: "FAILED",
          failureReason: expect.stringContaining("refunded"),
        },
      }),
    );
  });

  it("DEFINITE not-created with the funding STILL available → resets PROCESSING→PENDING for a fresh idempotency-keyed retry", async () => {
    armPendingRow("pt_k1_definite_ok");
    // Both the claim re-read and the reset re-read see FUNDS_AVAILABLE (default mock).
    mockCreateTransfer.mockRejectedValue(
      Object.assign(new Error("amount invalid"), {
        type: "StripeInvalidRequestError",
      }),
    );

    await expect(runStripeConnectTransferJob()).rejects.toThrow("amount invalid");

    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith({
      where: {
        id: "pt_k1_definite_ok",
        transferStatus: "PROCESSING",
        stripeTransferId: null,
      },
      data: { transferStatus: "PENDING", failureReason: "amount invalid" },
    });
  });

  it("recovery adopts a durable PROCESSING/null row by its transfer metadata — no blind re-send", async () => {
    // No PENDING rows; ONE stalled PROCESSING/null row that DID reach Stripe last tick.
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PROCESSING"
          ? [
              {
                id: "pt_k1_recover",
                payCycleId: "cycle-k1",
                amountCents: 9_920,
                funding: { payCycleId: "cycle-k1" },
                user: {
                  connectedPayoutAccount: { stripeAccountId: "acct_k1" },
                },
              },
            ]
          : [],
    );
    // Stripe HAS the transfer (the durable claim's send did land) — matched by our metadata.
    mockStripe.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_k1_recovered",
          destination: "acct_k1",
          amount: 9_920,
          metadata: { payoutTransferId: "pt_k1_recover" },
        },
      ],
      has_more: false,
    });

    await runStripeConnectTransferJob();

    // Adopted the EXISTING transfer — createTransfer is never called (no double-send).
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_k1_recover",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: expect.objectContaining({
          stripeTransferId: "tr_k1_recovered",
          transferStatus: "TRANSFERRED",
        }),
      }),
    );
  });

  // ── L-1: FINAL funding re-read immediately BEFORE createTransfer ──────────────
  // A refund committing in the lock-free [TX1-commit, createTransfer] window flips the
  // funding REFUNDED but does NOT halt this PROCESSING row (haltFundingOnRefund only
  // touches PENDING/INELIGIBLE). L-1 re-reads the funding FRESH after the durable claim
  // and, if it is no longer FUNDS_AVAILABLE, SKIPS the send and terminalizes the row
  // PROCESSING→FAILED (never PENDING → no crash-double-transfer reintro).
  it("L-1: a refund committing between the durable claim and the send → NO createTransfer, row terminalized FAILED (never PENDING)", async () => {
    armPendingRow("pt_l1_refund");
    // Read 1 (TX1 claim) = available → claim succeeds; read 2 (L-1 pre-send) = REFUNDED.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "REFUNDED" });
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_BE_SENT" });

    await runStripeConnectTransferJob();

    // The send is SKIPPED against clawed-back funds.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    // The durably-claimed PROCESSING row is terminalized FAILED with the refund reason.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_l1_refund",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: {
          transferStatus: "FAILED",
          failureReason: expect.stringContaining("refunded"),
        },
      }),
    );
    // CRITICAL (no crash-double-transfer reintro): the L-1 skip NEVER resets to PENDING.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
    // The claim DID fire before L-1 caught the refund (TX1 committed PENDING→PROCESSING).
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_l1_refund", transferStatus: "PENDING" },
        data: { transferStatus: "PROCESSING", failureReason: null },
      }),
    );
  });

  it("L-1: a DISPUTE (funding no longer FUNDS_AVAILABLE) in the same window also skips the send and terminalizes FAILED", async () => {
    armPendingRow("pt_l1_dispute");
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "DISPUTED" });
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_BE_SENT" });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_l1_dispute",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "PENDING" }),
      }),
    );
  });

  it("L-1 HAPPY: funding still FUNDS_AVAILABLE at BOTH the claim and the final re-read → the send proceeds normally", async () => {
    armPendingRow("pt_l1_ok");
    // Both reads (TX1 claim + L-1 pre-send) see FUNDS_AVAILABLE → the send fires.
    mockPrisma.payCycleFunding.findUnique.mockReset();
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" });
    mockCreateTransfer.mockResolvedValue({ id: "tr_l1_ok" });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    // The row was NOT terminalized FAILED on the happy path.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
  });

  // ── P-4: kill-switch FINAL gate (re-read AFTER TX2, before createTransfer) ────
  // enabled() is read three times on a send path: job-start, per-row pre-claim, and the NEW
  // final send gate. Before P-4 the last enabled() read was the per-row pre-claim, leaving a
  // ~30s window (TX1 15s + TX2 15s) in which an admin flipping Connect OFF still reached
  // createTransfer and moved money.
  it("P-4: the kill switch flipped OFF at the FINAL gate (after the durable claim + pre-send checks) → NO createTransfer, the claim is REVERTED to PENDING, and a halt is alerted", async () => {
    armPendingRow("pt_p4_off");
    mockGetStripeConnectEnabled.mockReset();
    mockGetStripeConnectEnabled
      .mockResolvedValueOnce(true) // job-start gate
      .mockResolvedValueOnce(true) // per-row pre-claim gate
      .mockResolvedValueOnce(false); // FINAL send gate → halt
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_BE_SENT" });

    await runStripeConnectTransferJob();

    // No money moved: the final gate caught the OFF toggle before createTransfer.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    // The durably-claimed PROCESSING row is REVERTED to PENDING (money untouched → resumes when
    // re-enabled) — NOT terminalized FAILED (that is the refund/clawback path; funds are fine).
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_p4_off",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: { transferStatus: "PENDING", failureReason: null },
      }),
    );
    // The claim DID commit first (PENDING→PROCESSING) before the final gate reverted it.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_p4_off", transferStatus: "PENDING" },
        data: { transferStatus: "PROCESSING", failureReason: null },
      }),
    );
    // HALTED, never FAILED — no FAILED terminalization anywhere on this path.
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ transferStatus: "FAILED" }),
      }),
    );
    // A kill-switch halt is surfaced for the operator.
    const halt = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_KILLED_BY_SWITCH",
    );
    expect(halt).toBeDefined();
    expect(halt![0]).toEqual(
      expect.objectContaining({
        severity: "WARN",
        entityType: "payoutTransfer",
        entityId: "pt_p4_off",
        context: expect.objectContaining({ haltedByKillSwitch: true }),
      }),
    );
  });

  it("P-4 regression control: the kill switch ON at the final gate → the transfer proceeds unchanged, no halt alert, no PENDING revert", async () => {
    armPendingRow("pt_p4_on");
    mockGetStripeConnectEnabled.mockResolvedValue(true); // ON for all three reads
    mockCreateTransfer.mockResolvedValue({ id: "tr_p4_on" });

    await runStripeConnectTransferJob();

    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    expect(
      mockRecordAlert.mock.calls.filter(
        (c) =>
          (c[0] as { code?: string }).code === "STRIPE_CONNECT_KILLED_BY_SWITCH",
      ),
    ).toHaveLength(0);
    // The claim was NOT reverted to PENDING (the send proceeded).
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: { transferStatus: "PENDING", failureReason: null },
      }),
    );
  });

  it("P-4 (L-2 linkage): the final send gate reads the toggle FRESH ({ fresh: true }) so a missing SiteSettings row (fail-CLOSED to OFF, proven in site-settings.test.ts) halts within one tick, never a stale cached ON", async () => {
    armPendingRow("pt_p4_absent");
    // A genuinely-absent SiteSettings row fails CLOSED to false at getStripeConnectEnabled (L-2 —
    // covered by lib/__tests__/site-settings.test.ts). Here we prove the worker's final gate reads
    // it FRESH (never the 30s-stale cache, which could still read ON) and halts on the false.
    mockGetStripeConnectEnabled.mockReset();
    mockGetStripeConnectEnabled
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false); // the L-2 fail-closed result of a missing row at the gate
    mockCreateTransfer.mockResolvedValue({ id: "SHOULD_NOT_BE_SENT" });

    await runStripeConnectTransferJob();

    // The gate read the toggle FRESH (so an admin OFF — or a missing row — halts within one tick).
    expect(mockGetStripeConnectEnabled).toHaveBeenCalledWith({ fresh: true });
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_p4_absent",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: { transferStatus: "PENDING", failureReason: null },
      }),
    );
    const halt = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_KILLED_BY_SWITCH",
    );
    expect(halt).toBeDefined();
  });

  // ── P-8: the definite-not-created recovery branch splits DISPUTED vs REFUNDED ──
  it("P-8: a DEFINITE not-created error with the funding DISPUTED (not refunded) at the post-send re-read → terminalized FAILED with the DISPUTED reason, not the refunded reason", async () => {
    armPendingRow("pt_p8_disputed");
    // Three funding reads: TX1 claim + L-1 pre-send see FUNDS_AVAILABLE (send proceeds); the
    // definite-fail post-send re-read sees DISPUTED (a chargeback landed during createTransfer).
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "DISPUTED" });
    mockCreateTransfer.mockRejectedValue(
      Object.assign(new Error("No such destination"), {
        type: "StripeInvalidRequestError",
      }),
    );

    await expect(runStripeConnectTransferJob()).rejects.toThrow(
      "No such destination",
    );

    // Terminalized FAILED with the DISPUTED reason — NEVER re-armed PENDING.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_p8_disputed",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: {
          transferStatus: "FAILED",
          failureReason: expect.stringContaining("disputed"),
        },
      }),
    );
    // The REFUNDED reason was NOT used (pre-P-8 this branch stamped it unconditionally → RED).
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureReason: expect.stringContaining("refunded"),
        }),
      }),
    );
  });

  it("P-8 regression control: a DEFINITE not-created error with the funding REFUNDED still uses the refunded reason (the split preserves the original path)", async () => {
    armPendingRow("pt_p8_refunded");
    mockPrisma.payCycleFunding.findUnique
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "FUNDS_AVAILABLE" })
      .mockResolvedValueOnce({ status: "REFUNDED" });
    mockCreateTransfer.mockRejectedValue(
      Object.assign(new Error("No such destination"), {
        type: "StripeInvalidRequestError",
      }),
    );

    await expect(runStripeConnectTransferJob()).rejects.toThrow(
      "No such destination",
    );

    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "pt_p8_refunded",
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: {
          transferStatus: "FAILED",
          failureReason: expect.stringContaining("refunded"),
        },
      }),
    );
  });
});

describe("F4 — handleFundingChargeDisputeClosed alerts on resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRecordAlert.mockResolvedValue(undefined);
    mockStripe.charges.retrieve.mockResolvedValue({
      id: "ch_d",
      payment_intent: "pi_d",
    });
  });

  it("records a resolution alert (lost → ERROR) for each matched funding and returns the count", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_d", payCycleId: "cycle-d" },
    ]);

    const res = await handleFundingChargeDisputeClosed({
      id: "dp_1",
      charge: "ch_d",
      status: "lost",
    } as unknown as import("stripe").Stripe.Dispute);

    expect(res).toEqual({ count: 1 });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_CONNECT_FUNDING_DISPUTE_CLOSED",
        severity: "ERROR",
        entityType: "payCycle",
        entityId: "cycle-d",
        context: expect.objectContaining({ disputeStatus: "lost" }),
      }),
    );
  });

  it("a WON dispute is alerted at lower (WARN) severity — still visible, still no auto-resume", async () => {
    mockPrisma.payCycleFunding.findMany.mockResolvedValue([
      { id: "f_d", payCycleId: "cycle-d" },
    ]);

    await handleFundingChargeDisputeClosed({
      id: "dp_2",
      charge: "ch_d",
      status: "won",
    } as unknown as import("stripe").Stripe.Dispute);

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_CONNECT_FUNDING_DISPUTE_CLOSED",
        severity: "WARN",
        context: expect.objectContaining({ disputeStatus: "won" }),
      }),
    );
  });

  it("a charge with no PaymentIntent no-ops (count 0, no alert)", async () => {
    mockStripe.charges.retrieve.mockResolvedValue({ id: "ch_d", payment_intent: null });

    const res = await handleFundingChargeDisputeClosed({
      id: "dp_3",
      charge: "ch_d",
      status: "lost",
    } as unknown as import("stripe").Stripe.Dispute);

    expect(res).toEqual({ count: 0 });
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

describe("F5 — aged PAYMENT_PROCESSING funding with a null PI id is alerted (held, not silently continued)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRecordAlert.mockResolvedValue(undefined);
    mockPrisma.payoutTransfer.groupBy.mockResolvedValue([]);
    mockStripe.transfers.list.mockResolvedValue({ data: [] });
  });

  it("an aged null-PI orphan records STRIPE_CONNECT_STRAND_DETECTED (held, NOT auto-reset)", async () => {
    mockPrisma.payCycleFunding.findMany.mockImplementation(
      async (args: {
        where?: { stripePaymentIntentId?: unknown; updatedAt?: unknown };
      }) => {
        const w = args?.where ?? {};
        // F5 aged query: null PI AND an updatedAt cutoff.
        if (w.stripePaymentIntentId === null && w.updatedAt) {
          return [{ id: "f-aged", payCycleId: "cycle-aged" }];
        }
        // Backfill pre-pass (null PI, no cutoff) + main settle scan (PI not null): none.
        return [];
      },
    );

    await runStripeConnectFundingReconciliation();

    const strand = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_STRAND_DETECTED" &&
        (c[0] as { entityId?: string }).entityId === "cycle-aged",
    );
    expect(strand).toBeDefined();
    expect(strand![0]).toEqual(
      expect.objectContaining({
        entityType: "payCycle",
        context: expect.objectContaining({
          aged: true,
          held: true,
          missingPaymentIntentId: true,
        }),
      }),
    );
    // HELD — never blindly reset to PENDING (that could double-debit).
    expect(mockPrisma.payCycleFunding.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PENDING" }) }),
    );
  });
});

describe("F6 — payout tracking polls Stripe for stale IN_TRANSIT transfers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRecordAlert.mockResolvedValue(undefined);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockStripe.balanceTransactions.list.mockResolvedValue({ data: [], has_more: false });
  });

  function bootstrapAndStale() {
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { payoutStatus?: unknown } }) => {
        const ps = args?.where?.payoutStatus;
        if (ps === "UNKNOWN") return [{ id: "pt_boot" }];
        if (ps === "IN_TRANSIT")
          return [
            {
              id: "pt_stale",
              user: {
                connectedPayoutAccount: { stripeAccountId: "acct_stale" },
              },
            },
          ];
        return [];
      },
    );
  }

  it("bootstraps TRANSFERRED+UNKNOWN → IN_TRANSIT AND polls payouts.list for the stale account", async () => {
    bootstrapAndStale();
    mockStripe.payouts.list.mockResolvedValue({
      data: [{ id: "po_1", status: "paid" }],
    });

    await runStripeConnectPayoutTracking();

    // Bootstrap flip.
    expect(mockPrisma.payoutTransfer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { payoutStatus: "IN_TRANSIT" },
      }),
    );
    // F6: it ACTUALLY polls Stripe for the stale account (the pre-H bug: it never did).
    // I-6: the list is now windowed (created[gte]) and paginated, not "newest 100".
    expect(mockStripe.payouts.list).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 100,
        created: { gte: expect.any(Number) },
      }),
      { stripeAccount: "acct_stale" },
    );
    // A paid payout drives the settlement correlation path.
    expect(mockStripe.balanceTransactions.list).toHaveBeenCalled();
  });

  it("a payouts.list failure records a divergence alert and does not silently drop the stale transfers", async () => {
    bootstrapAndStale();
    mockStripe.payouts.list.mockRejectedValue(new Error("stripe 503"));

    const res = await runStripeConnectPayoutTracking();

    expect(
      mockRecordAlert.mock.calls.some(
        (c) =>
          (c[0] as { code?: string }).code === "STRIPE_RECONCILIATION_DIVERGENCE",
      ),
    ).toBe(true);
    expect(res.skipped).toBeGreaterThanOrEqual(1);
  });
});

describe("I-6 — payout tracking: toggle-independent, oldest-first, paginated, unmatched alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRecordAlert.mockResolvedValue(undefined);
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    // Default: a paid payout correlates to no transfer (empty balance-tx batch) unless a
    // test overrides — keeps the settlement path reachable without wiring correlation.
    mockStripe.balanceTransactions.list.mockResolvedValue({
      data: [],
      has_more: false,
    });
  });

  // where-aware payoutTransfer.findMany covering the THREE reads the tracker issues:
  // (bootstrap: payoutStatus UNKNOWN), (stale: payoutStatus IN_TRANSIT + updatedAt filter),
  // (unmatched re-query: id IN + payoutStatus IN_TRANSIT). Only the last carries an id-IN.
  function trackerFindMany(opts: {
    bootstrap?: Array<{ id: string }>;
    stale?: Array<{ id: string; updatedAt: Date; accountId: string }>;
    stillUnmatched?: Array<{
      id: string;
      payCycleId: string;
      userId: string;
      stripeTransferId: string;
    }>;
  }) {
    const { bootstrap = [], stale = [], stillUnmatched = [] } = opts;
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: {
        where?: { payoutStatus?: unknown; id?: unknown };
      }) => {
        const w = args?.where ?? {};
        if (w.payoutStatus === "UNKNOWN") return bootstrap;
        if (w.id && typeof w.id === "object" && "in" in (w.id as object)) {
          return stillUnmatched;
        }
        if (w.payoutStatus === "IN_TRANSIT") {
          return stale.map((s) => ({
            id: s.id,
            updatedAt: s.updatedAt,
            user: { connectedPayoutAccount: { stripeAccountId: s.accountId } },
          }));
        }
        return [];
      },
    );
  }

  const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000);

  it("I-6: with Connect OFF, tracking STILL polls Stripe and settles — it never initiates money", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    trackerFindMany({
      stale: [{ id: "pt_off", updatedAt: hoursAgo(3), accountId: "acct_off" }],
    });
    mockStripe.payouts.list.mockResolvedValue({
      data: [{ id: "po_off", status: "paid" }],
      has_more: false,
    });

    const res = await runStripeConnectPayoutTracking();

    // Toggle-independent: it polled Stripe even though Connect is OFF (the pre-I gate
    // returned zeros here, freezing already-sent transfers half-settled).
    expect(mockStripe.payouts.list).toHaveBeenCalledWith(
      expect.objectContaining({ created: { gte: expect.any(Number) } }),
      { stripeAccount: "acct_off" },
    );
    // ...but it NEVER creates a transfer — money INITIATION stays gated in the transfer job.
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(res.scanned).toBeGreaterThanOrEqual(1);
  });

  it("I-6: the stale scan is ordered OLDEST-FIRST (a bounded take never starves old transfers)", async () => {
    trackerFindMany({ stale: [] });
    mockStripe.payouts.list.mockResolvedValue({ data: [], has_more: false });

    await runStripeConnectPayoutTracking();

    const staleCall = mockPrisma.payoutTransfer.findMany.mock.calls.find((c) => {
      const w = (c[0] as { where?: { payoutStatus?: unknown } })?.where;
      return w?.payoutStatus === "IN_TRANSIT";
    });
    expect(staleCall).toBeDefined();
    expect((staleCall![0] as { orderBy?: unknown }).orderBy).toEqual({
      updatedAt: "asc",
    });
  });

  it("I-6: paginates past page 1 with a starting_after cursor — a payout beyond the newest 100 is still scanned", async () => {
    trackerFindMany({
      stale: [{ id: "pt_pg", updatedAt: hoursAgo(4), accountId: "acct_pg" }],
    });
    mockStripe.payouts.list
      .mockResolvedValueOnce({
        data: [{ id: "po_a", status: "pending" }],
        has_more: true,
      })
      .mockResolvedValueOnce({
        data: [{ id: "po_b", status: "paid" }],
        has_more: false,
      });

    await runStripeConnectPayoutTracking();

    expect(mockStripe.payouts.list).toHaveBeenCalledTimes(2);
    // Page 2 advanced the cursor to page 1's last id (real "not just newest 100" pagination).
    expect(mockStripe.payouts.list).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ starting_after: "po_a" }),
      { stripeAccount: "acct_pg" },
    );
    // The page-2 PAID payout drove the settlement correlation path (balance-tx lookup).
    expect(mockStripe.balanceTransactions.list).toHaveBeenCalled();
  });

  it("I-6: a stale transfer still IN_TRANSIT after a COMPLETE scan is ALERTED as unmatched (not retried forever silently)", async () => {
    trackerFindMany({
      stale: [{ id: "pt_lost", updatedAt: hoursAgo(6), accountId: "acct_lost" }],
      // After settling, the transfer is STILL IN_TRANSIT — no payout in the window matched it.
      stillUnmatched: [
        {
          id: "pt_lost",
          payCycleId: "cycle-lost",
          userId: "creator-lost",
          stripeTransferId: "tr_lost",
        },
      ],
    });
    // Complete scan: no more pages, nothing correlates.
    mockStripe.payouts.list.mockResolvedValue({
      data: [{ id: "po_other", status: "paid" }],
      has_more: false,
    });

    await runStripeConnectPayoutTracking();

    const unmatched = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { entityType?: string }).entityType === "payoutTransfer" &&
        (c[0] as { entityId?: string }).entityId === "pt_lost",
    );
    expect(unmatched).toBeDefined();
    expect((unmatched![0] as { code?: string }).code).toBe(
      "STRIPE_RECONCILIATION_DIVERGENCE",
    );
    expect((unmatched![0] as { message: string }).message).toContain(
      "UNMATCHED after a COMPLETE scan",
    );
  });

  it("I-6 NEGATIVE: when the payout settles the transfer, NO unmatched alert fires (re-query finds it gone)", async () => {
    trackerFindMany({
      stale: [{ id: "pt_ok", updatedAt: hoursAgo(6), accountId: "acct_ok" }],
      // The settlement moved it out of IN_TRANSIT → the unmatched re-query returns nothing.
      stillUnmatched: [],
    });
    mockStripe.payouts.list.mockResolvedValue({
      data: [{ id: "po_ok", status: "paid" }],
      has_more: false,
    });

    await runStripeConnectPayoutTracking();

    const unmatched = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { entityType?: string }).entityType === "payoutTransfer" &&
        String((c[0] as { message?: string }).message).includes(
          "UNMATCHED after a COMPLETE scan",
        ),
    );
    expect(unmatched).toBeUndefined();
  });

  it("I-6 NEGATIVE: a payouts.list failure is NOT a complete scan — it alerts the poll failure but NEVER a false 'unmatched'", async () => {
    trackerFindMany({
      stale: [{ id: "pt_err", updatedAt: hoursAgo(6), accountId: "acct_err" }],
      // Even if this were re-queried, a failed scan must not consult it.
      stillUnmatched: [
        {
          id: "pt_err",
          payCycleId: "cycle-err",
          userId: "creator-err",
          stripeTransferId: "tr_err",
        },
      ],
    });
    mockStripe.payouts.list.mockRejectedValue(new Error("stripe 503"));

    const res = await runStripeConnectPayoutTracking();

    expect(res.skipped).toBeGreaterThanOrEqual(1);
    // The poll-failure alert fires (entity = the account)...
    expect(
      mockRecordAlert.mock.calls.some(
        (c) =>
          (c[0] as { entityType?: string }).entityType ===
            "connectedPayoutAccount" &&
          (c[0] as { entityId?: string }).entityId === "acct_err",
      ),
    ).toBe(true);
    // ...but the "unmatched after COMPLETE scan" alert must NOT (the scan never completed).
    expect(
      mockRecordAlert.mock.calls.some((c) =>
        String((c[0] as { message?: string }).message).includes(
          "UNMATCHED after a COMPLETE scan",
        ),
      ),
    ).toBe(false);
  });
});

describe("I-7 — ACH fee grossed up to a fixed point (fee on the FINAL debit, not the base)", () => {
  it("collects the fee Stripe charges on the FINAL debit — no under-collection at 47,000¢", () => {
    const base = 47_000;
    const fee = achFeeGrossedUpCents(base);
    // Fixed point: the collected fee equals the fee on (base + fee) — what Stripe assesses.
    expect(fee).toBe(stripeAchFeeCents(base + fee));
    // Strictly MORE than the naive one-pass fee (the pre-I under-collection).
    expect(fee).toBeGreaterThan(stripeAchFeeCents(base));
    // Concretely: one-pass 376¢ under-collects by 4¢; the fixed point is 380¢.
    expect(stripeAchFeeCents(base)).toBe(376);
    expect(fee).toBe(380);
  });

  it("is a true fixed point across a range of bases", () => {
    for (const base of [1, 100, 1_000, 12_345, 47_000, 55_500, 61_000, 62_000]) {
      const fee = achFeeGrossedUpCents(base);
      expect(fee).toBe(stripeAchFeeCents(base + fee));
    }
  });

  it("honours the $5 cap — at/above the cap the fee is flat 500¢ and stable", () => {
    // 0.8% reaches the $5 cap at a base of 62,500¢ (500 / 0.008). At and beyond it, 500¢ flat.
    expect(achFeeGrossedUpCents(62_500)).toBe(500);
    expect(achFeeGrossedUpCents(1_000_000)).toBe(500);
    // Just below the cap it is NOT capped and is still a fixed point.
    const nearCap = achFeeGrossedUpCents(61_000);
    expect(nearCap).toBeLessThanOrEqual(500);
    expect(nearCap).toBe(stripeAchFeeCents(61_000 + nearCap));
  });

  it("returns 0 for a non-positive base", () => {
    expect(achFeeGrossedUpCents(0)).toBe(0);
    expect(achFeeGrossedUpCents(-100)).toBe(0);
  });
});

describe("F8-connect — the kill switch is re-checked before EACH transfer, not once before the loop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      status: "FUNDS_AVAILABLE",
    });
    mockPrisma.payoutTransfer.updateMany.mockResolvedValue({ count: 1 });
    mockStripe.accounts.retrieve.mockResolvedValue({
      id: "acct_x",
      payouts_enabled: true,
      capabilities: { transfers: "active" },
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    mockCreateTransfer.mockResolvedValue({ id: "tr_ok" });
    mockRecordAlert.mockResolvedValue(undefined);
    // N-2 [run-8 #4]: default a correct CONNECT+CLOSED cycle so the transfer job's
    // execution-boundary route assert is transparent to a legitimate send.
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      payoutRoute: "CONNECT",
      status: "CLOSED",
    });
  });

  it("flipping the switch OFF after the first send stops the SECOND row (left PENDING, no second transfer)", async () => {
    // Robust to the exact enabled() call count: ON until the first transfer fires,
    // OFF thereafter.
    mockGetStripeConnectEnabled.mockImplementation(
      async () => mockCreateTransfer.mock.calls.length === 0,
    );
    const row = (id: string, key: string) => ({
      id,
      payCycleId: "cycle-1",
      userId: id,
      payCycleFundingId: "f1",
      amountCents: 5_000,
      idempotencyKey: key,
      funding: { payCycleId: "cycle-1" },
      user: {
        connectedPayoutAccount: {
          stripeAccountId: "acct_x",
          status: "READY",
          payoutsEnabled: true,
          transfersActive: true,
        },
      },
    });
    mockPrisma.payoutTransfer.findMany.mockImplementation(
      async (args: { where?: { transferStatus?: unknown } }) =>
        args?.where?.transferStatus === "PENDING"
          ? [row("pt_a", "payout:cycle-1:pt_a"), row("pt_b", "payout:cycle-1:pt_b")]
          : [],
    );

    await runStripeConnectTransferJob();

    // Exactly ONE transfer fired (the first row); the switch was OFF for the second.
    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "payout:cycle-1:pt_a" }),
    );
    // The second row was never claimed (stays PENDING for a later, re-enabled tick).
    expect(mockPrisma.payoutTransfer.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pt_b", transferStatus: "PENDING" },
      }),
    );
  });
});

// ── Q4 (fix-round Q): wiseEligibleAtClose backfill for pre-migration CLOSED cycles ──
// Raw-SQL migrations are NOT executed under vitest (no live Postgres here), so this suite
// verifies the backfill TWO ways: (1) the actual shipped migration SQL text carries the exact
// predicate, and (2) a TS MIRROR of that predicate marks exactly the rows the pre-P provider-based
// resolveEligiblePayouts would have owned. State clearly: this proves the MIRROR + the shipped SQL
// TEXT, not a live-Postgres execution (logged as a sim-vs-live CONCERN).
describe("Q4 — wiseEligibleAtClose stamping (baseline trigger SQL + mirrored predicate)", () => {
  // The one-shot backfill migration (20260716220000_payout_settlement_provenance) was squashed
  // into the 2026-07-17 baseline; a one-shot data backfill is a no-op on a fresh DB and is NOT
  // carried. The PERSISTENT equivalent a fresh DB keeps is the carried cutover-trigger FUNCTION,
  // whose stamping UPDATE mirrors resolveEligiblePayouts. Assert that carried SQL text.
  const sql = readFileSync(
    join(process.cwd(), "prisma/migrations/20260717000000_baseline/migration.sql"),
    "utf8",
  );
  const executable = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  // Scope to the trigger function's stamping statement (the whole baseline mentions payoutRoute
  // elsewhere, so the NO-payoutRoute check must run on THIS statement, not the entire file).
  const fnUpdate =
    executable.match(
      /UPDATE\s+"Payment"\s+SET\s+"wiseEligibleAtClose"\s*=\s*true[\s\S]*?;/i,
    )?.[0] ?? "";

  it("the baseline's carried cutover trigger stamps the flag with the pre-P provider-based predicate (provider=WISE, status IN PENDING/APPROVED, scoped to the closing cycle, idempotent, NO payoutRoute filter)", () => {
    expect(fnUpdate).not.toBe("");
    expect(fnUpdate).toMatch(/SET\s+"wiseEligibleAtClose"\s*=\s*true/);
    // Scoped to the closing cycle's rows (the trigger fires on the transition INTO CLOSED).
    expect(fnUpdate).toMatch(/"payCycleId"\s*=\s*NEW\."id"/);
    expect(fnUpdate).toMatch(/"provider"\s*=\s*'WISE'/);
    expect(fnUpdate).toMatch(/"status"\s+IN\s+\('PENDING',\s*'APPROVED'\)/);
    // Idempotent (only touches still-default rows).
    expect(fnUpdate).toMatch(/"wiseEligibleAtClose"\s*=\s*false/);
    // Mirrors resolveEligiblePayouts EXACTLY: provider=WISE is the discriminator, so NULL-route
    // legacy cycles are covered — no payoutRoute filter.
    expect(fnUpdate).not.toMatch(/payoutRoute/);
  });

  // TS mirror of the shipped SQL predicate — mirrors resolveEligiblePayouts@9c4a8b8d
  // (provider=WISE AND status IN [PENDING,APPROVED]) scoped to a CLOSED cycle.
  const backfillMarks = (row: {
    provider: string | null;
    status: string;
    cycleStatus: string;
  }): boolean =>
    row.cycleStatus === "CLOSED" &&
    row.provider === "WISE" &&
    (row.status === "PENDING" || row.status === "APPROVED");

  it("the mirrored predicate marks EXACTLY the rows the old provider-based logic would retry, and nothing else", () => {
    // MARKED — Wise-stamped, still-claimable, on a closed cycle (incl. NULL payoutRoute legacy).
    expect(backfillMarks({ provider: "WISE", status: "PENDING", cycleStatus: "CLOSED" })).toBe(true);
    expect(backfillMarks({ provider: "WISE", status: "APPROVED", cycleStatus: "CLOSED" })).toBe(true);

    // NOT marked — a non-Wise lane (the old batch never owned these).
    expect(backfillMarks({ provider: "PAYPAL", status: "PENDING", cycleStatus: "CLOSED" })).toBe(false);
    expect(backfillMarks({ provider: null, status: "PENDING", cycleStatus: "CLOSED" })).toBe(false);
    // NOT marked — statuses the old resolveEligiblePayouts did NOT accept (already sent/settled/failed).
    expect(backfillMarks({ provider: "WISE", status: "SENT", cycleStatus: "CLOSED" })).toBe(false);
    expect(backfillMarks({ provider: "WISE", status: "CONFIRMED", cycleStatus: "CLOSED" })).toBe(false);
    expect(backfillMarks({ provider: "WISE", status: "FAILED", cycleStatus: "CLOSED" })).toBe(false);
    // NOT marked — cycle not yet CLOSED (its close tx will stamp the frozen set going forward).
    expect(backfillMarks({ provider: "WISE", status: "PENDING", cycleStatus: "OPEN" })).toBe(false);
    expect(backfillMarks({ provider: "WISE", status: "PENDING", cycleStatus: "PAID" })).toBe(false);
  });
});
