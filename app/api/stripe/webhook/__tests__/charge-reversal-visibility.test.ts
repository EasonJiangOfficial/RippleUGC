/**
 * B2 + Codex B3 — refund/dispute visibility for PLATFORM (plan + portfolio) charges.
 *
 * Corrected contract (Codex B3): our funding PaymentIntent is created on the
 * PLATFORM account (the fund job calls paymentIntents.create with NO stripeAccount
 * option), so a dispute on OUR ACH funding charge arrives as a PLATFORM event with
 * NO event.account. The dispute split is therefore:
 *   - `event.account` SET   → the connected creator's OWN Stripe activity on their
 *     OWN account. Neither our funding charge nor a platform plan/portfolio charge
 *     → NO-OP (mirrors the charge.refunded connected-account branch).
 *   - `event.account` UNSET → PLATFORM event. Try the FUNDING dispute handler FIRST
 *     (it matches the dispute's charge→payment_intent against PayCycleFunding and
 *     marks it DISPUTED). If a funding row matched (count > 0) we're done. Otherwise
 *     fall through to the platform plan/portfolio alert: match a Portfolio one-time
 *     charge by `stripePaymentIntentId` (suppressing the intentional entitled-owner
 *     refund where `paidAt` is null), else a plan subscription charge by the User's
 *     `stripeCustomerId`. Alert-only (no auto-downgrade).
 *
 * `charge.refunded` is retry-on-failure (it has a real handler), so a transient
 * failure returns 500 and Stripe redelivers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
const mockChargeRetrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: vi.fn(),
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: { retrieve: vi.fn() },
    charges: { retrieve: (...args: unknown[]) => mockChargeRetrieve(...args) },
  },
}));

const mockUserFindFirst = vi.fn();
const mockPortfolioFindFirst = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
// Codex G11(b): alertPlatformChargeReversal now probes for a Connect FUNDING charge
// (by PI) between the portfolio and the plan lookups. These platform-path tests match
// no funding → findFirst null, count 0.
const mockFundingFindFirst = vi.fn();
const mockPayoutTransferCount = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    portfolio: {
      findFirst: (...args: unknown[]) => mockPortfolioFindFirst(...args),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    payCycleFunding: {
      findFirst: (...args: unknown[]) => mockFundingFindFirst(...args),
    },
    payoutTransfer: {
      count: (...args: unknown[]) => mockPayoutTransferCount(...args),
    },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
  },
}));

// Connect ENABLED so charge.dispute.created (a Connect event type) is dispatched
// rather than acked-and-dropped.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => true),
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

const mockInsertLedger = vi.fn();
const mockMarkLedgerProcessed = vi.fn();
vi.mock("@/lib/stripe/event-ledger", () => ({
  insertStripeEventLedger: (...a: unknown[]) => mockInsertLedger(...a),
  markStripeEventLedgerProcessed: (...a: unknown[]) =>
    mockMarkLedgerProcessed(...a),
}));

const mockHandleFundingDispute = vi.fn();
// F3/F4: the route now routes charge.refunded → handleFundingChargeRefunded and
// charge.dispute.closed → handleFundingChargeDisputeClosed BEFORE the platform
// fallback. Mocked here (deep halt/alert behaviour is unit-tested in
// connect-payouts-worker.test.ts) so these platform-path tests can control whether
// a funding match short-circuits the platform reversal alert.
const mockHandleFundingRefunded = vi.fn();
const mockHandleFundingDisputeClosed = vi.fn();
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  handleFundingChargeDisputeCreated: (...a: unknown[]) =>
    mockHandleFundingDispute(...a),
  handleFundingChargeDisputeClosed: (...a: unknown[]) =>
    mockHandleFundingDisputeClosed(...a),
  handleFundingChargeRefunded: (...a: unknown[]) =>
    mockHandleFundingRefunded(...a),
  handleConnectedAccountPayoutEvent: vi.fn(),
  handleFundingPaymentIntentFailed: vi.fn(),
  handleFundingPaymentIntentSucceeded: vi.fn(),
  handlePayoutTransferEvent: vi.fn(),
  rearmIneligibleTransfersOnAccountReady: vi.fn(),
}));

// Escrow epic U2: no-op stub — none of this file's fixtures are escrow
// deposits, and its plain prisma mock has no `escrowDeposit` delegate.
vi.mock("@/lib/escrow/deposits", () => ({
  handleEscrowDepositPaymentIntentProcessing: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentSucceeded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentFailed: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeRefunded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeDisputeCreated: vi.fn(async () => ({ matched: false })),
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: vi.fn(),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

import { POST } from "../route";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

function makeReq(): NextRequest {
  const headers = new Headers({ "stripe-signature": "sig" });
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  delete process.env.STRIPE_SECRET_KEY; // appStripeLivemode() → false
  mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: false });
  mockStripeEventUpdate.mockResolvedValue({});
  mockInsertLedger.mockResolvedValue({ inserted: true, succeeded: false });
  mockMarkLedgerProcessed.mockResolvedValue({});
  mockHandleFundingDispute.mockResolvedValue({ count: 0 });
  // F3/F4 default: no funding match, so charge.refunded / dispute.closed fall
  // through to the platform plan/portfolio reversal path these tests exercise.
  mockHandleFundingRefunded.mockResolvedValue({ count: 0 });
  mockHandleFundingDisputeClosed.mockResolvedValue({ count: 0 });
  mockRecordAlert.mockResolvedValue(undefined);
  mockPortfolioFindFirst.mockResolvedValue(null);
  mockUserFindFirst.mockResolvedValue(null);
  mockFundingFindFirst.mockResolvedValue(null); // not a Connect funding charge
  mockPayoutTransferCount.mockResolvedValue(0);
});

describe("charge.dispute.created — Connect vs platform split on event.account", () => {
  it("Codex B3: a connected-account dispute (event.account SET) is a NO-OP — creator's own dispute, not our funding charge", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_connect",
      type: "charge.dispute.created",
      account: "acct_123",
      livemode: false,
      data: { object: { id: "dp_conn", charge: "ch_conn" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // event.account SET → the creator's OWN activity on their OWN account. Our
    // funding charge lives on the PLATFORM (no event.account), so this must NOT be
    // routed to the funding handler, and it is not a platform plan/portfolio charge
    // either. No handler, no lookup, no alert. Mutation-smoke: route event.account
    // to the funding handler (the old wrong behavior) and this goes RED.
    expect(mockHandleFundingDispute).not.toHaveBeenCalled();
    expect(mockChargeRetrieve).not.toHaveBeenCalled();
    expect(mockPortfolioFindFirst).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("Codex B3: OUR funding dispute (no event.account, funding handler matches) marks DISPUTED and fires NO platform alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_funding",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_fund", charge: "ch_fund" } },
    });
    // A funding row matched → this WAS our platform ACH funding charge.
    mockHandleFundingDispute.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // The funding handler is tried FIRST on a platform-scoped dispute...
    expect(mockHandleFundingDispute).toHaveBeenCalledTimes(1);
    expect(mockHandleFundingDispute).toHaveBeenCalledWith(
      expect.objectContaining({ id: "dp_fund" }),
    );
    // ...and because it matched (count > 0), we short-circuit — NO platform lookup,
    // NO plan/portfolio alert. Mutation-smoke: drop the count>0 short-circuit and a
    // spurious platform alert (or charge retrieve) appears → RED.
    expect(mockChargeRetrieve).not.toHaveBeenCalled();
    expect(mockPortfolioFindFirst).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("platform subscription dispute (no event.account, funding handler no match) → ERROR plan alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_platform",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_plan", charge: "ch_plan" } },
    });
    // No funding row matched → this is a real PLATFORM plan/portfolio charge.
    mockHandleFundingDispute.mockResolvedValue({ count: 0 });
    mockChargeRetrieve.mockResolvedValue({
      id: "ch_plan",
      payment_intent: "pi_plan",
      customer: "cus_paid",
    });
    mockPortfolioFindFirst.mockResolvedValue(null); // PI matches no portfolio
    mockUserFindFirst.mockResolvedValue({
      id: "u_paid",
      plan: "MAX",
      email: "paid@test.com",
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // Codex B3: the funding handler is consulted FIRST (matched nothing)...
    expect(mockHandleFundingDispute).toHaveBeenCalledTimes(1);
    // ...then we fall through to the platform plan alert.
    expect(mockChargeRetrieve).toHaveBeenCalledWith("ch_plan");
    expect(mockPortfolioFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripePaymentIntentId: "pi_plan" },
      }),
    );
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        entityType: "user",
        entityId: "u_paid",
        context: expect.objectContaining({
          kind: "disputed",
          plan: "MAX",
          customerId: "cus_paid",
        }),
      }),
    );
  });

  it("platform portfolio dispute (no event.account, funding no match, PI matches a portfolio) → ERROR portfolio-scoped alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_portfolio",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_pf", charge: "ch_pf" } },
    });
    mockHandleFundingDispute.mockResolvedValue({ count: 0 });
    mockChargeRetrieve.mockResolvedValue({
      id: "ch_pf",
      payment_intent: "pi_pf",
      customer: null,
    });
    mockPortfolioFindFirst.mockResolvedValue({
      id: "pf_1",
      status: "PAID",
      paidAt: new Date("2026-01-01"),
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingDispute).toHaveBeenCalledTimes(1);
    // A matched portfolio short-circuits before the user lookup.
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        entityType: "portfolio",
        entityId: "pf_1",
        context: expect.objectContaining({
          kind: "disputed",
          paymentIntentId: "pi_pf",
        }),
      }),
    );
  });
});

describe("charge.refunded — platform plan/portfolio visibility", () => {
  it("F3: a refund that MATCHES a brand funding charge is routed to handleFundingChargeRefunded and SHORT-CIRCUITS the platform reversal path (no plan/portfolio lookup, no platform alert)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_funding",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: {
          id: "ch_fund",
          payment_intent: "pi_fund",
          customer: "cus_brand",
          amount_refunded: 1000000,
        },
      },
    });
    // The funding handler matched (and, in prod, flipped REFUNDED + halted transfers).
    mockHandleFundingRefunded.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingRefunded).toHaveBeenCalledTimes(1);
    // Dispatch broke on the funding match: the platform plan/portfolio fallback and
    // its user-plan alert are NEVER reached.
    expect(mockPortfolioFindFirst).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("F4: charge.dispute.closed with NO event.account is routed to handleFundingChargeDisputeClosed (not dropped at the default ack)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_closed",
      type: "charge.dispute.closed",
      livemode: false,
      data: { object: { id: "dp_1", charge: "ch_d", status: "lost" } },
    });
    mockHandleFundingDisputeClosed.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingDisputeClosed).toHaveBeenCalledTimes(1);
  });

  it("F4: charge.dispute.closed on a CONNECTED account (event.account set) is a NO-OP — the creator's own dispute", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_closed_conn",
      type: "charge.dispute.closed",
      account: "acct_creator",
      livemode: false,
      data: { object: { id: "dp_2", charge: "ch_d2", status: "won" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingDisputeClosed).not.toHaveBeenCalled();
  });

  it("platform plan refund (no event.account, no portfolio match) → ONE WARN user alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_plan",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: {
          id: "ch_1",
          payment_intent: "pi_1",
          customer: "cus_paid",
          amount_refunded: 2900,
        },
      },
    });
    mockPortfolioFindFirst.mockResolvedValue(null);
    mockUserFindFirst.mockResolvedValue({
      id: "u_paid",
      plan: "PRO",
      email: "paid@test.com",
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { stripeCustomerId: "cus_paid" } }),
    );
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        entityType: "user",
        entityId: "u_paid",
        context: expect.objectContaining({ kind: "refunded", plan: "PRO" }),
      }),
    );
  });

  it("portfolio refund with paidAt null → NO alert (intentional entitled-owner refund), never reaches user lookup", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_pf_free",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_pf_free", payment_intent: "pi_pf_free", customer: null } },
    });
    mockPortfolioFindFirst.mockResolvedValue({
      id: "pf_free",
      status: "PAID",
      paidAt: null,
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockPortfolioFindFirst).toHaveBeenCalledTimes(1);
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("portfolio refund with paidAt set → WARN portfolio-scoped alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_pf_paid",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_pf_paid", payment_intent: "pi_pf_paid", customer: null } },
    });
    mockPortfolioFindFirst.mockResolvedValue({
      id: "pf_paid",
      status: "PAID",
      paidAt: new Date("2026-02-02"),
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        entityType: "portfolio",
        entityId: "pf_paid",
        context: expect.objectContaining({ kind: "refunded" }),
      }),
    );
  });

  it("connected-account refund (event.account set) → NO alert, no lookups", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_connect",
      type: "charge.refunded",
      account: "acct_99",
      livemode: false,
      data: { object: { id: "ch_conn", payment_intent: "pi_c", customer: "cus_c" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockPortfolioFindFirst).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("unknown customer (no portfolio, no user) → no alert, no crash, 200", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_unknown",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_2", payment_intent: "pi_2", customer: "cus_stranger" } },
    });
    mockPortfolioFindFirst.mockResolvedValue(null);
    mockUserFindFirst.mockResolvedValue(null);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("refunded handler failure → retried (500) per the new retry-on-failure policy", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_err",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_err", payment_intent: "pi_err", customer: "cus_err" } },
    });
    mockPortfolioFindFirst.mockResolvedValue(null);
    // Transient DB failure while resolving the plan user → handler throws.
    mockUserFindFirst.mockRejectedValueOnce(new Error("db unavailable"));

    const res = await POST(makeReq());

    // retry-on-failure → 500 so Stripe redelivers rather than dropping the alert.
    expect(res.status).toBe(500);
  });
});
