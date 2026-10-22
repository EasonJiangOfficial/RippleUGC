/**
 * The P6 price restore (lib/stripe/subscription-price-restore.ts) swaps a live
 * subscription's item from a retired V2 price to the restored one, and Stripe
 * answers with `customer.subscription.updated`. That event must be a no-op for
 * the PLAN: PRO stays PRO, MAX stays MAX, and the at-activation credit grant
 * is called the one time it always is (the grant itself collapses a same-cycle
 * repeat — see lib/stripe/__tests__/price-restore-no-second-grant.test.ts).
 *
 * `planForPriceId` is the REAL one, reading the restored ids from env, so this
 * also proves the restored $69 / $948 ids map to their tiers.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_69";
  process.env.STRIPE_PRICE_YEARLY = "price_pro_588";
  process.env.STRIPE_PRICE_MAX_MONTHLY = "price_max_99";
  process.env.STRIPE_PRICE_MAX_YEARLY = "price_max_948";
  process.env.STRIPE_PRICE_LEGACY_PRO = "price_v2_pro_149";
  process.env.STRIPE_PRICE_LEGACY_MAX = "price_v2_max_3108";
});

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stripe")>()),
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => mockConstructEvent(...a) },
    subscriptions: { retrieve: (...a: unknown[]) => mockSubRetrieve(...a) },
  },
}));

const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: (...a: unknown[]) => mockUserFindMany(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));

const mockGrant = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: (...a: unknown[]) => mockGrant(...a),
}));
const mockPersistLite = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: (...a: unknown[]) => mockPersistLite(...a) }));
vi.mock("@/lib/campaign-archive", () => ({ restoreCampaignsOnUpgrade: vi.fn() }));
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn(), markPortfolioPaidFree: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

import { POST } from "../route";

function makeReq(): NextRequest {
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers: new Headers({ "stripe-signature": "sig" }),
    body: "{}",
  });
}

function swapped(priceId: string, unitAmount: number, interval: "month" | "year") {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    created: 1_700_000_000,
    cancel_at: null,
    metadata: { userId: "user_1", ripple_price_restore: priceId },
    items: {
      data: [{ id: "si_1", price: { id: priceId, unit_amount: unitAmount, recurring: { interval } } }],
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockUserUpdate.mockResolvedValue({});
});

describe("customer.subscription.updated after the price restore swap", () => {
  it.each([
    ["PRO", "price_pro_69", 6900, "month"],
    ["MAX", "price_max_948", 94800, "year"],
  ] as const)("a %s subscriber stays %s on the restored price", async (tier, priceId, amount, interval) => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: tier, v2LoyaltyClaimedAt: null }]);
    const sub = swapped(priceId, amount, interval);
    mockSubRetrieve.mockResolvedValue(sub);
    mockConstructEvent.mockReturnValue({
      id: `evt_restore_${tier}`,
      type: "customer.subscription.updated",
      data: { object: sub },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "user_1", plan: { not: "ADMIN" } },
      data: expect.objectContaining({
        plan: tier,
        stripePriceId: priceId,
        stripePriceAmountCents: amount,
        stripePriceInterval: interval,
      }),
    });
    // Never the LITE persistence path, and the grant is the usual single call.
    expect(mockPersistLite).not.toHaveBeenCalled();
    expect(mockGrant).toHaveBeenCalledTimes(1);
    expect(mockGrant).toHaveBeenCalledWith("user_1");
  });

  it("a not-yet-swapped subscriber on the retired V2 price still resolves to PRO (legacy mapping)", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "PRO", v2LoyaltyClaimedAt: null }]);
    const sub = swapped("price_v2_pro_149", 14900, "month");
    mockSubRetrieve.mockResolvedValue(sub);
    mockConstructEvent.mockReturnValue({
      id: "evt_legacy",
      type: "customer.subscription.updated",
      data: { object: sub },
    });

    await POST(makeReq());

    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "user_1", plan: { not: "ADMIN" } },
      data: expect.objectContaining({ plan: "PRO", stripePriceId: "price_v2_pro_149" }),
    });
  });
});
