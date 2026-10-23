/**
 * ═══ A CUSTOMER MUST BE ABLE TO PAY US LESS ════════════════════════════════
 *
 * Two structural dead ends in `POST /api/stripe/checkout`, both of which ended
 * in a cancelled subscription because the product offered no smaller thing to
 * buy:
 *
 *   1. INTERVAL CHANGE WAS UNREACHABLE. The route refused with 409 "Already
 *      subscribed" whenever `user.plan === tier` — BEFORE it resolved the
 *      price id. A PRO-monthly customer who flipped the toggle to Yearly and
 *      pressed buy was bounced to /dashboard with no explanation, because the
 *      only thing that changed about their request was the half the guard
 *      never looked at.
 *
 *   2. DOWNGRADE REFUSALS NAMED NO ROUTE. PRO→LITE / MAX→PRO / MAX→LITE were
 *      refused with prose pointing at "billing" — a page that did not exist,
 *      in a body carrying no `nextHref`, so `planRefusalAction` returned null
 *      and even a correct refusal notice rendered with no button.
 *
 * The rule these tests pin, and the reason for it:
 *   · MONEY UP  (higher tier, or monthly→yearly) — in-place `subscriptions.
 *     update` with `create_prorations`. They pay the difference now, Stripe
 *     prorates, and they land back on /dashboard entitled immediately.
 *   · TIER STEP DOWN at the SAME interval — ALSO in place, since 2026-08-31.
 *     It used to be refused with the interval shrink below, under the same
 *     "bills the wrong price / strips paid-for entitlement" reasoning. That
 *     reasoning does not hold here: `create_prorations` on the EXISTING
 *     subscription credits the unused part of the old price. And the refusal
 *     broke merge day — every still-subscribed user is routed to
 *     /pricing/decide to pick Lite, Pro or Max, and the 24 Creator Catalyst
 *     members on live MAX subscriptions reach it at their 2026-09-15 cutoff,
 *     so the product 409'd the cheapest plan it had just told them to choose.
 *     ⚠️ Stripe does NOT refund a negative proration — it becomes a customer
 *     credit balance against future invoices. Owner ruling, 2026-08-31:
 *     *"On the downgrade credit thing, yeah that's fine"*. No refund path.
 *   · MONEY DOWN ON THE COMMITMENT (yearly→monthly) — STILL not checkout's
 *     job, and this half of the guard is unchanged. An in-place swap here
 *     drops the customer onto the monthly price while they have already paid
 *     for the rest of the year. It is refused with `nextHref: "/billing"` so
 *     the refusal carries a real button, and /billing hands it to the Stripe
 *     portal, which shows the price and the effective date and takes the
 *     confirmation.
 *   · SAME TIER AND PRICE — successful no-op after checking live Stripe, so
 *     a pending cancellation can be cleared if one exists.
 *   · LITE — OFF SALE since 2026-10-21 (owner: "Old plans exactly", Pro and
 *     Max). Checkout answers a LITE request with a 400 and never calls Stripe;
 *     an existing LITE subscriber may still move UP. This REPLACES the
 *     2026-08-31 "step down to Lite in place" cases, whose spec the owner
 *     withdrew.
 *
 * Every Stripe call is a fake. Nothing in this file may reach the network.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const persistLitePlanChangeMock = vi.hoisted(() => vi.fn(async (userId: string, data: unknown) => mockUserUpdate({ where: { id: userId }, data })));
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: persistLitePlanChangeMock }));

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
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

const mockCheckoutCreate = vi.fn();
const mockSubscriptionRetrieve = vi.fn();
const mockSubscriptionUpdate = vi.fn();
const { PLANS } = vi.hoisted(() => ({
  PLANS: {
    LITE: { monthlyPriceId: "price_lite_month", yearlyPriceId: "price_lite_year" },
    PRO: { monthlyPriceId: "price_pro_month", yearlyPriceId: "price_pro_year" },
    MAX: { monthlyPriceId: "price_max_month", yearlyPriceId: "price_max_year" },
  },
}));
vi.mock("@/lib/stripe", () => ({
  PLANS,
  planForPriceId: (priceId: string) =>
    priceId.startsWith("price_max")
      ? "MAX"
      : priceId.startsWith("price_lite")
        ? "LITE"
        : "PRO",
  stripe: {
    checkout: {
      sessions: { create: (...args: unknown[]) => mockCheckoutCreate(...args) },
    },
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubscriptionRetrieve(...args),
      update: (...args: unknown[]) => mockSubscriptionUpdate(...args),
    },
  },
}));

vi.mock("@/lib/stripe-billed-amount", () => ({
  subscriptionBilledAmount: (sub: {
    items: { data: { price: { id: string; unit_amount?: number } }[] };
  }) => ({
    amountCents: sub.items.data[0]?.price.unit_amount ?? 1000,
    interval: sub.items.data[0]?.price.id.endsWith("_year") ? "year" : "month",
  }),
}));

const mockGetOrCreateCustomer = vi.fn();
vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: (...args: unknown[]) =>
    mockGetOrCreateCustomer(...args),
}));

vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: vi.fn(async () => ({})),
}));

vi.mock("@/lib/referral/checkout-discount", () => ({
  applyReferralDiscountToCheckoutSessionParams: async (
    _userId: string,
    params: unknown,
  ) => params,
}));

import { POST } from "../checkout/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/stripe/checkout", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** A real paying subscriber sitting on `priceId`. */
function subscriber(plan: string, priceId: string) {
  mockUserFindUnique.mockResolvedValue({
    id: "u1",
    email: "payer@example.com",
    plan,
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_1",
    stripePriceId: priceId,
    stripePriceInterval: priceId.endsWith("_year") ? "year" : "month",
  });
  mockSubscriptionRetrieve.mockResolvedValue({
    id: "sub_1",
    status: "active",
    items: { data: [{ id: "si_1", price: { id: priceId } }] },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockUserUpdate.mockResolvedValue({});
  mockGetOrCreateCustomer.mockResolvedValue("cus_1");
  mockCheckoutCreate.mockResolvedValue({ url: "https://stripe.test/checkout" });
});

describe("same-tier interval change (P2 — was structurally unreachable)", () => {
  it("PRO monthly → PRO yearly swaps the price in place instead of 409ing", async () => {
    subscriber("PRO", "price_pro_month");
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_pro_year" } }] },
    });

    const res = await POST(req({ tier: "PRO", interval: "yearly" }));
    const body = await res.json();

    // THE REGRESSION: this was 409 "Already subscribed", decided before the
    // route ever looked at which price the customer asked for.
    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({
        items: [{ id: "si_1", price: "price_pro_year" }],
        proration_behavior: "create_prorations",
      }),
      expect.anything(),
    );
    // Never a SECOND subscription for a customer who already has a live one.
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
  });

  it("records the new interval, so /billing cannot show the price they left", async () => {
    subscriber("PRO", "price_pro_month");
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_pro_year" } }] },
    });

    await POST(req({ tier: "PRO", interval: "yearly" }));

    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: expect.objectContaining({
        plan: "PRO",
        stripePriceId: "price_pro_year",
        stripePriceInterval: "year",
      }),
    });
  });

  it("PRO yearly → PRO monthly is money DOWN, so it is routed to /billing", async () => {
    subscriber("PRO", "price_pro_year");

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.nextHref).toBe("/billing");
    // An in-place swap here would drop them onto the monthly price while they
    // have already paid for the rest of the year.
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
  });

  it("PRO yearly → MAX monthly is still money DOWN (interval), so it is routed to /billing", async () => {
    // /pricing defaults to yearly but the toggle can send monthly. The old
    // guard only fired when tier AND interval both shrank, so a yearly PRO
    // subscriber clicking Max on the monthly toggle was swapped in place
    // with create_prorations and lost the rest of the year.
    subscriber("PRO", "price_pro_year");

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.nextHref).toBe("/billing");
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("PRO yearly → MAX yearly is money UP, so it still swaps in place", async () => {
    subscriber("PRO", "price_pro_year");
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_max_year" } }] },
    });

    const res = await POST(req({ tier: "MAX", interval: "yearly" }));

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("a yearly subscriber whose stripePriceInterval column is null still cannot shorten", async () => {
    // The interval column was added later. A live yearly sub with a null
    // column used to skip the DB guard and fall through to in-place update.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "payer@example.com",
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      stripePriceId: "price_pro_year",
      stripePriceInterval: null,
    });
    mockSubscriptionRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: {
        data: [
          {
            id: "si_1",
            price: { id: "price_pro_year", recurring: { interval: "year" } },
          },
        ],
      },
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.nextHref).toBe("/billing");
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
  });

  it("returns a successful no-op for the same tier and price without touching Stripe", async () => {
    subscriber("PRO", "price_pro_month");

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
    expect(mockSubscriptionRetrieve).toHaveBeenCalledWith("sub_1");
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("a trial-funded MAX user with NO real subscription can still buy MAX", async () => {
    // `user.plan` is "MAX" for every trial signup, so the old `plan === tier`
    // guard 409'd the exact purchase the trial exists to produce.
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "trial@example.com",
      plan: "MAX",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      stripePriceId: null,
      stripePriceInterval: null,
    });

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.url).toBe("https://stripe.test/checkout");
  });
});

