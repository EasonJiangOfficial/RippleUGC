/**
 * THE OLD LITE LIMITS GO WITH THE OLD LITE PRICE (owner, 2026-10-23, asked about
 * the existing Lite subscribers: "1. A", keep their price and old limits).
 *
 * `User.liteLegacyLimits` gives 3 UGC deals and 40 posts a day on LITE. It was
 * never cleared, so a flagged subscriber who moved onto the NEW $29 / $288 Lite
 * price (yearly switch, Lite to Pro to Lite, cancel then a new checkout) kept
 * 3 / 40 at the new price. The webhook now writes the flag from the price.
 *
 * Also pins the fail-safe when an old Lite id is NOT listed in any legacy var:
 * the webhook alerts and writes nothing, so nobody is demoted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_69";
  process.env.STRIPE_PRICE_MAX_MONTHLY = "price_max_99";
  process.env.STRIPE_LITE_PRICE_MONTHLY = "price_lite_29";
  process.env.STRIPE_LITE_PRICE_YEARLY = "price_lite_288";
  process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY = "price_lite_49";
  process.env.STRIPE_PRICE_LEGACY_LITE_YEARLY = "price_lite_528";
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
const mockUserUpdate = vi.fn(async (..._a: unknown[]) => ({}));
const mockUserUpdateMany = vi.fn(async (..._a: unknown[]) => ({ count: 1 }));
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
vi.mock("@/lib/credits/activation", () => ({ grantCreditsOnPlanActivation: vi.fn(async () => ({})) }));
const mockPersistLite = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: (...a: unknown[]) => mockPersistLite(...a) }));
vi.mock("@/lib/campaign-archive", () => ({ restoreCampaignsOnUpgrade: vi.fn(), archiveCampaignsOnDowngrade: vi.fn() }));
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn(), markPortfolioPaidFree: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => mockAlert(...a) }));

import { POST } from "../route";
import { liteLegacyLimitsWrite } from "@/lib/stripe/lite-legacy";

const req = () =>
  new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers: new Headers({ "stripe-signature": "sig" }),
    body: "{}",
  });

let seq = 0;
function deliver(user: Record<string, unknown>, priceId: string, unitAmount: number, interval: "month" | "year") {
  mockUserFindMany.mockResolvedValue([{ id: "user_1", v2LoyaltyClaimedAt: null, ...user }]);
  const sub = {
    id: "sub_1", customer: "cus_1", status: "active", created: 1_700_000_000, cancel_at: null,
    metadata: { userId: "user_1" },
    items: { data: [{ id: "si_1", price: { id: priceId, unit_amount: unitAmount, recurring: { interval } } }] },
  };
  mockSubRetrieve.mockResolvedValue(sub);
  mockConstructEvent.mockReturnValue({ id: `evt_${++seq}`, type: "customer.subscription.updated", data: { object: sub } });
  return POST(req());
}

/** The `data` the webhook persisted, whichever write path it took. */
function written(): Record<string, unknown> {
  const call = mockPersistLite.mock.calls[0] ?? mockUserUpdate.mock.calls[0];
  expect(call, "a plan write").toBeDefined();
  const arg = mockPersistLite.mock.calls[0] ? call[1] : (call[0] as { data: unknown }).data;
  return arg as Record<string, unknown>;
}

const LEGACY = { plan: "LITE", liteLegacyLimits: true, stripeSubscriptionId: "sub_1" };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
});

