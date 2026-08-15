/**
 * Tests for POST /api/pricing/decision/lite — "Continue with Lite".
 *
 * This route had NO tests. It gained two guards with the Blocker-3 sweep (the
 * shared `isRealStripeSubscriptionId` check, and the admin act-as guardrail
 * every other billing mutation already had), so it gets the checks that prove
 * both, plus the happy path they must not brick.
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
    checkout: {
      sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) },
    },
  },
  PLANS: {
    LITE: { monthlyPriceId: "price_lite_month", yearlyPriceId: "price_lite_year" },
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
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe/lite" });
    mockGetOrCreateCustomer.mockResolvedValue("cus_resolved");
    mockGuardAdminImpersonation.mockResolvedValue(null);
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

  it("refuses (409) a user who already holds a real Stripe subscription — no second subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...eligible,
      plan: "PRO",
      stripeSubscriptionId: "sub_live_pro",
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(409);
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
