/**
 * Lite is off sale (owner, 2026-10-21) but the Stripe Customer Portal can still
 * move a subscriber onto it if its catalog lists Lite (review finding M1).
 * Stripe has already made that change when the webhook arrives, so the plan is
 * persisted as sold, and an operator is ALERTED. A Lite subscriber's own
 * renewal or interval change is not a sale and alerts nothing.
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
vi.mock("@/lib/credits/activation", () => ({ grantCreditsOnPlanActivation: vi.fn(async () => ({})) }));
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

function deliver(fromPlan: string, priceId: string, unitAmount: number, interval: "month" | "year") {
  mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: fromPlan, v2LoyaltyClaimedAt: null }]);
  const sub = {
    id: "sub_1", customer: "cus_1", status: "active", created: 1_700_000_000, cancel_at: null,
    metadata: { userId: "user_1" },
    items: { data: [{ id: "si_1", price: { id: priceId, unit_amount: unitAmount, recurring: { interval } } }] },
  };
  mockSubRetrieve.mockResolvedValue(sub);
  mockConstructEvent.mockReturnValue({ id: `evt_${fromPlan}_${priceId}`, type: "customer.subscription.updated", data: { object: sub } });
  return POST(req());
}

const liteAlerts = () =>
  mockAlert.mock.calls.filter(([a]) => (a as { code?: string }).code === ALERT_CODES.STRIPE_LITE_OFF_SALE_SWITCH);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
});

describe("a move onto Lite after it went off sale", () => {
  it.each(["PRO", "MAX", "FREE"])("from %s: persisted as sold, and an operator is alerted", async (fromPlan) => {
    const res = await deliver(fromPlan, "price_lite_49", 4900, "month");
    expect(res.status).toBe(200);
    expect(mockPersistLite).toHaveBeenCalledTimes(1);
    expect(liteAlerts()).toHaveLength(1);
    expect(liteAlerts()[0][0]).toMatchObject({
      severity: "WARN",
      context: expect.objectContaining({ subscriptionId: "sub_1", priceId: "price_lite_49", fromPlan }),
    });
  });

  it("a Lite subscriber renewing, or switching to yearly, alerts nothing", async () => {
    await deliver("LITE", "price_lite_49", 4900, "month");
    await deliver("LITE", "price_lite_528", 52800, "year");
    expect(mockPersistLite).toHaveBeenCalledTimes(2);
    expect(liteAlerts()).toHaveLength(0);
  });
});