describe("the legacy flag follows the old Lite price", () => {
  it("a legacy subscriber renewing on the old $49 price keeps it", async () => {
    expect((await deliver({ ...LEGACY, stripePriceId: "price_lite_49" }, "price_lite_49", 4900, "month")).status).toBe(200);
    expect(written()).toMatchObject({ plan: "LITE", stripePriceId: "price_lite_49", liteLegacyLimits: true });
  });

  it("a legacy subscriber moved onto the NEW $288 yearly Lite loses it (no 3 / 40 at the new price)", async () => {
    await deliver({ ...LEGACY, stripePriceId: "price_lite_49" }, "price_lite_288", 28800, "year");
    expect(written()).toMatchObject({ plan: "LITE", stripePriceId: "price_lite_288", liteLegacyLimits: false });
  });

  it("a legacy subscriber moved to Pro loses it, so a later move back to the new Lite is 1 / 5", async () => {
    await deliver({ ...LEGACY, stripePriceId: "price_lite_49" }, "price_pro_69", 6900, "month");
    expect(written()).toMatchObject({ plan: "PRO", liteLegacyLimits: false });
  });

  it("a renewal on an unchanged price never touches the flag", async () => {
    await deliver({ ...LEGACY, stripePriceId: "price_lite_29" }, "price_lite_29", 2900, "month");
    expect(written()).not.toHaveProperty("liteLegacyLimits");
  });

  it("a new Lite subscriber on the $29 price is never flagged", async () => {
    await deliver({ plan: "FREE", stripePriceId: null, liteLegacyLimits: false }, "price_lite_29", 2900, "month");
    expect(written()).toMatchObject({ liteLegacyLimits: false });
  });

  // billing-F1: an admin Set FREE (or a row from before the price column) leaves
  // the flag with stripePriceId = null. Buying the new $29 Lite must clear it.
  it("a flagged user with no stored price who buys the new $29 Lite loses it", async () => {
    await deliver({ ...LEGACY, plan: "FREE", stripePriceId: null }, "price_lite_29", 2900, "month");
    expect(written()).toMatchObject({ plan: "LITE", stripePriceId: "price_lite_29", liteLegacyLimits: false });
  });

  it("a cancellation (subscription deleted) clears it", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "user_1", ...LEGACY, stripePriceId: "price_lite_49" }]);
    mockConstructEvent.mockReturnValue({
      id: `evt_${++seq}`,
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled", metadata: {}, items: { data: [] } } },
    });
    expect((await POST(req())).status).toBe(200);
    const data = (mockUserUpdateMany.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ plan: "FREE", liteLegacyLimits: false });
  });
});

describe("an old Lite id listed in NO legacy var (the fail-safe)", () => {
  it("alerts STRIPE_UNMAPPED_PRICE_ID and writes nothing: plan, flag and expiry all stay", async () => {
    const res = await deliver({ ...LEGACY, stripePriceId: "price_lite_49_unlisted" }, "price_lite_49_unlisted", 4900, "month");
    expect(res.status).toBe(200);
    expect(mockPersistLite).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockAlert).toHaveBeenCalledWith(expect.objectContaining({ code: "STRIPE_UNMAPPED_PRICE_ID" }));
  });
});

describe("liteLegacyLimitsWrite", () => {
  it.each([
    ["old monthly id, LITE", "price_lite_49", "price_lite_49", "LITE", { liteLegacyLimits: true }],
    ["old yearly id, previous unknown", null, "price_lite_528", "LITE", { liteLegacyLimits: true }],
    ["old to new Lite", "price_lite_49", "price_lite_29", "LITE", { liteLegacyLimits: false }],
    ["old to Max", "price_lite_528", "price_max_99", "MAX", { liteLegacyLimits: false }],
    ["same new price", "price_lite_29", "price_lite_29", "LITE", {}],
    ["previous unknown, new price", undefined, "price_lite_29", "LITE", { liteLegacyLimits: false }],
    ["previous null, new price", null, "price_lite_29", "LITE", { liteLegacyLimits: false }],
    ["previous null, Pro", null, "price_pro_69", "PRO", { liteLegacyLimits: false }],
    ["an old id that resolved to another tier is not Lite", "price_x", "price_lite_49", "PRO", { liteLegacyLimits: false }],
  ])("%s", (_name, prev, next, plan, expected) => {
    expect(liteLegacyLimitsWrite(prev, next, plan)).toEqual(expected);
  });
});

describe("liteLegacyLimitsWrite with NO legacy ids configured", () => {
  it("an unknown previous price leaves the flag alone (an old id cannot be told from a new one)", () => {
    const saved = [process.env.STRIPE_PRICE_LEGACY_LITE, process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY, process.env.STRIPE_PRICE_LEGACY_LITE_YEARLY];
    delete process.env.STRIPE_PRICE_LEGACY_LITE;
    delete process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY;
    delete process.env.STRIPE_PRICE_LEGACY_LITE_YEARLY;
    try {
      expect(liteLegacyLimitsWrite(null, "price_lite_29", "LITE")).toEqual({});
    } finally {
      const keys = ["STRIPE_PRICE_LEGACY_LITE", "STRIPE_PRICE_LEGACY_LITE_MONTHLY", "STRIPE_PRICE_LEGACY_LITE_YEARLY"] as const;
      keys.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k];
        else process.env[k] = saved[i];
      });
    }
  });
});