describe("a live subscriber may step DOWN a tier in place (owner ruling, 2026-08-31)", () => {
  // The merge-day case, and the reason the tier half of the guard was
  // narrowed: /pricing/decide offers Lite, Pro and Max to people who already
  // hold a live subscription, and 24 of them are on MAX.
  for (const [from, fromPrice, to, toPrice, interval] of [
    ["MAX", "price_max_month", "PRO", "price_pro_month", "monthly"],
    ["MAX", "price_max_year", "PRO", "price_pro_year", "yearly"],
  ] as const) {
    it(`${from} → ${to} (${interval}) swaps the price in place, prorated, with no second subscription`, async () => {
      subscriber(from, fromPrice);
      mockSubscriptionUpdate.mockResolvedValue({
        id: "sub_1",
        cancel_at: null,
        items: { data: [{ id: "si_1", price: { id: toPrice } }] },
      });

      const res = await POST(req({ tier: to, interval }));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(mockSubscriptionUpdate).toHaveBeenCalledWith(
        "sub_1",
        expect.objectContaining({
          items: [{ id: "si_1", price: toPrice }],
          // The credit for the unused part of the old price comes from THIS.
          proration_behavior: "create_prorations",
        }),
        expect.anything(),
      );
      const updateParams = mockSubscriptionUpdate.mock.calls[0][1];
      expect(updateParams).not.toHaveProperty("cancel_at_period_end");
      expect(updateParams).not.toHaveProperty("cancel_at");
      // ⛔ Never a second subscription — the in-place update is the ONLY path
      // that prorates. A fresh Checkout would double-bill the overlap.
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
      expect(mockUserUpdate).toHaveBeenCalledWith({
        where: { id: "u1" },
        data: expect.objectContaining({ plan: to, stripePriceId: toPrice }),
      });
      expect(body.url).toBe("http://localhost:3000/dashboard?upgraded=true");
    });
  }

  it("a step UP still works — narrowing the guard did not disturb the upgrade path", async () => {
    subscriber("LITE", "price_lite_month");
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_max_month" } }] },
    });

    const res = await POST(req({ tier: "MAX", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalled();
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });
});

describe("what the guard STILL refuses: a shorter commitment", () => {
  // Unchanged behaviour, kept pinned. A yearly subscriber cannot shorten to
  // monthly through checkout no matter which tier they aim at — that is the
  // case where an in-place swap really does strip paid-for entitlement.
  for (const [from, fromPrice, to] of [
    ["MAX", "price_max_year", "PRO"],
    ["PRO", "price_pro_year", "MAX"],
  ] as const) {
    it(`${from} yearly → ${to} monthly refuses with a reachable nextHref, not bare prose`, async () => {
      subscriber(from, fromPrice);

      const res = await POST(req({ tier: to, interval: "monthly" }));
      const body = await res.json();

      expect(res.status).toBe(409);
      // THE REGRESSION: the body said "Manage your plan in billing" and carried
      // no field any client could turn into a button.
      expect(body.nextHref).toBe("/billing");
      expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });
  }

  it("a trial/admin user with NO real subscription may still buy a lower tier", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "trial@example.com",
      plan: "MAX",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      stripePriceId: null,
      stripePriceInterval: null,
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockCheckoutCreate).toHaveBeenCalled();
  });

  it("ADMIN is still refused outright", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "admin@example.com",
      plan: "ADMIN",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      stripePriceId: null,
      stripePriceInterval: null,
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    expect(res.status).toBe(409);
  });
});

