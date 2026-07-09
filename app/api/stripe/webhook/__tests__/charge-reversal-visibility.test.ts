/**
 * B2 — minimal refund/dispute visibility for PLATFORM (plan + portfolio)
 * charges.
 *
 * A refund or chargeback on a PLAN or Portfolio charge silently leaves the user
 * with paid access. The webhook now:
 *   - handles `charge.refunded` (previously no case) → resolve customer → user
 *     → WARN alert (no auto-downgrade);
 *   - extends `charge.dispute.created`: a dispute that matched NO Connect
 *     funding row is a PLATFORM charge → ERROR alert. A matched Connect FUNDING
 *     dispute is handled by the funding worker and never double-alerts.
 *
 * No plan mutation happens in this round — the alert is the deliverable.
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
    portfolio: { findUnique: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
  },
}));

// Connect ENABLED so charge.dispute.created (a Connect event type) is dispatched
// rather than acked-and-dropped.
vi.mock("@/lib/feature-flags", () => ({ STRIPE_CONNECT_ENABLED: true }));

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

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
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
});

describe("charge.refunded — platform plan/portfolio refund visibility", () => {
  it("resolves customer → user and records ONE WARN alert with the user id", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: { id: "ch_1", customer: "cus_paid", amount_refunded: 2900 },
      },
    });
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
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        entityType: "user",
        entityId: "u_paid",
        context: expect.objectContaining({
          customerId: "cus_paid",
          chargeId: "ch_1",
          plan: "PRO",
          kind: "refunded",
        }),
      }),
    );
  });

  it("unknown customer (no user maps) → no alert, no crash, 200", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_unknown",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_2", customer: "cus_stranger" } },
    });
    mockUserFindFirst.mockResolvedValue(null);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserFindFirst).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("charge with NO customer → skipped before any lookup, no alert, 200", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_refund_nocust",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_3" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

describe("charge.dispute.created — platform vs Connect funding", () => {
  it("PLATFORM dispute (no funding row matched) → ERROR alert for the user", async () => {
    mockHandleFundingDispute.mockResolvedValue({ count: 0 }); // not a funding charge
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_platform",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_1", charge: "ch_plan" } },
    });
    mockChargeRetrieve.mockResolvedValue({ id: "ch_plan", customer: "cus_paid" });
    mockUserFindFirst.mockResolvedValue({
      id: "u_paid",
      plan: "MAX",
      email: "paid@test.com",
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingDispute).toHaveBeenCalledTimes(1);
    expect(mockChargeRetrieve).toHaveBeenCalledWith("ch_plan");
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        entityType: "user",
        entityId: "u_paid",
        context: expect.objectContaining({ kind: "disputed", plan: "MAX" }),
      }),
    );
  });

  it("Connect FUNDING dispute (funding row matched) → NO platform alert (path unchanged)", async () => {
    mockHandleFundingDispute.mockResolvedValue({ count: 1 }); // funding charge
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_funding",
      type: "charge.dispute.created",
      livemode: false,
      data: { object: { id: "dp_2", charge: "ch_funding" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleFundingDispute).toHaveBeenCalledTimes(1);
    // A matched funding dispute never resolves a user or fires a platform alert.
    expect(mockChargeRetrieve).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});
