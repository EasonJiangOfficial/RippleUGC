/**
 * Tests for POST /api/pricing/decision/lite — "Continue with Lite".
 *
 * This route had NO tests. It gained two guards with the Blocker-3 sweep (the
 * shared `isRealStripeSubscriptionId` check, and the admin act-as guardrail
 * every other billing mutation already had), so it gets the checks that prove
 * both, plus the happy path they must not brick.
 *
 * LITE IS SOLD AGAIN (owner, 2026-10-23: "make sure lite plan is still a
 * thing"). #1834 had replaced this route with a 400 and this file with three
 * refusal cases; both are restored, plus monthly checkout, the 503 on an unset
 * price id, and the yearly → monthly refusal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const plans = vi.hoisted(() => ({
  LITE: { monthlyPriceId: "price_lite_month", yearlyPriceId: "price_lite_year" },
}));

const persistLitePlanChangeMock = vi.hoisted(() => vi.fn(async (userId: string, data: unknown) => mockUserUpdate({ where: { id: userId }, data })));
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: persistLitePlanChangeMock }));

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
  },
}));

// ── The IN-PLACE plan change a LIVE subscriber now gets (2026-08-31) ───────
// This route used to answer a live subscriber with `409 "Already subscribed"`
// and /pricing/decide turned that into a silent `router.replace("/dashboard")`.
// It now runs the SAME `applyLivePlanChange` /api/stripe/checkout runs
// (lib/stripe/live-plan-change.ts), so these are the collaborators that path
// needs. The module itself is NOT mocked — the point of the test below is that
// the real update call is made, with the real proration/cancel_at arguments.
const mockSubRetrieve = vi.fn();
const mockSubUpdate = vi.fn();
vi.mock("@/lib/stripe-billed-amount", () => ({
  subscriptionBilledAmount: () => ({ amountCents: 4900, interval: "month" }),
}));
const mockPersistCreatorTrialPlanChoice = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/lib/billing/creator-trial-plan-choice", () => ({
  persistCreatorTrialPlanChoice: (...a: unknown[]) =>
    mockPersistCreatorTrialPlanChoice(...a),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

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
  PLANS: plans,
  planForPriceId: (id: string) => (id === "price_lite_month" ? "LITE" : null),
}));

const mockGetOrCreateCustomer = vi.fn();
vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: (...a: unknown[]) => mockGetOrCreateCustomer(...a),
}));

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

const mockGuardAdminImpersonation = vi.fn();
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

import { POST } from "../lite/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/pricing/decision/lite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const eligible = {
  id: "u1",
  email: "creator@test.com",
  name: "Creator",
  plan: "FREE",
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};

describe("POST /api/pricing/decision/lite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubRetrieve.mockResolvedValue(null);
    mockSubUpdate.mockResolvedValue(null);
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe/lite" });
    mockGetOrCreateCustomer.mockResolvedValue("cus_resolved");
    mockGuardAdminImpersonation.mockResolvedValue(null);
    plans.LITE.monthlyPriceId = "price_lite_month";
    plans.LITE.yearlyPriceId = "price_lite_year";
  });

  it("creates a Lite checkout session for an eligible user", async () => {
    mockUserFindUnique.mockResolvedValue(eligible);

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(200);
    expect((await res.json()).url).toBe("https://checkout.stripe/lite");
    expect(mockCheckoutCreate.mock.calls[0][0].line_items[0].price).toBe(
      "price_lite_year",
    );
  });

  it("creates a MONTHLY Lite checkout session for an eligible user", async () => {
    mockUserFindUnique.mockResolvedValue(eligible);

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
    const arg = mockCheckoutCreate.mock.calls[0][0];
    expect(arg.line_items).toEqual([{ price: "price_lite_month", quantity: 1 }]);
    expect(arg.customer).toBe("cus_resolved");
    expect(arg.success_url).toBe("https://app.test/pricing/decide?status=success");
    expect(mockSubUpdate).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated caller with 401", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(401);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("answers 503 and never calls Stripe when the Lite price id is unset", async () => {
    plans.LITE.monthlyPriceId = "";
    mockUserFindUnique.mockResolvedValue(eligible);

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(503);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockSubUpdate).not.toHaveBeenCalled();
  });

  it("refuses a yearly subscriber's move to monthly Lite with the 409 money-down body", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "PRO",
      stripeSubscriptionId: "sub_live_pro_year",
      stripePriceId: "price_pro_year",
      stripePriceInterval: "year",
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(409);
    expect((await res.json()).nextHref).toBe("/billing");
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockSubUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ THIS TEST ASSERTED A 409 UNTIL 2026-08-31, AND THAT 409 WAS THE BUG.
   *
   * A live subscriber is exactly who /pricing/decide sends here on merge day —
   * the 38 still-subscribed users, and the 24 Creator Catalyst members on live
   * MAX subscriptions. Refusing them meant the page bounced every one of them
   * back to the dashboard, silently, still on the plan they were trying to
   * leave. They are now moved IN PLACE instead, and the refusal keeps only the
   * job it was actually doing: never a SECOND subscription.
   */
  it("moves a live PRO subscriber onto Lite IN PLACE — no second subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "PRO",
      stripeSubscriptionId: "sub_live_pro",
      stripePriceId: "price_pro_month",
      stripePriceInterval: "month",
    });
    mockSubRetrieve.mockResolvedValue({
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
    });
    mockSubUpdate.mockResolvedValue({
      id: "sub_live_pro",
      items: { data: [{ price: { id: "price_lite_month" } }] },
      cancel_at: null,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect((await res.json()).url).toBe("https://app.test/dashboard?upgraded=true");
    // ⛔ The one thing the old 409 was genuinely protecting.
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
    const [subId, params] = mockSubUpdate.mock.calls[0];
    expect(subId).toBe("sub_live_pro");
    expect(params.items).toEqual([{ id: "si_1", price: "price_lite_month" }]);
    expect(params.proration_behavior).toBe("create_prorations");
    expect(params).not.toHaveProperty("cancel_at_period_end");
    expect(params).not.toHaveProperty("cancel_at");
  });

  /**
   * ═══ THE MERGE-DAY COHORT, EXACTLY AS THEY ARRIVE ════════════════════════
   * A Creator Catalyst member on a LIVE MAX subscription that
   * scripts/creator-catalyst-winddown.mts has already stamped with an explicit
   * `cancel_at` of 2026-09-15, choosing the cheapest plan on /pricing/decide.
   * Three properties have to survive that one click or it costs them money:
   * the proration, the period-end flag, AND the independent `cancel_at`
   * timestamp — clearing the flag does not clear the timestamp.
   */
  it("clears an explicit cancel_at without also sending cancel_at_period_end", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "MAX",
      stripeCustomerId: "cus_catalyst",
      stripeSubscriptionId: "sub_catalyst",
      stripePriceId: "price_max_month",
      stripePriceInterval: "month",
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_catalyst",
      status: "active",
      items: {
        data: [
          {
            id: "si_max",
            price: { id: "price_max_month", recurring: { interval: "month" } },
          },
        ],
      },
      // 2026-09-15T00:00:00Z — the wind-down's explicit timestamp.
      cancel_at: 1_789_430_400,
      cancel_at_period_end: false,
    });
    mockSubUpdate.mockResolvedValue({
      id: "sub_catalyst",
      items: { data: [{ price: { id: "price_lite_month" } }] },
      cancel_at: null,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    // ⛔ NOT a second subscription. That would double-bill the overlap and be
    // invisible to every cleanup path (one `stripeSubscriptionId` per row).
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    const params = mockSubUpdate.mock.calls[0][1];
    expect(params.proration_behavior).toBe("create_prorations");
    expect(params.cancel_at).toBeNull();
    expect(params).not.toHaveProperty("cancel_at_period_end");
    // And the DB stops walling them: the response's null cancel_at is written
    // back, so `needsExpiredPlanDecision` no longer fires on the 15th.
    const written = mockUserUpdate.mock.calls[0][0].data;
    expect(written.plan).toBe("LITE");
    expect(written.planExpiresAt).toBeNull();
    expect(written.trialDecisionMade).toBe(true);
  });

  it("clears an at-period-end cancellation without also sending cancel_at", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "MAX",
      stripeSubscriptionId: "sub_period_end",
      stripePriceId: "price_max_month",
      stripePriceInterval: "month",
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_period_end",
      status: "active",
      cancel_at: 1_789_430_400,
      cancel_at_period_end: true,
      items: {
        data: [
          {
            id: "si_max",
            price: { id: "price_max_month", recurring: { interval: "month" } },
          },
        ],
      },
    });
    mockSubUpdate.mockResolvedValue({
      id: "sub_period_end",
      items: { data: [{ price: { id: "price_lite_month" } }] },
      cancel_at: null,
      cancel_at_period_end: false,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    const params = mockSubUpdate.mock.calls[0][1];
    expect(params.cancel_at_period_end).toBe(false);
    expect(params).not.toHaveProperty("cancel_at");
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  /**
   * ⛔ A FAILURE MUST SAY SOMETHING. The decide page used to navigate away on
   * the 409 this path replaced, which is how the whole blocker stayed
   * invisible. The route now answers with a message the page can render.
   */
  it("already on Lite with an outstanding creator-trial offer closes the offer without a Stripe update", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "LITE",
      stripeSubscriptionId: "sub_lite",
      stripePriceId: "price_lite_month",
      stripePriceInterval: "month",
      creatorTrialOfferAt: new Date("2026-09-07T07:00:00Z"),
      creatorTrialAcceptedAt: null,
      creatorTrialCompletedAt: null,
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_lite",
      status: "active",
      items: {
        data: [
          {
            id: "si_lite",
            price: { id: "price_lite_month", recurring: { interval: "month" } },
          },
        ],
      },
      cancel_at: null,
      cancel_at_period_end: false,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockSubUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockPersistCreatorTrialPlanChoice).toHaveBeenCalledTimes(1);
  });

  it("tells the user when the in-place change fails, instead of falling through to a second subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "MAX",
      stripeSubscriptionId: "sub_live_max",
      stripePriceId: "price_max_month",
      stripePriceInterval: "month",
    });
    // A transient Stripe error — NOT `resource_missing`, so it must not be
    // mistaken for a deleted subscription and turned into a new checkout.
    mockSubRetrieve.mockRejectedValue(
      Object.assign(new Error("stripe is down"), { code: "api_error" }),
    );

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(502);
    expect((await res.json()).error).toBeTruthy();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("a SENTINEL subscription id still checks out — `sub_` prefix, not truthiness", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      stripeSubscriptionId: "admin-override",
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
  });

  it("is blocked 403 while an admin is acting as this user (billing mutation guardrail)", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );
    mockUserFindUnique.mockResolvedValue(eligible);

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(403);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });
});
