/**
 * ═══ "COULD NOT CHANGE YOUR PLAN. PLEASE TRY AGAIN." ══════════════════════
 *
 * A real user could not step down from Max. That string lives in exactly three
 * places — the catch blocks of app/api/pricing/decision/{lite,pro,max}/route.ts
 * — so `applyLivePlanChange` THREW. It has exactly three throw sites, and this
 * file pins the ruling that they are NOT the same event:
 *
 *   retrieve → nothing happened. 502 + "try again" is true.
 *   update   → Stripe refused. 502 + "try again" is true.
 *   persist  → ⚠️ Stripe ALREADY swapped the item. Saying the change failed
 *              contradicts the buyer's own subscription, and "try again"
 *              re-prorated it, because the no-op short-circuit is disabled for
 *              the trial cohort while `creatorTrialCompletedAt` is null.
 *
 * Plus the two money invariants on the same call: the `discounts` key REPLACES
 * the Creator Catalyst comp coupon rather than merging with it, and the
 * idempotency key must be a function of the params it actually sends.
 *
 * ⛔ NO REAL STRIPE CALL AND NO REAL DB. Everything at the boundary is a vi.fn.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const mockPersistTrialChoice = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/billing/creator-trial-plan-choice", () => ({
  persistCreatorTrialPlanChoice: (...a: unknown[]) =>
    mockPersistTrialChoice(...a),
}));

const mockUserUpdate = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { update: (...a: unknown[]) => mockUserUpdate(...a) } },
}));

const mockRecordAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: vi.fn(async () => {}),
}));

vi.mock("@/lib/stripe-billed-amount", () => ({
  subscriptionBilledAmount: () => ({ amountCents: 14900, interval: "month" }),
}));

vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

const mockSubRetrieve = vi.fn();
const mockSubUpdate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    subscriptions: {
      retrieve: (...a: unknown[]) => mockSubRetrieve(...a),
      update: (...a: unknown[]) => mockSubUpdate(...a),
    },
  },
  PLANS: {
    LITE: { monthlyPriceId: "price_lite_month", yearlyPriceId: "price_lite_year" },
    PRO: { monthlyPriceId: "price_pro_month", yearlyPriceId: "price_pro_year" },
    MAX: { monthlyPriceId: "price_max_month", yearlyPriceId: "price_max_year" },
  },
  planForPriceId: (id: string) =>
    id === "price_pro_month" ? "PRO" : id === "price_max_month" ? "MAX" : null,
}));

import {
  applyLivePlanChange,
  LivePlanChangeError,
  LIVE_PLAN_CHANGE_PENDING_MESSAGE,
  livePlanChangeAlreadyLanded,
  livePlanChangeIdempotencyKey,
  existingSubscriptionDiscountIds,
} from "../live-plan-change";
import { CATALYST_LOYALTY_BRAND_ID } from "@/lib/billing/v2-loyalty";

const COUPON = "coupon_catalyst_loyalty_test";
const originalCoupon = process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
afterAll(() => {
  if (originalCoupon === undefined)
    delete process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
  else process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = originalCoupon;
});

/** The Max-stepping-down shape: a live monthly MAX item, trial cohort. */
const TRIAL_USER = {
  id: "u_trial",
  stripeSubscriptionId: "sub_live_max",
  migratedFromV1At: null,
  createdAt: new Date("2026-08-01T00:00:00Z"),
  v2LoyaltyClaimedAt: null as Date | null,
  creatorMemberships: [] as { brandId: string }[],
  creatorTrialOfferAt: new Date("2026-09-01T00:00:00Z"),
  creatorTrialCompletedAt: null as Date | null,
};

const LIVE_MAX = {
  id: "sub_live_max",
  status: "active",
  items: {
    data: [
      {
        id: "si_max",
        price: { id: "price_max_month", recurring: { interval: "month" } },
      },
    ],
  },
  cancel_at: null,
  cancel_at_period_end: false,
  metadata: {} as Record<string, string>,
};

/** The subscription AFTER Stripe took the swap onto PRO. */
const SWAPPED_TO_PRO = {
  ...LIVE_MAX,
  items: {
    data: [
      {
        id: "si_max",
        price: { id: "price_pro_month", recurring: { interval: "month" } },
      },
    ],
  },
  metadata: { userId: "u_trial", creatorTrialChoice: "1" },
};

