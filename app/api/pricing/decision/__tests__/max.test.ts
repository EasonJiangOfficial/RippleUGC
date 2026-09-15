/**
 * Tests for POST /api/pricing/decision/max — the "Continue with Max" action of
 * the trial-end pricing decision. Focus: the checkout wiring plus the
 * existing already-subscribed / checkout paths.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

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
vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: vi.fn(async () => {}),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

const mockCheckoutCreate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    checkout: { sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) } },
    subscriptions: {
      retrieve: (...a: unknown[]) => mockSubRetrieve(...a),
      update: (...a: unknown[]) => mockSubUpdate(...a),
    },
  },
  PLANS: {
    MAX: { monthlyPriceId: "price_max_month", yearlyPriceId: "price_max_year" },
  },
  planForPriceId: (id: string) => (id === "price_max_month" ? "MAX" : null),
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

// The ONE authority on "does this user already hold a real Stripe
// subscription" — the same helper /decision/free uses. Mocked (rather than
// imported for real) because `@/lib/plan` pulls the whole plan/limits graph
// into a route test; same precedent as free.test.ts.
vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

const mockGuardAdminImpersonation = vi.fn();
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

import { POST } from "../max/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/pricing/decision/max", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/pricing/decision/max", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubRetrieve.mockResolvedValue(null);
    mockSubUpdate.mockResolvedValue(null);
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe/max" });
    mockGetOrCreateCustomer.mockResolvedValue("cus_resolved");
    mockGuardAdminImpersonation.mockResolvedValue(null);
  });


  it("creates a Max checkout session for an eligible user", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(200);
    expect((await res.json()).url).toBe("https://checkout.stripe/max");
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
    expect(mockCheckoutCreate.mock.calls[0][0].line_items[0].price).toBe(
      "price_max_year",
    );
  });

  /**
   * ⚠️ ASSERTED A 409 UNTIL 2026-08-31 — see the sibling note in lite.test.ts.
   * A live LITE subscriber choosing Max here is an UPGRADE, and it was 409'd
   * just as hard as a step down was.
   */
  it("moves a live subscriber UP onto Max IN PLACE — no second subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "max@test.com",
      name: "Max",
      plan: "LITE",
      stripeCustomerId: "cus_max",
      stripeSubscriptionId: "sub_active",
      stripePriceId: "price_lite_month",
      stripePriceInterval: "month",
      trialDecisionMade: false,
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_active",
      status: "active",
      items: {
        data: [
          {
            id: "si_1",
            price: { id: "price_lite_month", recurring: { interval: "month" } },
          },
        ],
      },
      cancel_at: null,
    });
    mockSubUpdate.mockResolvedValue({
      id: "sub_active",
      items: { data: [{ price: { id: "price_max_month" } }] },
      cancel_at: null,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
    const params = mockSubUpdate.mock.calls[0][1];
    expect(params.proration_behavior).toBe("create_prorations");
    expect(params).not.toHaveProperty("cancel_at_period_end");
    expect(params).not.toHaveProperty("cancel_at");
  });

  /**
   * A SENTINEL subscription id is not a Stripe object. Handing `admin-override`
   * to `subscriptions.retrieve` would throw and strand a comped account, so the
   * in-place path must not even be attempted for one.
   */
  it("a SENTINEL subscription id goes to Checkout, never to subscriptions.update", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "max@test.com",
      name: "Max",
      plan: "MAX",
      stripeCustomerId: "cus_max",
      stripeSubscriptionId: "admin-override",
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockSubUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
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
});
