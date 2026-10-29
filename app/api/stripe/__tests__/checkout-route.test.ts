import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
    },
  },
}));

const mockCustomerCreate = vi.fn();
const mockCheckoutCreate = vi.fn();
const mockSubscriptionRetrieve = vi.fn();
const mockSubscriptionUpdate = vi.fn();
// Mutable so a test can blank out a price id to exercise the
// "billing not configured" 503 guard. Defined via vi.hoisted so it exists
// before the hoisted vi.mock factory runs.
const { PLANS } = vi.hoisted(() => ({
  PLANS: {
    PRO: { monthlyPriceId: "price_pro_month", yearlyPriceId: "price_pro_year" },
    MAX: { monthlyPriceId: "price_max_month", yearlyPriceId: "price_max_year" },
    LITE: { monthlyPriceId: "price_lite_month", yearlyPriceId: "price_lite_year" },
  },
}));
const DEFAULT_PLANS = JSON.parse(JSON.stringify(PLANS));
vi.mock("@/lib/stripe", () => ({
  PLANS,
  planForPriceId: (priceId: string) =>
    priceId.startsWith("price_max") ? "MAX" : "PRO",
  stripe: {
    customers: { create: (...args: unknown[]) => mockCustomerCreate(...args) },
    checkout: {
      sessions: { create: (...args: unknown[]) => mockCheckoutCreate(...args) },
    },
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubscriptionRetrieve(...args),
      update: (...args: unknown[]) => mockSubscriptionUpdate(...args),
    },
  },
}));

// The customer resolver (stale-customer self-heal) is unit-tested separately in
// lib/__tests__/stripe-customer.test.ts; here we mock it to return the user's
// id (or a fresh one) so the route's own flow is exercised in isolation.
const mockGetOrCreateCustomer = vi.fn();
vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: (...args: unknown[]) =>
    mockGetOrCreateCustomer(...args),
}));

vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

// HYPER CREDITS: the in-place upgrade path grants immediately rather than
// leaving the creator to wait for the webhook or the 03:00 cron. Mocked here so
// this stays a route test; the grant's own idempotency is proved in
// lib/credits/__tests__/activation.test.ts.
const mockGrantCredits = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: (...args: unknown[]) => mockGrantCredits(...args),
}));

