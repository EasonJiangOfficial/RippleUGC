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
vi.mock("@/lib/stripe", () => ({
  stripe: {
    customers: { create: (...a: unknown[]) => mockCustomersCreate(...a) },
    checkout: {
      sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) },
    },
  },
  PLANS: {
    PRO: { monthlyPriceId: "price_monthly", yearlyPriceId: "price_yearly" },
  },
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

  it("rejects an already-subscribed user with 409", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      stripeCustomerId: "cus_x",
      stripeSubscriptionId: "sub_active",
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("Already subscribed");
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    // The lingering gate flag is cleared for the already-subscribed user.
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { trialDecisionMade: true },
    });
  });

  it("returns 404 when the user row is missing", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const res = await POST(makeReq({ interval: "yearly" }));
    expect(res.status).toBe(404);
  });

  it("Q17 — a managed creator with a NULL subscription reaches checkout (the B1 block is gone)", async () => {
    // ⚠️ REVERSED BY spec Q17. This asserted a 400 for an ULTRA user, because
    // approval NULLed `stripeSubscriptionId` and the `sub_`-prefix "already
    // subscribed" check therefore could not see a comped managed creator — so
    // without a block they could double-bill on top of a free tier.
    //
    // With ULTRA deleted there is nothing to double-bill on top of; PRO/MAX IS
    // the managed service now, and this checkout is how a managed creator pays
    // for it. `lib/stripe/checkout-guard.ts` is deleted along with the tier.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "managed@test.com",
      name: "Managed Creator",
      plan: "FREE",
      stripeCustomerId: "cus_managed",
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
  });
});
