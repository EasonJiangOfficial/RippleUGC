/**
 * Tests for POST /api/pricing/decision/pro — the "Continue with Pro" action
 * of the trial-end pricing decision.
 *
 * Verifies: a Stripe Checkout session is created and its URL returned,
 * an existing customer id is reused, an already-subscribed user is rejected,
 * invalid input is rejected, and an unauthenticated caller gets 401. The
 * trial decision itself is only finalised by the Stripe webhook, so this
 * route never sets trialDecisionMade for the checkout path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ── Mock session ───────────────────────────────────────────────────────────
const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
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

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockCustomersCreate = vi.fn();
const mockCheckoutCreate = vi.fn();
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

vi.mock("@/lib/stripe", () => ({
  stripe: {
    customers: { create: (...a: unknown[]) => mockCustomersCreate(...a) },
    checkout: {
      sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) },
    },
    subscriptions: {
      retrieve: (...a: unknown[]) => mockSubRetrieve(...a),
      update: (...a: unknown[]) => mockSubUpdate(...a),
    },
  },
  PLANS: {
    PRO: { monthlyPriceId: "price_monthly", yearlyPriceId: "price_yearly" },
  },
  planForPriceId: (id: string) => (id === "price_yearly" ? "PRO" : null),
}));

// ── Mock the customer resolver (its own self-heal logic is unit-tested in
//    lib/__tests__/stripe-customer.test.ts) ──────────────────────────────────
const mockGetOrCreateCustomer = vi.fn();
vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: (...a: unknown[]) => mockGetOrCreateCustomer(...a),
}));

import { POST } from "../pro/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/pricing/decision/pro", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/pricing/decision/pro", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubRetrieve.mockResolvedValue(null);
    mockSubUpdate.mockResolvedValue(null);
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe/x" });
    mockGetOrCreateCustomer.mockResolvedValue("cus_resolved");
  });

  it("rejects an unauthenticated caller with 401", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(makeReq({ interval: "yearly" }));
    expect(res.status).toBe(401);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("rejects an invalid interval with 400", async () => {
    const res = await POST(makeReq({ interval: "weekly" }));
    expect(res.status).toBe(400);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("creates a checkout session and returns its URL with the resolved customer", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      stripeCustomerId: "cus_existing",
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockGetOrCreateCustomer.mockResolvedValue("cus_existing");

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.url).toBe("https://checkout.stripe/x");
    // Customer is resolved through the self-healing helper, then handed to
    // checkout — never read raw off the user row.
    expect(mockGetOrCreateCustomer).toHaveBeenCalledTimes(1);
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
    const arg = mockCheckoutCreate.mock.calls[0][0];
    expect(arg.customer).toBe("cus_existing");
    expect(arg.line_items[0].price).toBe("price_yearly");
    expect(arg.success_url).toContain("/pricing/decide?status=success");
  });

  it("uses the freshly-resolved customer id the helper returns", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: null,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockGetOrCreateCustomer.mockResolvedValue("cus_new");

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    const arg = mockCheckoutCreate.mock.calls[0][0];
    expect(arg.customer).toBe("cus_new");
    expect(arg.line_items[0].price).toBe("price_monthly");
  });

  it("returns 502 (not an unhandled 500) when Stripe checkout throws", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      stripeCustomerId: "cus_x",
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockCheckoutCreate.mockRejectedValue(
      Object.assign(new Error("No such customer"), { code: "resource_missing" }),
    );

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.error).toMatch(/could not start checkout/i);
  });

  it("returns 502 when the customer resolver itself fails", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      stripeCustomerId: "cus_x",
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockGetOrCreateCustomer.mockRejectedValue(new Error("Stripe down"));

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(502);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ ASSERTED A 409 UNTIL 2026-08-31 — see the sibling note in lite.test.ts.
   * A live subscriber picking Pro on /pricing/decide is moved IN PLACE now;
   * the only thing the old refusal really guarded (no SECOND subscription) is
   * still asserted, and `trialDecisionMade` is still cleared, by the same
   * write that records the new plan.
   */
  it("moves a live subscriber onto Pro IN PLACE — no second subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      plan: "MAX",
      stripeCustomerId: "cus_x",
      stripeSubscriptionId: "sub_active",
      stripePriceId: "price_max_year",
      stripePriceInterval: "year",
      trialDecisionMade: false,
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_active",
      status: "active",
      items: {
        data: [
          {
            id: "si_1",
            price: { id: "price_max_year", recurring: { interval: "year" } },
          },
        ],
      },
      cancel_at: 1_800_000_000,
    });
    mockSubUpdate.mockResolvedValue({
      id: "sub_active",
      items: { data: [{ price: { id: "price_yearly" } }] },
      cancel_at: null,
    });

    // Yearly → yearly: a TIER step down, not a shortened commitment.
    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
    const params = mockSubUpdate.mock.calls[0][1];
    expect(params.proration_behavior).toBe("create_prorations");
    expect(params.cancel_at).toBeNull();
    expect(params).not.toHaveProperty("cancel_at_period_end");
    // The decide-screen wall is done with them.
    expect(mockUserUpdate.mock.calls[0][0].data.trialDecisionMade).toBe(true);
    // ⛔ And the pending 2026-09-15 cancellation is cleared in the DB too —
    // the response's null `cancel_at` is what gets written back.
    expect(mockUserUpdate.mock.calls[0][0].data.planExpiresAt).toBeNull();
  });

  /** ⚠️ THE COMMITMENT GUARD SURVIVES. Only the TIER step down was unblocked. */
  it("still refuses a yearly → monthly commitment shrink, and says where to go", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      plan: "MAX",
      stripeCustomerId: "cus_x",
      stripeSubscriptionId: "sub_active",
      stripePriceId: "price_max_year",
      stripePriceInterval: "year",
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.nextHref).toBe("/billing");
    expect(mockSubUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("returns 404 when the user row is missing", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const res = await POST(makeReq({ interval: "yearly" }));
    expect(res.status).toBe(404);
  });

});
