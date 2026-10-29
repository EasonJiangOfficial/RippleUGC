/**
 * ═══ THE PRE-V2 LOYALTY DISCOUNT REACHES *BOTH* PURCHASE PATHS ════════════
 *
 * There are two ways a person buys a V2 plan, and the merge-day cohort takes
 * the one you would not think of first:
 *
 *   1. A fresh Stripe Checkout Session — no live subscription.
 *   2. An IN-PLACE subscription update (lib/stripe/live-plan-change.ts) — a
 *      subscriber whose subscription is merely SCHEDULED to cancel is still
 *      `status: "active"`, so the ~40 still-subscribed users
 *      scripts/v2-merge-day-lite-migration.mts touches go THIS way and never
 *      see a Checkout Session at all.
 *
 * A discount wired only into path 1 would give that cohort nothing, so this
 * file pins BOTH — against the REAL lib/stripe/live-plan-change.ts and the REAL
 * lib/billing/v2-loyalty.ts, with only Stripe and Prisma mocked.
 *
 * ⛔ NO REAL CHARGE AND NO REAL STRIPE CALL. Every Stripe method here is a vi.fn.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCompleteTrial = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/lib/billing/creator-trial-plan-choice", () => ({
  persistCreatorTrialPlanChoice: (...args: unknown[]) => mockCompleteTrial(...args),
  // The 4th arg is the optional stored-plan pin (lib/credits/lite-reset.ts);
  // the live plan change passes none, so it is dropped to match the plain call.
  persistCreatorTrialPlanChoiceInTx: (_tx: unknown, userId: unknown, data: unknown) =>
    mockCompleteTrial(userId, data),
}));

const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({
      user: { update: (...a: unknown[]) => mockUserUpdate(...a) },
      creditAccount: { findUnique: async () => null },
    }),
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
  },
}));

vi.mock("@/lib/stripe-billed-amount", () => ({
  subscriptionBilledAmount: () => ({ amountCents: 4900, interval: "month" }),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

const mockSubRetrieve = vi.fn();
const mockSubUpdate = vi.fn();
const mockCheckoutCreate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    checkout: {
      sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) },
    },
    subscriptions: {
      retrieve: (...a: unknown[]) => mockSubRetrieve(...a),
      update: (...a: unknown[]) => mockSubUpdate(...a),
    },
  },
  PLANS: {
    LITE: {
      monthlyPriceId: "price_lite_month",
      yearlyPriceId: "price_lite_year",
    },
    PRO: {
      monthlyPriceId: "price_pro_restored_month",
      yearlyPriceId: "price_pro_restored_year",
    },
  },
  planForPriceId: (id: string) =>
    id === "price_lite_month" ? "LITE" : id === "price_pro_restored_month" ? "PRO" : null,
}));

vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: async () => "cus_resolved",
}));

// The referral helper is a pass-through here — its own interaction with the
// loyalty coupon is pinned in lib/billing/__tests__/v2-loyalty.test.ts.
vi.mock("@/lib/referral/checkout-discount", () => ({
  applyReferralDiscountToCheckoutSessionParams: async (
    _id: string,
    params: unknown,
  ) => params,
}));

vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));

import { POST as POST_LITE } from "../lite/route";
import { POST as POST_PRO } from "../pro/route";

// Both sold step-down/up routes share the same Checkout + applyLivePlanChange
// shape, and both must carry the coupon. Lite is on sale again (2026-10-23
// ruling) and Pro never left, so the both-paths pin runs against each.
const TARGETS = [
  { tier: "lite", plan: "LITE", monthPrice: "price_lite_month", POST: POST_LITE },
  { tier: "pro", plan: "PRO", monthPrice: "price_pro_restored_month", POST: POST_PRO },
] as const;

const COUPON = "coupon_v2_loyalty_test";
const originalCoupon = process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
afterAll(() => {
  if (originalCoupon === undefined)
    delete process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
  else process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = originalCoupon;
});

let currentTier: string = "lite";
function makeReq(body: unknown): NextRequest {
  return new NextRequest(`https://example.com/api/pricing/decision/${currentTier}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Pre-V2: carries the cohort marker migrate-pre-v2-users-to-trial stamps. */