import { POST } from "../checkout/route";
import { ALERT_CODES } from "@/lib/alerts/registry";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/stripe/checkout", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/stripe/checkout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_URL = "http://localhost:3000";
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    // Default: resolve the user's existing customer id, or "cus_new" when none.
    mockGetOrCreateCustomer.mockImplementation(
      async (u: { stripeCustomerId: string | null }) =>
        u.stripeCustomerId ?? "cus_new",
    );
    // Restore price ids mutated by the "not configured" test.
    PLANS.PRO = { ...DEFAULT_PLANS.PRO };
    PLANS.MAX = { ...DEFAULT_PLANS.MAX };
  });

  // billing-F4: one click on /pricing must not swap a legacy Lite subscriber
  // ($49, 3 UGC deals / 40 posts a day) onto the new $29 Lite (1 / 5).
  describe("a legacy Lite subscriber choosing the new Lite", () => {
    const LEGACY_USER = {
      id: "u1",
      email: "lite@example.com",
      name: "Lite User",
      plan: "LITE",
      liteLegacyLimits: true,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      stripePriceId: "price_lite_old49",
    };

    it("is refused 409 LEGACY_LITE_CONFIRM with the limits, before Stripe is called", async () => {
      process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY = "price_lite_old49";
      mockUserFindUnique.mockResolvedValue(LEGACY_USER);
      const res = await POST(req({ tier: "LITE", interval: "monthly" }));
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe("LEGACY_LITE_CONFIRM");
      expect(body.error).toContain("3 UGC deals and 40 posts a day");
      expect(body.error).toContain("1 UGC deal and 5 posts a day");
      expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
      expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });

    it("goes through once confirmed", async () => {
      process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY = "price_lite_old49";
      mockUserFindUnique.mockResolvedValue(LEGACY_USER);
      mockSubscriptionRetrieve.mockResolvedValue({
        id: "sub_1",
        status: "active",
        items: { data: [{ id: "si_1", price: { id: "price_lite_old49" } }] },
      });
      mockSubscriptionUpdate.mockResolvedValue({
        id: "sub_1",
        status: "active",
        items: { data: [{ id: "si_1", price: { id: "price_lite_month" } }] },
      });
      const res = await POST(req({ tier: "LITE", interval: "monthly", confirmLegacyLite: true }));
      const body = await res.json().catch(() => ({}));
      expect(body.code).toBeUndefined();
      expect(mockSubscriptionRetrieve).toHaveBeenCalled();
    });

    it("a new-price Lite subscriber (flag false) is never asked", async () => {
      mockUserFindUnique.mockResolvedValue({ ...LEGACY_USER, liteLegacyLimits: false, stripePriceId: "price_lite_year" });
      const res = await POST(req({ tier: "LITE", interval: "monthly" }));
      const body = await res.json().catch(() => ({}));
      expect(body.code).toBeUndefined();
    });
  });

  it("updates an existing real subscription instead of creating a second checkout subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "pro@example.com",
      name: "Pro User",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
    });

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
      "sub_1",
      {
        items: [{ id: "si_1", price: "price_max_month" }],
        proration_behavior: "create_prorations",
        metadata: { userId: "u1" },
      },
      // Idempotency key is derived from the subscription/item/target-price
      // "upgrade intent" plus a coarse time bucket (see route comment) —
      // assert its shape rather than the exact bucket value (time-dependent).
      {
        idempotencyKey: expect.stringMatching(
          /^stripe-checkout-upgrade:sub_1:si_1:price_max_month:\d+$/,
        ),
      },
    );
    const updateParams = mockSubscriptionUpdate.mock.calls[0][1];
    expect(updateParams).not.toHaveProperty("cancel_at_period_end");
    expect(updateParams).not.toHaveProperty("cancel_at");
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: expect.objectContaining({
        plan: "MAX",
        stripeSubscriptionId: "sub_1",
        stripePriceId: "price_max_month",
      }),
    });
    expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
    // 2026-10-23 ruling: plans grant no credits ("Don't offer any credits"),
    // so the upgrade writes the plan and grants nothing.
    expect(mockGrantCredits).not.toHaveBeenCalled();
  });

  /**
   * ═══ THE 15 SEPTEMBER BUG, PINNED ══════════════════════════════════════════
   *
   * Owner, 2026-08-31: *"For September 15th only cancel the plan if they have
   * not already chosen one of the new plans"*.
   *
   * `scripts/creator-catalyst-winddown.mts` sets `cancel_at` — an explicit
   * timestamp, NOT `cancel_at_period_end` — on 24 live Creator Catalyst
   * subscriptions, dated COMMUNITY_FUNDING_ENDS_AT (2026-09-15). A subscription
   * carrying a future `cancel_at` is still `status: "active"`, so buying a V2
   * plan lands on THIS in-place-update path.
   *
   * ⚠️ THE TWO FIELDS ARE INDEPENDENT. `cancel_at_period_end: false` clears the
   * flag and leaves `cancel_at` exactly where it was. Before the fix this
   * sequence ended with `planExpiresAt` written straight back as 2026-09-15
   * from the response, `needsExpiredPlanDecision` walling the member on the
   * 15th, and Stripe deleting the subscription they had paid for on 1 September.
   *
   * The fake below models Stripe honestly: it echoes `cancel_at` back UNLESS
   * the request explicitly empties it. That is what makes this a test of the
   * behaviour rather than of a mock that always returns null.
   */
  it("⛔ clears an explicit cancel_at, so a Catalyst member who buys before the 15th keeps their plan", async () => {
    const WINDDOWN_CANCEL_AT = Math.floor(
      new Date("2026-09-15T00:00:00.000Z").getTime() / 1000,
    );

    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "catalyst@example.com",
      name: "Catalyst Member",
      // A step UP. (A step DOWN reaches the same update call since
      // 2026-08-31 — plan-transitions.test.ts pins `cancel_at: null` on that
      // path too, so neither direction can lose this line.)
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      cancel_at: WINDDOWN_CANCEL_AT,
      cancel_at_period_end: false,
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });
    mockSubscriptionUpdate.mockImplementation(
      async (_id: string, params: { cancel_at?: number | null | "" }) => ({
        id: "sub_1",
        // Stripe only empties `cancel_at` when the request says so.
        cancel_at:
          params.cancel_at === null || params.cancel_at === ""
            ? null
            : WINDDOWN_CANCEL_AT,
        items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
      }),
    );

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({ cancel_at: null }),
      expect.anything(),
    );
    expect(mockSubscriptionUpdate.mock.calls[0][1]).not.toHaveProperty(
      "cancel_at_period_end",
    );
    // THE POINT OF THE WHOLE TEST: the row no longer carries the wind-down date,
    // so needsExpiredPlanDecision (lib/plan-expiry.ts) cannot fire on the 15th.
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: expect.objectContaining({ plan: "MAX", planExpiresAt: null }),
    });
  });

  // 2026-10-23 ruling: plans grant no credits, so there is no grant to fail and
  // no CREDIT_ACTIVATION_GRANT_FAILED alert (the code is retired).
  it("never calls the activation grant and raises no grant-failure alert", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "pro@example.com",
      name: "Pro User",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
    });
    mockGrantCredits.mockRejectedValueOnce(new Error("ledger unavailable"));

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockGrantCredits).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ code: "CREDIT_ACTIVATION_GRANT_FAILED" }),
    );
  });

  it("passes the SAME idempotencyKey for two calls within the same time bucket (double-submit protection)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "pro@example.com",
      name: "Pro User",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
    });

    await POST(req({ tier: "MAX", interval: "monthly" }));
    await POST(req({ tier: "MAX", interval: "monthly" }));

    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(2);
    const firstKey = mockSubscriptionUpdate.mock.calls[0][2].idempotencyKey;
    const secondKey = mockSubscriptionUpdate.mock.calls[1][2].idempotencyKey;
    // Same subscription/item/target-price within the same (sub-minute) test
    // run collapses to the same key — a double-submit/retry against Stripe
    // with this key is a no-op replay, not a second proration.
    expect(secondKey).toBe(firstKey);
  });

  it("short-circuits as a no-op when the live subscription is ALREADY on the requested price", async () => {
    // Simulates a duplicate submit that raced a prior identical request to
    // completion on Stripe's side (or any other drift) — the retrieved item
    // is already on the target price. Must not call subscriptions.update
    // (no second proration) and must not touch the DB write either.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "pro@example.com",
      name: "Pro User",
      plan: "PRO", // stale/lagging DB plan — NOT equal to requested tier,
      // so this doesn't hit the earlier "Already subscribed" 409 guard.
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
    });

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
  });

  it("falls through to a fresh Checkout when the existing subscription is canceled (trial ended)", async () => {
    // Regression: a user whose trial subscription ended (canceled in Stripe) but
    // whose stripeSubscriptionId is still set must be able to re-subscribe. The
    // route must NOT call subscriptions.update on a canceled sub (Stripe throws);
    // it must fall through to a fresh Checkout Session.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "expired@example.com",
      name: "Expired Trial",
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_dead",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_dead",
      status: "canceled",
      items: { data: [{ id: "si_dead", price: { id: "price_pro_month" } }] },
    });
    mockCheckoutCreate.mockResolvedValue({
      url: "https://checkout.stripe.test/fresh",
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).toHaveBeenCalled();
    expect(body.url).toBe("https://checkout.stripe.test/fresh");
  });

  it("falls through to a fresh Checkout when the subscription was deleted on Stripe (resource_missing)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "gone@example.com",
      name: null,
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_gone",
    });
    mockSubscriptionRetrieve.mockRejectedValue({ code: "resource_missing" });
    mockCheckoutCreate.mockResolvedValue({
      url: "https://checkout.stripe.test/gone",
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).toHaveBeenCalled();
    expect(body.url).toBe("https://checkout.stripe.test/gone");
  });

  it("returns 502 and does NOT create a duplicate sub on a transient retrieve error (Codex)", async () => {
    // A network/5xx error retrieving a possibly-live sub must NOT fall through
    // to a new checkout — that would double-bill. Surface a 502 to retry.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "live@example.com",
      name: null,
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_live",
    });
    mockSubscriptionRetrieve.mockRejectedValue(new Error("network blip"));

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(body.error).toMatch(/couldn't start checkout/i);
  });

  it("returns 409 (no duplicate) when a LIVE subscription has no billable item (Bugbot)", async () => {
    // A live sub with an empty items list is abnormal — it must NOT fall through
    // to a fresh Checkout (double-bill); return 409 instead.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "noitem@example.com",
      name: null,
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_live2",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_live2",
      status: "active",
      items: { data: [] },
    });

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(body.error).toMatch(/no billable item/i);
  });

  it("keeps normal Checkout Session flow when there is no existing real subscription", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "free@example.com",
      name: null,
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe.test/s" });

    const res = await POST(req({ tier: "PRO", interval: "yearly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockGetOrCreateCustomer).toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_new",
        mode: "subscription",
        line_items: [{ price: "price_pro_year", quantity: 1 }],
      }),
    );
    expect(body.url).toBe("https://checkout.stripe.test/s");
  });

  /**
   * ═══ OWNER RULING, 2026-08-31 — A TIER STEP DOWN IS ALLOWED IN PLACE ══════
   *
   * This test used to assert the OPPOSITE: MAX → PRO on a live subscription
   * 409'd with `moneyDownRefusal` and never reached Stripe. That refusal broke
   * merge day. Every still-subscribed user is routed to /pricing/decide and
   * asked to pick Lite, Pro or Max, and 24 Creator Catalyst members hold live
   * MAX subscriptions — so the product 409'd the cheapest option it had just
   * told them to choose.
   *
   * The guard was protecting against an in-place swap that "bills the wrong
   * price or strips entitlement already paid for". That is a COMMITMENT
   * shrink, and it still refuses (see plan-transitions.test.ts). A tier step
   * down at the same interval prorates instead: Stripe credits the unused part
   * of the old price. Owner on that credit: *"yeah that's fine"* — it is a
   * customer credit balance, never a refund, and no refund path exists.
   */
  it("lets a live MAX subscriber step DOWN to PRO in place, prorated (owner ruling 2026-08-31)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "max@example.com",
      name: "Max User",
      plan: "MAX",
      stripeCustomerId: "cus_max",
      stripeSubscriptionId: "sub_max",
      stripePriceId: "price_max_month",
      stripePriceInterval: "month",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_max",
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
    });
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_max",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
      "sub_max",
      expect.objectContaining({
        items: [{ id: "si_1", price: "price_pro_month" }],
        proration_behavior: "create_prorations",
      }),
      expect.anything(),
    );
    const updateParams = mockSubscriptionUpdate.mock.calls[0][1];
    expect(updateParams).not.toHaveProperty("cancel_at_period_end");
    expect(updateParams).not.toHaveProperty("cancel_at");
    // ⛔ In place, never a second subscription — that is the path that prorates.
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: expect.objectContaining({
        plan: "PRO",
        stripePriceId: "price_pro_month",
      }),
    });
    expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
  });

  it("still 409s a COMMITMENT shrink and does NOT touch Stripe (the half of the guard that stays)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "max@example.com",
      name: "Max User",
      plan: "MAX",
      stripeCustomerId: "cus_max",
      stripeSubscriptionId: "sub_max",
      stripePriceId: "price_max_year",
      stripePriceInterval: "year",
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/changing to a smaller plan happens in billing/i);
    expect(body.nextHref).toBe("/billing");
    // No Stripe mutation should have happened.
    expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("allows an effective-MAX user WITHOUT a real subscription (trial/admin) to buy PRO", async () => {
    // plan === "MAX" but no real Stripe subscription (e.g. an active trial, or
    // an admin override). The downgrade guard must NOT fire — they can still
    // purchase PRO through normal checkout.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "trial@example.com",
      name: null,
      plan: "MAX",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe.test/t" });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).toHaveBeenCalled();
    expect(body.url).toBe("https://checkout.stripe.test/t");
  });

  it("returns 503 + alert and does NOT call Stripe when the price id is not configured", async () => {
    // Blank out the PRO yearly price to simulate a runtime missing the env.
    PLANS.PRO.yearlyPriceId = "";
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "free@example.com",
      name: null,
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    const res = await POST(req({ tier: "PRO", interval: "yearly" }));
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.error).toMatch(/billing isn't configured/i);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED,
      }),
    );
    expect(mockGetOrCreateCustomer).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });


  it("returns 400 (not 500) on a malformed JSON body", async () => {
    const badReq = new NextRequest("http://localhost/api/stripe/checkout", {
      method: "POST",
      body: "{ not json",
    });

    const res = await POST(badReq);

    expect(res.status).toBe(400);
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });

  it("returns 502 + alert (not an unhandled 500) when Stripe fails mid-checkout", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "free@example.com",
      name: null,
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });
    mockGetOrCreateCustomer.mockRejectedValue(new Error("stripe down"));

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toMatch(/couldn't start checkout/i);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_CHECKOUT_FAILED,
      }),
    );
  });

  it("lets a live PRO subscriber switch monthly to yearly on the same tier", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "pro@example.com",
      name: "Pro User",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_pro_year" } }] },
    });

    const res = await POST(req({ tier: "PRO", interval: "yearly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({
        items: [{ id: "si_1", price: "price_pro_year" }],
      }),
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(
          /^stripe-checkout-upgrade:sub_1:si_1:price_pro_year:\d+$/,
        ),
      }),
    );
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
  });

  it("lets a trial MAX with no real Stripe sub check out MAX (no portal path)", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "trial@example.com",
      name: null,
      plan: "MAX",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });
    mockCheckoutCreate.mockResolvedValue({ url: "https://checkout.stripe.test/trial-max" });

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.error).not.toBe("Already subscribed");
    expect(mockCheckoutCreate).toHaveBeenCalled();
    expect(body.url).toBe("https://checkout.stripe.test/trial-max");
  });

  it("lets a subscriber reselect the same price to clear a scheduled cancellation", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      stripePriceId: "price_pro_month",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      cancel_at: 1_800_000_000,
      cancel_at_period_end: false,
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({ cancel_at: null }),
      expect.anything(),
    );
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("treats an unchanged same-price subscription as a no-op", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      stripePriceId: "price_pro_month",
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      cancel_at: null,
      cancel_at_period_end: false,
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("still 409s ADMIN as already subscribed", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "admin@example.com",
      name: "Admin",
      plan: "ADMIN",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toBe("Already subscribed");
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
  });
});