describe("the refusal body is consumable by planRefusalAction", () => {
  it("a commitment-shrink refusal yields the 'Manage billing' action", async () => {
    const { planRefusalAction } = await import("@/lib/plan/refusal-action");
    subscriber("MAX", "price_max_year");

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));
    const action = planRefusalAction(await res.json());

    expect(action).toEqual({ href: "/billing", label: "Manage billing" });
  });
});

describe("LITE is off sale (owner, 2026-10-21: \"Old plans exactly\")", () => {
  for (const interval of ["monthly", "yearly"] as const) {
    it(`a live PRO subscriber asking for LITE (${interval}) gets a 400 and Stripe is never called`, async () => {
      subscriber("PRO", interval === "yearly" ? "price_pro_year" : "price_pro_month");

      const res = await POST(req({ tier: "LITE", interval }));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.code).toBe("LITE_OFF_SALE");
      expect(body.error).toMatch(/Lite is no longer available/);
      expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
      expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
      expect(mockUserUpdate).not.toHaveBeenCalled();
    });
  }

  it("a user with NO subscription asking for LITE gets a 400, not a checkout", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      email: "trial@example.com",
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
      stripePriceInterval: null,
    });

    const res = await POST(req({ tier: "LITE", interval: "monthly" }));

    expect(res.status).toBe(400);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockGetOrCreateCustomer).not.toHaveBeenCalled();
  });

  it("an existing LITE subscriber may still move UP to PRO in place", async () => {
    subscriber("LITE", "price_lite_month");
    mockSubscriptionUpdate.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ id: "si_1", price: { id: "price_pro_month" } }] },
    });

    const res = await POST(req({ tier: "PRO", interval: "monthly" }));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: expect.objectContaining({ plan: "PRO", stripePriceId: "price_pro_month" }),
    });
  });
});

describe("applyLivePlanChange never moves anyone to LITE, whichever route asks", () => {
  it("refuses a LITE target with a 400 before reading the subscription", async () => {
    const { applyLivePlanChange } = await import("@/lib/stripe/live-plan-change");
    subscriber("MAX", "price_max_month");

    const res = await applyLivePlanChange({
      user: {
        id: "u1",
        stripeSubscriptionId: "sub_1",
        migratedFromV1At: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        v2LoyaltyClaimedAt: null,
      },
      priceId: "price_lite_month",
      interval: "monthly",
      fallbackTier: "LITE",
      successUrl: "http://localhost:3000/dashboard",
      logLabel: "test",
    });

    expect(res?.status).toBe(400);
    expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
  });
});
