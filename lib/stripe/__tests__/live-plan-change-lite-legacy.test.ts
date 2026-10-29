/**
 * An in-place plan change takes a legacy Lite subscriber OFF the old Lite
 * limits when it moves them off the old Lite price (owner, 2026-10-23, "1. A":
 * keep their price and old limits; the limits do not follow them to the new
 * $29 / $288 Lite). Before this, /billing's "Switch to yearly billing" or a
 * POST to /api/stripe/checkout with tier LITE swapped the item to the new price
 * and the flag stayed, so they paid $24 a month for 3 deals and 40 posts a day.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY = "price_lite_49";
  process.env.STRIPE_PRICE_LEGACY_LITE_YEARLY = "price_lite_528";
  return { retrieve: vi.fn(), update: vi.fn(), userUpdate: vi.fn(), persistLite: vi.fn(async (..._a: unknown[]) => {}) };
});

vi.mock("@/lib/prisma", () => ({ prisma: { user: { update: (...a: unknown[]) => m.userUpdate(...a) } } }));
vi.mock("@/lib/stripe", () => ({
  stripe: { subscriptions: { retrieve: (...a: unknown[]) => m.retrieve(...a), update: (...a: unknown[]) => m.update(...a) } },
  getStripe: () => ({}),
  PLANS: {
    LITE: { monthlyPriceId: "price_lite_29", yearlyPriceId: "price_lite_288" },
    PRO: { monthlyPriceId: "price_pro_69", yearlyPriceId: "price_pro_588" },
    MAX: { monthlyPriceId: "price_max_99", yearlyPriceId: "price_max_948" },
  },
  planForPriceId: (id: string) =>
    id.startsWith("price_pro") ? "PRO" : id.startsWith("price_max") ? "MAX" : id.startsWith("price_lite") ? "LITE" : null,
}));
vi.mock("@/lib/stripe-billed-amount", () => ({ subscriptionBilledAmount: () => ({ amountCents: 0, interval: "month" }) }));
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: (...a: unknown[]) => m.persistLite(...a) }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));
vi.mock("@/lib/plan", () => ({ isRealStripeSubscriptionId: (id: string | null) => Boolean(id?.startsWith("sub_")) }));
vi.mock("@/lib/billing/creator-trial-plan-choice", () => ({ persistCreatorTrialPlanChoice: vi.fn() }));
vi.mock("@/lib/billing/v2-loyalty", () => ({
  CREATOR_TRIAL_CHOICE_METADATA_KEY: "ripple_creator_trial_choice",
  V2_LOYALTY_METADATA_KEY: "ripple_v2_loyalty",
  V2_LOYALTY_METADATA_VALUE: "1",
  v2LoyaltySubscriptionDiscounts: () => undefined,
  isCreatorTrialPlanChoice: () => false,
}));

import { applyLivePlanChange } from "../live-plan-change";

const user = { id: "u1", plan: "LITE", stripeSubscriptionId: "sub_1", migratedFromV1At: null, createdAt: new Date("2026-01-01"), v2LoyaltyClaimedAt: null };

async function change(fromPriceId: string, toPriceId: string, interval: "monthly" | "yearly", tier: "LITE" | "PRO" | "MAX") {
  m.retrieve.mockResolvedValue({
    id: "sub_1", status: "active", cancel_at: null, cancel_at_period_end: false,
    items: { data: [{ id: "si_1", price: { id: fromPriceId, unit_amount: 4900, recurring: { interval: "month", interval_count: 1 } } }] },
  });
  m.update.mockImplementation(async (_id: string, params: { items: { price: string }[] }) => ({
    id: "sub_1", cancel_at: null, items: { data: [{ price: { id: params.items[0].price } }] },
  }));
  const res = await applyLivePlanChange({ user, priceId: toPriceId, interval, fallbackTier: tier, successUrl: "https://app.test/ok", logLabel: "test" });
  expect(res?.status).toBe(200);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.userUpdate.mockResolvedValue({});
});

describe("in-place change for a legacy Lite subscriber", () => {
  it("old $49 monthly to the new $288 yearly Lite: the old limits end", async () => {
    await change("price_lite_49", "price_lite_288", "yearly", "LITE");
    expect(m.persistLite).toHaveBeenCalledTimes(1);
    expect(m.persistLite.mock.calls[0][1]).toMatchObject({ plan: "LITE", stripePriceId: "price_lite_288", liteLegacyLimits: false });
  });

  it("old $49 monthly to the new $29 monthly Lite: the old limits end", async () => {
    await change("price_lite_49", "price_lite_29", "monthly", "LITE");
    expect(m.persistLite.mock.calls[0][1]).toMatchObject({ liteLegacyLimits: false });
  });

  it("old $49 monthly to Pro: the old limits end", async () => {
    await change("price_lite_49", "price_pro_69", "monthly", "PRO");
    expect((m.userUpdate.mock.calls[0][0] as { data: unknown }).data).toMatchObject({ plan: "PRO", liteLegacyLimits: false });
  });
});