function call(user: typeof TRIAL_USER = TRIAL_USER) {
  return applyLivePlanChange({
    user,
    priceId: "price_pro_month",
    interval: "monthly",
    fallbackTier: "PRO",
    successUrl: "https://app.test/dashboard?upgraded=true",
    logLabel: "pricing/decision/pro",
  });
}

function alertsWithCode(code: string) {
  return mockRecordAlert.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((a) => a.code === code);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = COUPON;
  mockSubRetrieve.mockResolvedValue(LIVE_MAX);
  mockSubUpdate.mockResolvedValue(SWAPPED_TO_PRO);
  mockUserUpdate.mockResolvedValue({});
  mockPersistTrialChoice.mockResolvedValue(undefined);
});

describe("the three failure stages are told apart", () => {
  it("stage retrieve — throws (caller keeps its 502) and files an ERROR alert naming the stage", async () => {
    mockSubRetrieve.mockRejectedValueOnce(new Error("stripe 503"));

    await expect(call()).rejects.toBeInstanceOf(LivePlanChangeError);
    expect(mockSubUpdate).not.toHaveBeenCalled();

    const [alert] = alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_FAILED");
    expect(alert).toBeDefined();
    expect(alert.severity).toBe("ERROR");
    expect(alert.entityType).toBe("user");
    expect(alert.entityId).toBe("u_trial");
    expect((alert.context as { stage: string }).stage).toBe("retrieve");
    expect((alert.context as { stripeCommitted: boolean }).stripeCommitted).toBe(false);
  });

  it("stage retrieve — a resource_missing is still a fall-through, not an alert", async () => {
    mockSubRetrieve.mockRejectedValueOnce(
      Object.assign(new Error("No such subscription"), { code: "resource_missing" }),
    );

    await expect(call()).resolves.toBeNull();
    expect(alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_FAILED")).toHaveLength(0);
  });

  it("stage update — throws and files an ERROR alert naming the stage", async () => {
    mockSubUpdate.mockRejectedValueOnce(new Error("idempotency_error"));

    await expect(call()).rejects.toBeInstanceOf(LivePlanChangeError);
    expect(mockPersistTrialChoice).not.toHaveBeenCalled();

    const [alert] = alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_FAILED");
    expect((alert.context as { stage: string }).stage).toBe("update");
    expect(alert.severity).toBe("ERROR");
  });

  it("stage persist — Stripe already committed, so the buyer is NOT told the change failed", async () => {
    mockPersistTrialChoice.mockRejectedValueOnce(new Error("P2028"));

    const res = await call();

    expect(res).not.toBeNull();
    expect(res!.status).toBe(202);
    const body = await res!.json();
    expect(body.error).toBe(LIVE_PLAN_CHANGE_PENDING_MESSAGE);
    expect(body.error).not.toContain("Could not change your plan");
    expect(body.pending).toBe(true);
    expect(body.stage).toBe("persist");
    // The webhook's repair route must still be on the Stripe object.
    expect(mockSubUpdate.mock.calls[0][1].metadata.creatorTrialChoice).toBe("1");
  });

  it("stage persist — files a CRITICAL alert, because money moved and the row disagrees", async () => {
    mockPersistTrialChoice.mockRejectedValueOnce(new Error("P2028"));

    await call();

    const [alert] = alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_FAILED");
    expect(alert.severity).toBe("CRITICAL");
    expect((alert.context as { stage: string }).stage).toBe("persist");
    expect((alert.context as { stripeCommitted: boolean }).stripeCommitted).toBe(true);
    expect(alert.entityId).toBe("u_trial");
  });

  it("a failing alerts table never changes what the caller is told", async () => {
    mockRecordAlert.mockRejectedValue(new Error("alerts table down"));
    mockPersistTrialChoice.mockRejectedValueOnce(new Error("P2028"));

    const res = await call();
    expect(res!.status).toBe(202);
  });
});

describe("the retry is idempotent for the creator-trial cohort", () => {
  it("does not re-issue a Stripe update that already landed — it retries only the local write", async () => {
    // Attempt #1: Stripe takes the swap, the local transaction dies.
    mockPersistTrialChoice.mockRejectedValueOnce(new Error("P2028"));
    expect((await call())!.status).toBe(202);
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);

    // Attempt #2: the user presses the button again. `creatorTrialCompletedAt`
    // is STILL null (the transaction that writes it is the one that failed),
    // so the no-op short-circuit cannot fire — the guard has to come from the
    // live subscription itself.
    mockSubRetrieve.mockResolvedValue(SWAPPED_TO_PRO);
    const res = await call();

    expect(mockSubUpdate).toHaveBeenCalledTimes(1); // NOT 2 — no second proration
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ url: "https://app.test/dashboard?upgraded=true" });
    expect(mockPersistTrialChoice).toHaveBeenCalledTimes(2);
  });

  it("still re-issues the update when the live subscription does NOT yet carry the change", async () => {
    mockSubRetrieve.mockResolvedValue({
      ...SWAPPED_TO_PRO,
      metadata: { userId: "u_trial" }, // recovery marker never landed
    });
    await call();
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
  });

  it("livePlanChangeAlreadyLanded refuses a subscription still scheduled to cancel", () => {
    expect(
      livePlanChangeAlreadyLanded(
        { ...SWAPPED_TO_PRO, cancel_at: 1_757_894_400 },
        { priceId: "price_pro_month", wantsTrialChoiceMetadata: true, wantsLoyaltyMetadata: false },
      ),
    ).toBe(false);
    expect(
      livePlanChangeAlreadyLanded(
        { ...SWAPPED_TO_PRO, cancel_at_period_end: true },
        { priceId: "price_pro_month", wantsTrialChoiceMetadata: true, wantsLoyaltyMetadata: false },
      ),
    ).toBe(false);
    expect(
      livePlanChangeAlreadyLanded(SWAPPED_TO_PRO, {
        priceId: "price_pro_month",
        wantsTrialChoiceMetadata: true,
        wantsLoyaltyMetadata: false,
      }),
    ).toBe(true);
    // A loyalty buy-in is only "landed" once OUR loyalty marker is on it.
    expect(
      livePlanChangeAlreadyLanded(SWAPPED_TO_PRO, {
        priceId: "price_pro_month",
        wantsTrialChoiceMetadata: true,
        wantsLoyaltyMetadata: true,
      }),
    ).toBe(false);
  });
});

