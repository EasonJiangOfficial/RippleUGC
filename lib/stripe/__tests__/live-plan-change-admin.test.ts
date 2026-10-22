/**
 * ADMIN is operator-granted. An in-place plan change on an ADMIN's live
 * subscription updates the subscription fields but never writes a sold tier
 * over ADMIN. Same rule as the webhook's activatePro.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ retrieve: vi.fn(), update: vi.fn(), userUpdate: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma: { user: { update: (...a: unknown[]) => m.userUpdate(...a) } } }));
vi.mock("@/lib/stripe", () => ({
  stripe: { subscriptions: { retrieve: (...a: unknown[]) => m.retrieve(...a), update: (...a: unknown[]) => m.update(...a) } },
  getStripe: () => ({}),
  PLANS: {
    PRO: { monthlyPriceId: "price_pro_69", yearlyPriceId: "price_pro_588" },
    MAX: { monthlyPriceId: "price_max_99", yearlyPriceId: "price_max_948" },
  },
  planForPriceId: (id: string) => (id.startsWith("price_pro") ? "PRO" : id.startsWith("price_max") ? "MAX" : null),
}));
vi.mock("@/lib/stripe-billed-amount", () => ({ subscriptionBilledAmount: () => ({ amountCents: 0, interval: "month" }) }));
vi.mock("@/lib/credits/activation", () => ({ grantCreditsOnPlanActivation: vi.fn(async () => {}) }));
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

const base = { id: "u1", stripeSubscriptionId: "sub_1", migratedFromV1At: null, createdAt: new Date("2026-01-01"), v2LoyaltyClaimedAt: null };

async function changeToMaxYearly(plan: string) {
  m.retrieve.mockResolvedValue({
    id: "sub_1",
    status: "active",
    cancel_at: null,
    cancel_at_period_end: false,
    items: { data: [{ id: "si_1", price: { id: "price_pro_588", unit_amount: 58800, recurring: { interval: "year", interval_count: 1 } } }] },
  });
  m.update.mockResolvedValue({ id: "sub_1", cancel_at: null, items: { data: [{ price: { id: "price_max_948" } }] } });
  const res = await applyLivePlanChange({ user: { ...base, plan }, priceId: "price_max_948", interval: "yearly", fallbackTier: "MAX", successUrl: "https://app.test/ok", logLabel: "test" });
  expect(res?.status).toBe(200);
  expect(m.userUpdate).toHaveBeenCalledTimes(1);
  return m.userUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.userUpdate.mockResolvedValue({});
});

describe("in-place plan change", () => {
  it("keeps an ADMIN on ADMIN and still writes the new price", async () => {
    const { data } = await changeToMaxYearly("ADMIN");
    expect(data).toMatchObject({ plan: "ADMIN", stripeSubscriptionId: "sub_1", stripePriceId: "price_max_948", trialDecisionMade: true });
  });

  it("moves a non-admin onto the new tier, as before", async () => {
    const { data } = await changeToMaxYearly("PRO");
    expect(data).toMatchObject({ plan: "MAX", stripePriceId: "price_max_948" });
  });
});
