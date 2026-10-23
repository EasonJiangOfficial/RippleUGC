/**
 * ADMIN is operator-granted. A billing event never demotes it: production has
 * an ADMIN paying the old $228/yr Pro price, which maps to PRO, so a renewal's
 * `customer.subscription.updated` used to write plan PRO. The subscription
 * fields still update; only `plan` stays ADMIN.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_69";
  process.env.STRIPE_PRICE_YEARLY = "price_pro_228";
  process.env.STRIPE_LITE_PRICE_MONTHLY = "price_lite_49";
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
const mockUserUpdateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: (...a: unknown[]) => mockUserFindMany(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
      updateMany: (...a: unknown[]) => mockUserUpdateMany(...a),
    },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));

// A spy: no activation grants since 2026-10-23 ("Don't offer any credits").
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
const mockNotifyHeld = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/stripe/held-credits-notify", () => ({
  notifyHeldCreditsOnUnmeteredPlan: (...a: unknown[]) => mockNotifyHeld(...a),
}));

import { POST } from "../route";

function makeReq(): NextRequest {
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers: new Headers({ "stripe-signature": "sig" }),
    body: "{}",
  });
}

const CANCEL_AT = 1_800_000_000;
const renewal = {
  id: "sub_admin",
  customer: "cus_1",
  status: "active",
  created: 1_700_000_000,
  cancel_at: CANCEL_AT,
  metadata: {},
  items: {
    data: [{ id: "si_1", price: { id: "price_pro_228", unit_amount: 22800, recurring: { interval: "year" } } }],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockUserUpdate.mockResolvedValue({});
  mockSubRetrieve.mockResolvedValue(renewal);
  mockConstructEvent.mockReturnValue({
    id: "evt_renewal",
    type: "customer.subscription.updated",
    data: { object: renewal },
  });
});

describe("activatePro on a mapped Pro price", () => {
  it("keeps an ADMIN on ADMIN and still updates the subscription fields", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "ADMIN", v2LoyaltyClaimedAt: null }]);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "user_1", plan: "ADMIN" },
      data: expect.objectContaining({
        plan: "ADMIN",
        stripeSubscriptionId: "sub_admin",
        stripePriceId: "price_pro_228",
        stripePriceAmountCents: 22800,
        stripePriceInterval: "year",
        planExpiresAt: new Date(CANCEL_AT * 1000),
        trialDecisionMade: true,
      }),
    });
    expect(mockNotifyHeld).not.toHaveBeenCalled();
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it("keeps an ADMIN on ADMIN when the subscription moves onto the Lite price (Lite is sold again)", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "ADMIN", v2LoyaltyClaimedAt: null }]);
    const lite = {
      ...renewal,
      items: { data: [{ id: "si_1", price: { id: "price_lite_49", unit_amount: 4900, recurring: { interval: "month" } } }] },
    };
    mockSubRetrieve.mockResolvedValue(lite);
    mockConstructEvent.mockReturnValue({ id: "evt_admin_lite", type: "customer.subscription.updated", data: { object: lite } });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // ADMIN never takes the Lite credit-reset path; the pinned plain write keeps it ADMIN.
    expect(mockPersistLite).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "user_1", plan: "ADMIN" },
      data: expect.objectContaining({ plan: "ADMIN", stripePriceId: "price_lite_49" }),
    });
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it("moves a non-admin onto the mapped plan, as before", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "LITE", v2LoyaltyClaimedAt: null }]);

    await POST(makeReq());

    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "user_1", plan: { not: "ADMIN" } },
      data: expect.objectContaining({ plan: "PRO", stripePriceId: "price_pro_228" }),
    });
  });

  it("asks Stripe to redeliver when ADMIN was granted between the read and the write", async () => {
    // Read as LITE; an operator grants ADMIN mid-flight, so the pinned write
    // misses (Prisma P2025). It must not land PRO over the fresh ADMIN.
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "LITE", v2LoyaltyClaimedAt: null }]);
    mockUserUpdate.mockRejectedValue(
      Object.assign(new Error("No record was found for an update."), { code: "P2025" }),
    );

    const res = await POST(makeReq());

    expect(res.status).toBe(500);
  });
});

describe("deactivatePro on an ADMIN", () => {
  const deleted = { ...renewal, status: "canceled" };
  beforeEach(() => {
    mockConstructEvent.mockReturnValue({
      id: "evt_deleted",
      type: "customer.subscription.deleted",
      data: { object: deleted },
    });
    mockSubRetrieve.mockResolvedValue(deleted);
  });

  it("keeps plan ADMIN: the only write is the sold-tier downgrade, which skips ADMIN", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", plan: "ADMIN" }]);
    mockUserUpdateMany.mockResolvedValueOnce({ count: 0 }); // plan IN (LITE, PRO, MAX) misses ADMIN

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const [arg] = mockUserUpdateMany.mock.calls[0] as [{ where: { plan?: { in: string[] } } }];
    expect(arg.where.plan?.in).not.toContain("ADMIN");
    expect(mockNotifyHeld).not.toHaveBeenCalled();
  });
});