describe("the idempotency key is a function of the actual request", () => {
  const base = { items: [{ id: "si_max", price: "price_pro_month" }] } as never;

  it("collapses the identical request inside the same minute", () => {
    const now = 1_757_894_400_000;
    expect(livePlanChangeIdempotencyKey("sub_1", "si_1", "p_1", base, now)).toBe(
      livePlanChangeIdempotencyKey("sub_1", "si_1", "p_1", base, now + 5_000),
    );
  });

  it("changes when `discounts` flips mid-minute — the reused-key idempotency_error", () => {
    const now = 1_757_894_400_000;
    const withDiscount = { ...(base as object), discounts: [{ coupon: COUPON }] } as never;
    expect(
      livePlanChangeIdempotencyKey("sub_1", "si_1", "p_1", withDiscount, now),
    ).not.toBe(livePlanChangeIdempotencyKey("sub_1", "si_1", "p_1", base, now));
  });

  it("changes when `metadata` flips mid-minute", () => {
    const now = 1_757_894_400_000;
    const withMeta = { ...(base as object), metadata: { creatorTrialChoice: "1" } } as never;
    expect(
      livePlanChangeIdempotencyKey("sub_1", "si_1", "p_1", withMeta, now),
    ).not.toBe(livePlanChangeIdempotencyKey("sub_1", "si_1", "p_1", base, now));
  });

  it("the key the real call sends differs once the loyalty discount drops away", async () => {
    const member = {
      ...TRIAL_USER,
      creatorMemberships: [{ brandId: CATALYST_LOYALTY_BRAND_ID }],
    };
    await call(member);
    const withLoyalty = mockSubUpdate.mock.calls[0][2].idempotencyKey;

    // The local write stamps v2LoyaltyClaimedAt, so the very next attempt
    // sends NO discounts and NO v2Loyalty metadata — same minute, same item.
    mockSubRetrieve.mockResolvedValue(LIVE_MAX);
    await call({ ...member, v2LoyaltyClaimedAt: new Date() });
    const withoutLoyalty = mockSubUpdate.mock.calls[1][2].idempotencyKey;

    expect(withLoyalty).not.toBe(withoutLoyalty);
  });
});

