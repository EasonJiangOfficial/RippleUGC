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

  it("creates a checkout session and returns its URL (existing customer)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      stripeCustomerId: "cus_existing",
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "yearly" }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.url).toBe("https://checkout.stripe/x");
    // Existing customer reused — no new customer created.
    expect(mockCustomersCreate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
    const arg = mockCheckoutCreate.mock.calls[0][0];
    expect(arg.customer).toBe("cus_existing");
    expect(arg.line_items[0].price).toBe("price_yearly");
    expect(arg.success_url).toContain("/pricing/decide?status=success");
  });

  it("creates a Stripe customer when the user has none", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: null,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockCustomersCreate.mockResolvedValue({ id: "cus_new" });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCustomersCreate).toHaveBeenCalledTimes(1);
    const arg = mockCheckoutCreate.mock.calls[0][0];
    expect(arg.customer).toBe("cus_new");
    expect(arg.line_items[0].price).toBe("price_monthly");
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
});