const PRE_V2 = {
  creatorMemberships: [{ brandId: "cmq2rfc8i0002la04nfghbk8v" }],
  id: "u1",
  email: "legacy@test.com",
  plan: "FREE",
  stripeCustomerId: "cus_1",
  stripeSubscriptionId: null,
  trialDecisionMade: false,
  migratedFromV1At: new Date("2026-08-20T00:00:00.000Z"),
  createdAt: new Date("2025-01-01T00:00:00.000Z"),
  v2LoyaltyClaimedAt: null,
};

/** A native V2 signup — no marker, and V2_MERGE_AT is unset in this build. */
const NATIVE_V2 = {
  ...PRE_V2,
  creatorMemberships: [],
  id: "u2",
  migratedFromV1At: null,
  createdAt: new Date("2026-09-10"),
};

/** The still-subscribed merge-day shape: active, scheduled to cancel. */
const LIVE_SUB = {
  id: "sub_live_pro",
  status: "active",
  items: {
    data: [
      {
        id: "si_1",
        price: { id: "price_pro_month", recurring: { interval: "month" } },
      },
    ],
  },
  cancel_at: null,
};

describe.each(TARGETS)("the $tier route", ({ tier, plan, monthPrice, POST }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentTier = tier;
    process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = COUPON;
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: `https://checkout.stripe/${tier}` });
    mockSubRetrieve.mockResolvedValue(LIVE_SUB);
    mockSubUpdate.mockResolvedValue({
      id: "sub_live_pro",
      items: { data: [{ price: { id: monthPrice } }] },
      cancel_at: null,
    });
  });

  describe("PATH 1 — fresh Stripe Checkout Session", () => {
    it("carries the loyalty coupon for a pre-V2 user", async () => {
      mockUserFindUnique.mockResolvedValue(PRE_V2);

      const res = await POST(makeReq({ interval: "monthly" }));

      expect(res.status).toBe(200);
      const params = mockCheckoutCreate.mock.calls[0][0];
      expect(params.discounts).toEqual([{ coupon: COUPON }]);
      // The marker the webhook reads to stamp the claim ONCE payment completed.
      expect(params.subscription_data.metadata.v2Loyalty).toBe("1");
    });

    it("carries nothing for a native V2 signup", async () => {
      mockUserFindUnique.mockResolvedValue(NATIVE_V2);

      const res = await POST(makeReq({ interval: "monthly" }));

      expect(res.status).toBe(200);
      const params = mockCheckoutCreate.mock.calls[0][0];
      expect(params.discounts).toBeUndefined();
      expect(params.subscription_data.metadata.v2Loyalty).toBeUndefined();
    });
  });

  describe("PATH 2 — in-place subscription update (the merge-day cohort)", () => {
    it("carries the loyalty coupon onto the existing subscription", async () => {
      mockUserFindUnique.mockResolvedValue({
        ...PRE_V2,
        plan: "PRO",
        stripeSubscriptionId: "sub_live_pro",
        stripePriceId: "price_pro_month",
        stripePriceInterval: "month",
      });

      const res = await POST(makeReq({ interval: "monthly" }));

      expect(res.status).toBe(200);
      // ⛔ Never a second subscription for a live subscriber.
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
      const [, params] = mockSubUpdate.mock.calls[0];
      expect(params.discounts).toEqual([{ coupon: COUPON }]);
      expect(params.metadata.v2Loyalty).toBe("1");
      // The in-place price swap remains prorated. There is no cancellation on
      // this fixture, so sending either cancellation parameter is unnecessary.
      expect(params.proration_behavior).toBe("create_prorations");
      expect(params).not.toHaveProperty("cancel_at_period_end");
      expect(params).not.toHaveProperty("cancel_at");
      // Stamped where the money moved.
      expect(
        mockUserUpdate.mock.calls[0][0].data.v2LoyaltyClaimedAt,
      ).toBeInstanceOf(Date);
    });

    it("carries nothing, and clears nothing, for a native V2 subscriber", async () => {
      mockUserFindUnique.mockResolvedValue({
        ...NATIVE_V2,
        plan: "PRO",
        stripeSubscriptionId: "sub_live_pro",
        stripePriceId: "price_pro_month",
        stripePriceInterval: "month",
      });

      await POST(makeReq({ interval: "monthly" }));

      const [, params] = mockSubUpdate.mock.calls[0];
      // ⛔ Not `[]` — that would tell Stripe to clear every discount they have.
      expect(params.discounts).toBeUndefined();
      expect(params.metadata).toEqual({ userId: "u2" });
      expect(
        mockUserUpdate.mock.calls[0][0].data.v2LoyaltyClaimedAt,
      ).toBeUndefined();
    });
  });

  describe("the holes", () => {
    /** ONCE, PER PERSON — a second trip through the flow gets nothing. */
    it("refuses a second claim on both paths", async () => {
      const claimed = { ...PRE_V2, v2LoyaltyClaimedAt: new Date("2026-09-02") };

      mockUserFindUnique.mockResolvedValue(claimed);
      await POST(makeReq({ interval: "monthly" }));
      expect(mockCheckoutCreate.mock.calls[0][0].discounts).toBeUndefined();

      vi.clearAllMocks();
      mockUserUpdate.mockResolvedValue({});
      mockSubRetrieve.mockResolvedValue(LIVE_SUB);
      mockSubUpdate.mockResolvedValue({
        id: "sub_live_pro",
        items: { data: [{ price: { id: monthPrice } }] },
        cancel_at: null,
      });
      mockUserFindUnique.mockResolvedValue({
        ...claimed,
        plan: "PRO",
        stripeSubscriptionId: "sub_live_pro",
        stripePriceId: "price_pro_month",
        stripePriceInterval: "month",
      });
      await POST(makeReq({ interval: "monthly" }));
      expect(mockSubUpdate.mock.calls[0][1].discounts).toBeUndefined();
    });

    /**
     * ⛔ A CLIENT-SUPPLIED "I AM ELIGIBLE" FLAG IS A FREE 30% FOR ANYONE WHO
     * READS THE JAVASCRIPT. Eligibility is read from the User row inside the
     * request; nothing in the body can reach it.
     */
    it("ignores a forged eligibility flag in the request body", async () => {
      mockUserFindUnique.mockResolvedValue(NATIVE_V2);

      const res = await POST(
        makeReq({
          interval: "monthly",
          v2LoyaltyPercentOff: 30,
          loyalty: true,
          migratedFromV1At: "2020-01-01T00:00:00.000Z",
          v2LoyaltyClaimedAt: null,
          discounts: [{ coupon: COUPON }],
        }),
      );

      expect(res.status).toBe(200);
      expect(mockCheckoutCreate.mock.calls[0][0].discounts).toBeUndefined();
    });

    /** Unset coupon id = the offer is off. No crash, no empty discount. */
    it("sells at full price, without throwing, when the coupon id is unset", async () => {
      delete process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
      mockUserFindUnique.mockResolvedValue(PRE_V2);

      const res = await POST(makeReq({ interval: "monthly" }));

      expect(res.status).toBe(200);
      expect(mockCheckoutCreate.mock.calls[0][0].discounts).toBeUndefined();
    });

    /**
     * ⚠️ THE MONEY GUARD. `duration: "once"` is one INVOICE; a yearly plan's
     * first invoice is twelve months.
     */
    it("never attaches the coupon to yearly billing", async () => {
      mockUserFindUnique.mockResolvedValue(PRE_V2);

      await POST(makeReq({ interval: "yearly" }));

      expect(mockCheckoutCreate.mock.calls[0][0].discounts).toBeUndefined();
    });
  });


  describe("explicit trial plan purchase", () => {
    it("preserves the existing subscription and credits unused time when a legacy creator chooses a new plan", async () => {
      mockUserFindUnique.mockResolvedValue({ ...PRE_V2, creatorTrialOfferAt: new Date("2020-01-01Z"), stripeSubscriptionId: LIVE_SUB.id });
      mockSubRetrieve.mockResolvedValue(LIVE_SUB);
      mockSubUpdate.mockResolvedValue({ ...LIVE_SUB, cancel_at: null, items: { data: [{ id: "si_1", price: { id: monthPrice } }] } });
      const response = await POST(makeReq({ interval: "monthly" }));
      expect(response.status).toBe(200);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
      const [id, params] = mockSubUpdate.mock.calls[0];
      expect(id).toBe(LIVE_SUB.id);
      expect(params.proration_behavior).toBe("create_prorations");
      expect(params).not.toHaveProperty("cancel_at");
      expect(params).not.toHaveProperty("cancel_at_period_end");
      expect(params.discounts).toEqual([{ coupon: COUPON }]);
      expect(mockCompleteTrial).toHaveBeenCalledWith(PRE_V2.id, expect.objectContaining({ plan }));
    });
  });

  describe("same-price renewal choice", () => {
    it("replaces Catalyst funding and removes scheduled cancellation even if the current price already matches", async () => {
      mockUserFindUnique.mockResolvedValue({ ...PRE_V2, creatorTrialOfferAt: new Date("2020-01-01Z"), stripeSubscriptionId: LIVE_SUB.id });
      mockSubRetrieve.mockResolvedValue({ ...LIVE_SUB, items: { data: [{ id: "si_current", price: { id: monthPrice, recurring: { interval: "month" } } }] } });
      mockSubUpdate.mockResolvedValue({ ...LIVE_SUB, cancel_at: null, items: { data: [{ id: "si_current", price: { id: monthPrice } }] } });
      const response = await POST(makeReq({ interval: "monthly" }));
      expect(response.status).toBe(200);
      expect(mockSubUpdate).toHaveBeenCalledTimes(1);
      expect(mockSubUpdate.mock.calls[0][1]).toMatchObject({ discounts: [{ coupon: COUPON }] });
      expect(mockSubUpdate.mock.calls[0][1]).not.toHaveProperty("cancel_at");
      expect(mockSubUpdate.mock.calls[0][1]).not.toHaveProperty("cancel_at_period_end");
      expect(mockCompleteTrial).toHaveBeenCalledWith(PRE_V2.id, expect.objectContaining({ plan }));
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });
  });


  describe("Stripe recovery metadata for explicit creator trial choices", () => {
    it.each([
      ["offered", new Date("2020-01-01T00:00:00Z"), null, true],
      ["not offered", null, null, false],
      ["future offer", new Date("2100-01-01T00:00:00Z"), null, false],
      ["completed", new Date("2020-01-01T00:00:00Z"), new Date(), false],
    ])("marks only an unresolved available offer: %s", async (_label, offerAt, completedAt, expected) => {
      mockUserFindUnique.mockResolvedValue({ ...NATIVE_V2, stripeSubscriptionId: LIVE_SUB.id, creatorTrialOfferAt: offerAt, creatorTrialCompletedAt: completedAt });
      expect((await POST(makeReq({ interval: "monthly" }))).status).toBe(200);
      expect(mockSubUpdate.mock.calls[0][1].metadata.creatorTrialChoice).toBe(expected ? "1" : undefined);
    });

    it("leaves recovery metadata on Stripe when local plan persistence fails", async () => {
      mockUserFindUnique.mockResolvedValue({ ...NATIVE_V2, stripeSubscriptionId: LIVE_SUB.id, creatorTrialOfferAt: new Date("2020-01-01T00:00:00Z") });
      mockCompleteTrial.mockRejectedValueOnce(new Error("local plan write unavailable"));
      const result = await POST(makeReq({ interval: "monthly" }));
      expect(result.status).toBe(502);
      expect(mockSubUpdate).toHaveBeenCalledTimes(1);
      expect(mockSubUpdate.mock.calls[0][1].metadata.creatorTrialChoice).toBe("1");
    });
  });
});
