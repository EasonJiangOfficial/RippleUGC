/**
 * B2 — refund/dispute visibility for PLATFORM (plan + portfolio) charges.
 *
 * Corrected contract (gate round): the Connect-vs-platform split is decided by
 * `event.account`, NOT by "did a funding row match".
 *   - `event.account` SET  → Connect / connected-account reversal. The funding
 *     worker owns disputes; refunds are the connected account's own activity.
 *     No platform plan/portfolio alert.
 *   - `event.account` UNSET → PLATFORM charge. Match a Portfolio one-time charge
 *     by `stripePaymentIntentId` first (suppressing the intentional
 *     entitled-owner refund where `paidAt` is null), else a plan subscription
 *     charge by the User's `stripeCustomerId`. Alert-only (no auto-downgrade).
 *
 * `charge.refunded` is now retry-on-failure (it has a real handler), so a
 * transient failure returns 500 and Stripe redelivers.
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
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  handleFundingChargeDisputeCreated: (...a: unknown[]) =>
    mockHandleFundingDispute(...a),
  handleConnectedAccountPayoutEvent: vi.fn(),
  handleFundingPaymentIntentFailed: vi.fn(),
  handleFundingPaymentIntentSucceeded: vi.fn(),
  handlePayoutTransferEvent: vi.fn(),
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: vi.fn(),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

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
  mockRecordAlert.mockResolvedValue(undefined);
  mockPortfolioFindFirst.mockResolvedValue(null);
  mockUserFindFirst.mockResolvedValue(null);
});

describe("charge.dispute.created — Connect vs platform split on event.account", () => {
  it("Connect dispute (event.account set) → funding handler, NO plan alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_connect",
      type: "charge.dispute.created",
      account: "acct_123",
      livemode: false,
      data: { object: { id: "dp_conn", charge: "ch_conn" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingDispute).toHaveBeenCalledTimes(1);
    expect(mockHandleFundingDispute).toHaveBeenCalledWith(
      expect.objectContaining({ id: "dp_conn" }),
    );
    // A Connect dispute never resolves a platform entity or fires an alert.
    expect(mockChargeRetrieve).not.toHaveBeenCalled();
    expect(mockPortfolioFindFirst).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("platform subscription dispute (no event.account) → ERROR plan alert, funding handler NOT called", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_platform",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_plan", charge: "ch_plan" } },
    });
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
    // Platform dispute: NOT routed through the funding handler.
    expect(mockHandleFundingDispute).not.toHaveBeenCalled();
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

  it("platform portfolio dispute (PI matches a portfolio) → ERROR portfolio-scoped alert", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_portfolio",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_pf", charge: "ch_pf" } },
    });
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
    expect(mockHandleFundingDispute).not.toHaveBeenCalled();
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
        severity: "WARN",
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
        severity: "WARN",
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
