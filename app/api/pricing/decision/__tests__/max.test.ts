/**
 * Tests for POST /api/pricing/decision/max — the "Continue with Max" action of
 * the trial-end pricing decision. Focus: the B1 ULTRA self-serve block plus the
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

const mockCheckoutCreate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    checkout: { sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) } },
  },
  PLANS: {
    MAX: { monthlyPriceId: "price_max_month", yearlyPriceId: "price_max_year" },
  },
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
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe/max" });
    mockGetOrCreateCustomer.mockResolvedValue("cus_resolved");
  });

  it("blocks an ULTRA user with 400 and never touches Stripe (B1)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "ultra@test.com",
      name: "Ultra Creator",
      plan: "ULTRA",
      stripeCustomerId: "cus_ultra",
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/managed plan|contact support/i);
    expect(mockGetOrCreateCustomer).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("creates a Max checkout session for an eligible (non-ULTRA) user", async () => {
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

  it("returns 409 for an already-subscribed MAX user (existing behavior unchanged)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "max@test.com",
      name: "Max",
      plan: "MAX",
      stripeCustomerId: "cus_max",
      stripeSubscriptionId: "sub_active",
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(409);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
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
