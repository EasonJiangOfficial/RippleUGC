/**
 * A subscriber still on a RETIRED V2 Pro/Max price who changes plan in place.
 *
 * Owner, 2026-10-21: existing subscribers are "Lower at next renewal" — no
 * refunds, no credit notes. Every restored price is lower than the retired one
 * of the same interval, so `create_prorations` would put the unused part of
 * the retired price on the customer's credit balance at once. The swap must
 * use `proration_behavior: "none"` instead, as the restore job does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ retrieve: vi.fn(), update: vi.fn(), userUpdate: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma: { user: { update: (...a: unknown[]) => m.userUpdate(...a) } } }));
vi.mock("@/lib/stripe", () => ({
  stripe: { subscriptions: { retrieve: (...a: unknown[]) => m.retrieve(...a), update: (...a: unknown[]) => m.update(...a) } },
  getStripe: () => ({}),
  PLANS: {
    LITE: { monthlyPriceId: "price_lite_49", yearlyPriceId: "price_lite_528" },
    PRO: { monthlyPriceId: "price_pro_69", yearlyPriceId: "price_pro_588" },
    MAX: { monthlyPriceId: "price_max_99", yearlyPriceId: "price_max_948" },
  },
  planForPriceId: (id: string) =>
    id.startsWith("price_pro") ? "PRO" : id.startsWith("price_max") ? "MAX" : id.startsWith("price_lite") ? "LITE" : null,
}));
vi.mock("@/lib/stripe-billed-amount", () => ({ subscriptionBilledAmount: () => ({ amountCents: 0, interval: "month" }) }));
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: vi.fn(async () => {}) }));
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

const user = { id: "u1", stripeSubscriptionId: "sub_1", migratedFromV1At: null, createdAt: new Date("2026-01-01"), v2LoyaltyClaimedAt: null };

function liveSub(price: { id: string; unit_amount: number; interval: "month" | "year" }) {
  return {
    id: "sub_1",
    status: "active",
    cancel_at: null,
    cancel_at_period_end: false,
    items: { data: [{ id: "si_1", price: { id: price.id, unit_amount: price.unit_amount, recurring: { interval: price.interval, interval_count: 1 } } }] },
  };
}

async function change(from: Parameters<typeof liveSub>[0], to: { priceId: string; interval: "monthly" | "yearly"; tier: "LITE" | "PRO" | "MAX" }) {
  m.retrieve.mockResolvedValue(liveSub(from));
  m.update.mockImplementation(async (_id: string, params: { items: { price: string }[] }) => ({
    id: "sub_1", cancel_at: null, items: { data: [{ price: { id: params.items[0].price } }] },
  }));
  const res = await applyLivePlanChange({ user, priceId: to.priceId, interval: to.interval, fallbackTier: to.tier, successUrl: "https://app.test/ok", logLabel: "test" });
  expect(res?.status).toBe(200);
  expect(m.update).toHaveBeenCalledTimes(1);
  return m.update.mock.calls[0][1] as { proration_behavior: string; items: { price: string }[] };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.userUpdate.mockResolvedValue({});
});

describe("in-place change from a retired V2 price", () => {
  it("PRO $149/mo to MAX $99/mo: no proration, so no credit lands on the balance", async () => {
    const params = await change({ id: "price_pro_149", unit_amount: 14900, interval: "month" }, { priceId: "price_max_99", interval: "monthly", tier: "MAX" });
    expect(params.items[0].price).toBe("price_max_99");
    expect(params.proration_behavior).toBe("none");
  });

  it("MAX $3,108/yr to MAX $948/yr: no proration (would credit up to ~$2,160)", async () => {
    const params = await change({ id: "price_max_3108", unit_amount: 310800, interval: "year" }, { priceId: "price_max_948", interval: "yearly", tier: "MAX" });
    expect(params.proration_behavior).toBe("none");
  });

  it("PRO $149/mo to PRO yearly still prorates: the year's charge consumes the credit", async () => {
    const params = await change({ id: "price_pro_149", unit_amount: 14900, interval: "month" }, { priceId: "price_pro_588", interval: "yearly", tier: "PRO" });
    expect(params.proration_behavior).toBe("create_prorations");
  });

  it("PRO $149/mo to LITE $49/mo (sold again 2026-10-23): no proration either", async () => {
    const params = await change({ id: "price_pro_149", unit_amount: 14900, interval: "month" }, { priceId: "price_lite_49", interval: "monthly", tier: "LITE" });
    expect(params.items[0].price).toBe("price_lite_49");
    expect(params.proration_behavior).toBe("none");
  });

  it("a restored $69/mo PRO subscriber upgrading to MAX $99/mo prorates as before", async () => {
    const params = await change({ id: "price_pro_69", unit_amount: 6900, interval: "month" }, { priceId: "price_max_99", interval: "monthly", tier: "MAX" });
    expect(params.proration_behavior).toBe("create_prorations");
  });
});
