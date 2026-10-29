/**
 * Lite is SOLD again (owner, 2026-10-23: "make sure lite plan is still a
 * thing"). From 2026-10-21 (#1834) to 2026-10-23 it was off sale, and a move
 * onto Lite raised a WARN `STRIPE_LITE_OFF_SALE_SWITCH` alert telling an
 * operator to pull Lite from the Customer Portal. This file used to pin that
 * alert (lite-off-sale-alert.test.ts); it now pins the opposite: a move onto
 * Lite is an ordinary sale, persisted through the Lite credit reset, with no
 * alert and no activation grant.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_69";
  process.env.STRIPE_PRICE_MAX_MONTHLY = "price_max_99";
  process.env.STRIPE_LITE_PRICE_MONTHLY = "price_lite_49";
  process.env.STRIPE_LITE_PRICE_YEARLY = "price_lite_528";
});

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stripe")>()),
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => mockConstructEvent(...a) },
    subscriptions: { retrieve: (...a: unknown[]) => mockSubRetrieve(...a) },
  },
}));

const mockUserFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findMany: (...a: unknown[]) => mockUserFindMany(...a), update: vi.fn(async () => ({})) },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));
// A spy, not a stub: the route must never reach it again.
const mockGrant = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: (...a: unknown[]) => mockGrant(...a),
}));
const mockPersistLite = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: (...a: unknown[]) => mockPersistLite(...a) }));
vi.mock("@/lib/campaign-archive", () => ({ restoreCampaignsOnUpgrade: vi.fn() }));
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn(), markPortfolioPaidFree: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => mockAlert(...a) }));

import { POST } from "../route";
import { ALERT_CODES } from "@/lib/alerts/registry";

const req = () =>
  new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers: new Headers({ "stripe-signature": "sig" }),
    body: "{}",
  });

type EventType = "customer.subscription.updated" | "checkout.session.completed";

function deliver(
  user: Record<string, unknown>,
  priceId: string,
  unitAmount: number,
  interval: "month" | "year",
  type: EventType = "customer.subscription.updated",
) {
  mockUserFindMany.mockResolvedValue([{ id: "user_1", v2LoyaltyClaimedAt: null, ...user }]);
  const sub = {
    id: "sub_1", customer: "cus_1", status: "active", created: 1_700_000_000, cancel_at: null,
    metadata: { userId: "user_1" },
    items: { data: [{ id: "si_1", price: { id: priceId, unit_amount: unitAmount, recurring: { interval } } }] },
  };
  mockSubRetrieve.mockResolvedValue(sub);
  mockConstructEvent.mockReturnValue({
    id: `evt_${String(user.plan)}_${priceId}_${type}`,
    type,
    data: {
      object:
        type === "checkout.session.completed"
          ? { mode: "subscription", customer: "cus_1", subscription: "sub_1" }
          : sub,
    },
  });
  return POST(req());
}

const offSaleAlerts = () =>
  mockAlert.mock.calls.filter(([a]) => (a as { code?: string }).code === "STRIPE_LITE_OFF_SALE_SWITCH");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
});

describe("a move onto Lite is an ordinary sale again", () => {
  it("the off-sale alert code no longer exists", () => {
    expect(ALERT_CODES).not.toHaveProperty("STRIPE_LITE_OFF_SALE_SWITCH");
  });

  it.each(["PRO", "MAX", "FREE"])("from %s: persisted as LITE through the credit reset, no alert, no grant", async (fromPlan) => {
    const res = await deliver({ plan: fromPlan }, "price_lite_49", 4900, "month");
    expect(res.status).toBe(200);
    expect(mockPersistLite).toHaveBeenCalledTimes(1);
    expect(mockPersistLite).toHaveBeenCalledWith(
      "user_1",
      expect.objectContaining({ plan: "LITE", stripePriceId: "price_lite_49", trialDecisionMade: true }),
      false,
      { not: "ADMIN" },
    );
    expect(offSaleAlerts()).toHaveLength(0);
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it("a trial user buying Lite through Checkout lands on LITE with the trial decision made", async () => {
    const res = await deliver(
      { plan: "FREE", trialEndsAt: new Date(Date.now() + 3 * 86_400_000), trialDecisionMade: false },
      "price_lite_528",
      52800,
      "year",
      "checkout.session.completed",
    );
    expect(res.status).toBe(200);
    expect(mockPersistLite).toHaveBeenCalledTimes(1);
    expect(mockPersistLite.mock.calls[0][1]).toMatchObject({
      plan: "LITE",
      stripePriceId: "price_lite_528",
      trialDecisionMade: true,
    });
    expect(offSaleAlerts()).toHaveLength(0);
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it("a Lite subscriber renewing, or switching to yearly, alerts nothing", async () => {
    await deliver({ plan: "LITE" }, "price_lite_49", 4900, "month");
    await deliver({ plan: "LITE" }, "price_lite_528", 52800, "year");
    expect(mockPersistLite).toHaveBeenCalledTimes(2);
    expect(offSaleAlerts()).toHaveLength(0);
  });
});
