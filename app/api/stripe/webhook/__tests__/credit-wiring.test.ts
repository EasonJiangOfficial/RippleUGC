/**
 * POST /api/stripe/webhook — the two Hyper Credits seams.
 *
 * This is a DISPATCH test, not a ledger test: the money behaviour lives in
 * lib/credits/__tests__/activation.test.ts and
 * lib/stripe/__tests__/credit-topup.test.ts, both of which run against a real
 * in-memory ledger. What can only be proved HERE is the wiring:
 *
 *   1. plan activation does NOT call the at-activation grant. Owner,
 *      2026-10-23: "Just offer editing services for Pro and Max. Don't offer
 *      any credits." Until then every activation and renewal posted a plan
 *      allotment; the cases below used to assert that call and now assert its
 *      absence (spec change, not a loosened test);
 *   2. a credit-pack Checkout session is routed to the TOPUP handler and does
 *      NOT fall through to the SUBSCRIPTION path (which would try to retrieve a
 *      subscription that a one-time payment does not have).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockPlanForPriceId = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (...a: unknown[]) => mockPlanForPriceId(...a),
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => mockConstructEvent(...a) },
    subscriptions: { retrieve: (...a: unknown[]) => mockSubRetrieve(...a) },
  },
}));

const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: (...a: unknown[]) => mockUserFindMany(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));

const mockGrant = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: (...a: unknown[]) => mockGrant(...a),
}));
const mockPersistLite = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: (...a: unknown[]) => mockPersistLite(...a) }));

const mockTopup = vi.fn(async (..._a: unknown[]) => ({ credited: true }));
vi.mock("@/lib/stripe/credit-topup", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    creditTopupFromCheckoutSession: (...a: unknown[]) => mockTopup(...a),
  };
});

vi.mock("@/lib/campaign-archive", () => ({ restoreCampaignsOnUpgrade: vi.fn() }));
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: vi.fn(),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockRecordAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

import { POST } from "../route";
import { CREDIT_TOPUP_KIND } from "@/lib/stripe/credit-topup";

function makeReq(): NextRequest {
  const headers = new Headers({ "stripe-signature": "sig" });
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

const SUBSCRIPTION = {
  id: "sub_1",
  customer: "cus_1",
  status: "active",
  created: 1_700_000_000,
  cancel_at: null,
  items: { data: [{ id: "si_1", price: { id: "price_pro" } }] },
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "FREE" }]);
  mockUserUpdate.mockResolvedValue({});
  mockSubRetrieve.mockResolvedValue(SUBSCRIPTION);
  mockPlanForPriceId.mockReturnValue("PRO");
});

describe("plan activation posts no credit grant (owner, 2026-10-23)", () => {
  it("keeps plan credits until a scheduled Lite change actually becomes the subscription item", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pending_lite",
      type: "customer.subscription.updated",
      data: { object: { ...SUBSCRIPTION, cancel_at_period_end: true } },
    });
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect(mockPersistLite).not.toHaveBeenCalled();
  });

  it("atomically persists Lite and resets known plan credits when the item changes", async () => {
    mockPlanForPriceId.mockReturnValue("LITE");
    mockConstructEvent.mockReturnValue({
      id: "evt_effective_lite",
      type: "customer.subscription.updated",
      data: { object: { ...SUBSCRIPTION, items: { data: [{ id: "si_1", price: { id: "price_lite" } }] } } },
    });
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect(mockPersistLite).toHaveBeenCalledWith("user_1", expect.objectContaining({ plan: "LITE" }), false, { not: "ADMIN" });
  });

  it("does NOT grant on checkout.session.completed — the plan write still lands", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: { mode: "subscription", customer: "cus_1", subscription: "sub_1" },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate.mock.calls[0][0].data).toMatchObject({ plan: "PRO", trialDecisionMade: true });
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it("does NOT grant on invoice.paid (renewal) either", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_2",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_1",
          customer: "cus_1",
          amount_paid: 0,
          parent: { subscription_details: { subscription: "sub_1" } },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it.each(["PRO", "MAX"] as const)(
    "a %s activation raises no CREDIT_ACTIVATION_GRANT_FAILED alert, because nothing is granted",
    async (plan) => {
      mockPlanForPriceId.mockReturnValue(plan);
      mockConstructEvent.mockReturnValue({
        id: `evt_3_${plan}`,
        type: "checkout.session.completed",
        data: {
          object: { mode: "subscription", customer: "cus_1", subscription: "sub_1" },
        },
      });

      const res = await POST(makeReq());

      expect(res.status).toBe(200);
      expect(mockUserUpdate).toHaveBeenCalledTimes(1);
      expect(mockGrant).not.toHaveBeenCalled();
      expect(mockRecordAlert).not.toHaveBeenCalledWith(
        expect.objectContaining({ code: "CREDIT_ACTIVATION_GRANT_FAILED" }),
      );
    },
  );

  it("does NOT grant when the subscription is cancelled (deactivation)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_4",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);

    await POST(makeReq());

    expect(mockGrant).not.toHaveBeenCalled();
  });
});

describe("credit top-up dispatch", () => {
  it.each(["checkout.session.completed", "checkout.session.async_payment_succeeded"])(
    "routes a credit-pack session on %s to the TOPUP handler, never the subscription path",
    async (type) => {
      mockConstructEvent.mockReturnValue({
        id: "evt_topup",
        type,
        data: {
          object: {
            id: "cs_1",
            mode: "payment",
            payment_status: "paid",
            metadata: { kind: CREDIT_TOPUP_KIND, userId: "user_1", credits: "100" },
          },
        },
      });

      const res = await POST(makeReq());

      expect(res.status).toBe(200);
      expect(mockTopup).toHaveBeenCalledTimes(1);
      // A one-time payment has no subscription — falling through would 500.
      expect(mockSubRetrieve).not.toHaveBeenCalled();
      expect(mockUserUpdate).not.toHaveBeenCalled();
    },
  );

  it("leaves a PLAN subscription session alone", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_plan",
      type: "checkout.session.completed",
      data: {
        object: { mode: "subscription", customer: "cus_1", subscription: "sub_1" },
      },
    });

    await POST(makeReq());

    expect(mockTopup).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
  });
});
