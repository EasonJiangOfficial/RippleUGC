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
    process.env.NEXTAUTH_URL = "https://app.test";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe/max" });
    mockGetOrCreateCustomer.mockResolvedValue("cus_resolved");
    mockGuardAdminImpersonation.mockResolvedValue(null);
  });

  /**
   * ═══ BLOCKER 3 — A SECOND SUBSCRIPTION ON TOP OF A LIVE ONE ═══════════════
   *
   * The guard read `user.plan === "MAX" && user.stripeSubscriptionId?.startsWith("sub_")`
   * — a raw plan-NAME comparison AND'd onto the subscription check. Its `lite`
   * and `pro` siblings ask only the subscription question, and are correct.
   * Here, a user already paying for PRO has `plan === "PRO"`, so the first
   * conjunct was false, the guard let them through, and Stripe opened a SECOND
   * subscription: $149 + $349 a month, billed simultaneously.
   *
   * It is not self-healing either. `deactivatePro` keys off the ONE
   * `stripeSubscriptionId` on the row, so the orphaned subscription is
   * invisible to every cleanup path — a human has to find it in Stripe.
   */
  it("BLOCKER 3 REGRESSION: an already-paying PRO subscriber is REFUSED (409) and NO second checkout is created", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "pro@test.com",
      name: "Paying Pro",
      plan: "PRO",
      stripeCustomerId: "cus_pro",
      stripeSubscriptionId: "sub_live_pro",
      trialDecisionMade: true,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(409);
    // NEVER call Stripe: a second subscription bills a live customer twice.
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("BLOCKER 3 REGRESSION: no plan name gets a free pass — LITE and FREE-stored subscribers are refused too", async () => {
    // The bug was a plan-NAME conjunct, so every name other than MAX was a
    // hole. A stored plan of FREE with a live `sub_` (a lapsed-webhook row) is
    // the nastiest one: it looks unsubscribed by name and is not.
    for (const plan of ["LITE", "PRO", "FREE"]) {
      vi.clearAllMocks();
      mockGuardAdminImpersonation.mockResolvedValue(null);
      mockUserUpdate.mockResolvedValue({});
      mockUserFindUnique.mockResolvedValue({
        id: "u1",
        email: "x@test.com",
        name: "X",
        plan,
        stripeCustomerId: "cus_x",
        stripeSubscriptionId: "sub_live",
        trialDecisionMade: true,
      });

      const res = await POST(makeReq({ interval: "monthly" }));

      expect(res.status).toBe(409);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    }
  });

  it("a SENTINEL subscription id is not a real subscription — an admin-override user can still check out", async () => {
    // `isRealStripeSubscriptionId` is keyed on the `sub_` prefix precisely so
    // `admin-override` / `dual-account-max` grants do not block a genuine
    // purchase. Pinning it here stops the fix from being over-tightened into a
    // truthiness check that would brick comped accounts.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "comped@test.com",
      name: "Comped",
      plan: "MAX",
      stripeCustomerId: "cus_comped",
      stripeSubscriptionId: "admin-override",
      trialDecisionMade: true,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
  });

  it("is blocked 403 while an admin is acting as this user (billing mutation guardrail)", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "creator@test.com",
      name: "Creator",
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(403);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("Q17 — a rostered/managed creator is NOT blocked: they subscribe through this very flow", async () => {
    // ⚠️ REVERSED BY spec Q17. This asserted a 400 for an ULTRA user: approval
    // NULLed `stripeSubscriptionId`, so the `sub_`-prefix "already subscribed"
    // check could not see a comped managed creator, and without the block they
    // could open a second checkout on top of a tier they already had.
    //
    // With ULTRA deleted there is no comp to double-bill on top of — PRO/MAX is
    // what entitles a managed creator now, so this checkout is HOW they pay.
    // Blocking them would stop them subscribing at all.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "managed@test.com",
      name: "Managed Creator",
      plan: "FREE",
      stripeCustomerId: "cus_managed",
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });

    const res = await POST(makeReq({ interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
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