describe("MONEY — the Catalyst comp coupon is REPLACED, never silently", () => {
  const memberOnComp = {
    ...TRIAL_USER,
    creatorMemberships: [{ brandId: CATALYST_LOYALTY_BRAND_ID }],
  };
  const COMPED_MAX = {
    ...LIVE_MAX,
    discounts: [{ id: "di_comp", coupon: { id: "coupon_catalyst_100_off" } }],
  };

  it("reads the displaced coupon ids off both Stripe shapes", () => {
    expect(existingSubscriptionDiscountIds(COMPED_MAX)).toEqual([
      "coupon_catalyst_100_off",
    ]);
    expect(
      existingSubscriptionDiscountIds({ discount: { coupon: { id: "coupon_legacy" } } }),
    ).toEqual(["coupon_legacy"]);
    expect(existingSubscriptionDiscountIds({})).toEqual([]);
  });

  it("records STRIPE_LIVE_PLAN_CHANGE_DISCOUNT_REPLACED naming what it removes, BEFORE the update", async () => {
    mockSubRetrieve.mockResolvedValue(COMPED_MAX);

    await call(memberOnComp);

    const [alert] = alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_DISCOUNT_REPLACED");
    expect(alert).toBeDefined();
    expect(alert.severity).toBe("WARN");
    expect(alert.entityId).toBe("u_trial");
    const ctx = alert.context as {
      displacedDiscountIds: string[];
      replacementCouponIds: string[];
    };
    expect(ctx.displacedDiscountIds).toEqual(["coupon_catalyst_100_off"]);
    expect(ctx.replacementCouponIds).toEqual([COUPON]);
    // Evidence first: the artifact must exist even if the update then throws.
    expect(mockRecordAlert.mock.invocationCallOrder[0]).toBeLessThan(
      mockSubUpdate.mock.invocationCallOrder[0],
    );
    // And it really is a replacement — the comp is not merged back in.
    expect(mockSubUpdate.mock.calls[0][1].discounts).toEqual([{ coupon: COUPON }]);
  });

  it("says nothing when there is no discount to displace", async () => {
    await call(memberOnComp);
    expect(alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_DISCOUNT_REPLACED")).toHaveLength(0);
    expect(mockSubUpdate.mock.calls[0][1].discounts).toEqual([{ coupon: COUPON }]);
  });

  it("omits the `discounts` key entirely for a non-member, so nobody else's grant is cleared", async () => {
    mockSubRetrieve.mockResolvedValue(COMPED_MAX);
    await call(TRIAL_USER);
    expect(mockSubUpdate.mock.calls[0][1]).not.toHaveProperty("discounts");
    expect(alertsWithCode("STRIPE_LIVE_PLAN_CHANGE_DISCOUNT_REPLACED")).toHaveLength(0);
  });

  it("CROSS-FILE: the wind-down script still cannot express a discount at all", () => {
    // scripts/creator-catalyst-winddown.mts, verbatim: "A 100% off coupon is
    // the ONLY reason these renewals cost $0.00 … This script never reads,
    // writes, or removes a coupon or a discount." Its hand-written Stripe
    // interface is the enforcement — if `update` ever grows a discount key
    // there, the comp becomes removable from TWO files instead of one, and
    // this side's recorded replacement stops being the whole story.
    const src = readFileSync(
      join(process.cwd(), "scripts/creator-catalyst-winddown.mts"),
      "utf8",
    );
    const updateSig = src.match(/update\(id: string, params: \{[^}]*\}\)/);
    expect(updateSig).not.toBeNull();
    expect(updateSig![0]).toContain("cancel_at");
    expect(updateSig![0]).not.toMatch(/discount|coupon/i);
  });
});
