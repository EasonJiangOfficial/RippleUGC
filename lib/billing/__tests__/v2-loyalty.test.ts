/**
 * The pre-V2 loyalty discount's predicate and its two Stripe shapes.
 *
 * Owner, 2026-09-01: *"give them discount on the plans like 30% off ... for the
 * first month since they were with us before v2"*.
 *
 * ⛔ NO REAL STRIPE CALL IS MADE ANYWHERE IN THIS FILE. Every assertion is on
 * the PARAMS this module produces; the coupon itself is a fixture string.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import {
  V2_LOYALTY_METADATA_KEY,
  V2_LOYALTY_PERCENT_OFF,
  applyV2LoyaltyDiscountToCheckoutSessionParams,
  isPreV2User,
  subscriptionCarriedV2Loyalty,
  v2LoyaltyCouponId,
  v2LoyaltyOffer,
  v2LoyaltySubscriptionDiscounts,
} from "../v2-loyalty";

const COUPON = "coupon_v2_loyalty_test";

/** A pre-V2 account: carries the cohort marker the migration script stamps. */
const preV2 = {
  creatorMemberships: [{ brandId: "cmq2rfc8i0002la04nfghbk8v" }],
  migratedFromV1At: new Date("2026-08-20T00:00:00.000Z"),
  createdAt: new Date("2025-01-01T00:00:00.000Z"),
  v2LoyaltyClaimedAt: null,
};

/** A native V2 signup: no marker, and V2_MERGE_AT is unset in this build. */
const nativeV2 = {
  migratedFromV1At: null,
  createdAt: new Date("2026-09-10T00:00:00.000Z"),
  v2LoyaltyClaimedAt: null,
};

const originalCoupon = process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;

beforeEach(() => {
  process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = COUPON;
});
afterEach(() => {
  if (originalCoupon === undefined)
    delete process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
  else process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = originalCoupon;
});

describe("isPreV2User", () => {
  it("counts the migration cohort marker as pre-V2", () => {
    expect(isPreV2User(preV2)).toBe(true);
  });

  it("does not count a native V2 signup", () => {
    expect(isPreV2User(nativeV2)).toBe(false);
  });

  /**
   * The marker script only ever selected `plan IN ('PRO','MAX')`, so a partial
   * row (or one it never touched) must fall through to the date test rather
   * than qualify by accident. Fail closed.
   */
  it("does not qualify a row whose marker column was not selected", () => {
    expect(
      isPreV2User({
        migratedFromV1At: undefined as unknown as Date | null,
        createdAt: new Date("2020-01-01"),
        v2LoyaltyClaimedAt: null,
      }),
    ).toBe(false);
  });
});

describe("v2LoyaltyOffer", () => {
  it("offers 10% off to an eligible Catalyst user on monthly billing", () => {
    expect(v2LoyaltyOffer(preV2, "monthly")).toEqual({
      couponId: COUPON,
      percentOff: V2_LOYALTY_PERCENT_OFF,
    });
    expect(V2_LOYALTY_PERCENT_OFF).toBe(10);
  });

  it("offers nothing to an ineligible user", () => {
    expect(v2LoyaltyOffer(nativeV2, "monthly")).toBeNull();
  });

  /**
   * ⚠️ THE MONEY GUARD. `duration: "once"` is one INVOICE, and a yearly
   * subscription's first invoice is twelve months — 30% off a year, not a
   * month. On MAX that is ~$1250 instead of ~$105.
   */
  it("never attaches to yearly billing, however eligible the user is", () => {
    expect(v2LoyaltyOffer(preV2, "yearly")).toBeNull();
  });

  /** ONCE, PER PERSON. */
  it("refuses a user who has already claimed it", () => {
    expect(
      v2LoyaltyOffer(
        { ...preV2, v2LoyaltyClaimedAt: new Date("2026-09-02") },
        "monthly",
      ),
    ).toBeNull();
  });

  /**
   * UNSET ENV VAR = THE OFFER IS OFF, EVERYWHERE. No crash, and no half state:
   * display and purchase both read this function, so the decide screen cannot
   * advertise a discount checkout would not apply.
   */
  it("offers nothing, and does not throw, when the coupon id is unset", () => {
    delete process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
    expect(v2LoyaltyCouponId()).toBeNull();
    expect(v2LoyaltyOffer(preV2, "monthly")).toBeNull();
  });

  it("treats a blank coupon id the same as unset", () => {
    process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID = "   ";
    expect(v2LoyaltyOffer(preV2, "monthly")).toBeNull();
  });
});

describe("PATH 1 — Stripe Checkout Session params", () => {
  const base = {
    customer: "cus_1",
    mode: "subscription" as const,
    allow_promotion_codes: true,
    line_items: [{ price: "price_lite_month", quantity: 1 }],
    subscription_data: { metadata: { userId: "u1" } },
  };

  it("attaches the coupon and marks the subscription for the webhook", () => {
    const out = applyV2LoyaltyDiscountToCheckoutSessionParams(
      preV2,
      "monthly",
      { ...base },
    );
    expect(out.discounts).toEqual([{ coupon: COUPON }]);
    // Stripe rejects discounts + allow_promotion_codes together.
    expect(out.allow_promotion_codes).toBeUndefined();
    expect(out.subscription_data?.metadata).toEqual({
      userId: "u1",
      [V2_LOYALTY_METADATA_KEY]: "1",
    });
  });

  it("leaves an ineligible user's params untouched — no empty discount", () => {
    const out = applyV2LoyaltyDiscountToCheckoutSessionParams(
      nativeV2,
      "monthly",
      { ...base },
    );
    expect(out.discounts).toBeUndefined();
    expect(out.allow_promotion_codes).toBe(true);
    expect(out.subscription_data?.metadata).toEqual({ userId: "u1" });
  });

  /** Stripe takes at most ONE session discount; the referrer's promise wins. */
  it("does not overwrite a referral discount already on the params", () => {
    const withReferral = {
      ...base,
      discounts: [{ promotion_code: "promo_referral" }],
    };
    const out = applyV2LoyaltyDiscountToCheckoutSessionParams(
      preV2,
      "monthly",
      withReferral,
    );
    expect(out.discounts).toEqual([{ promotion_code: "promo_referral" }]);
    // ...and the loyalty marker is NOT set, so the claim is never stamped and
    // the discount stays available for their next purchase.
    expect(out.subscription_data?.metadata).toEqual({ userId: "u1" });
  });
});

describe("PATH 2 — in-place subscription update params", () => {
  it("returns the coupon for an eligible monthly change", () => {
    expect(v2LoyaltySubscriptionDiscounts(preV2, "monthly")).toEqual([
      { coupon: COUPON },
    ]);
  });

  /**
   * ⛔ `undefined`, NEVER `[]`. Stripe reads an empty array as "clear every
   * discount on this subscription", which would strip a discount granted
   * elsewhere from a user who simply is not in this cohort.
   */
  it("returns undefined — not an empty array — for an ineligible user", () => {
    expect(v2LoyaltySubscriptionDiscounts(nativeV2, "monthly")).toBeUndefined();
    expect(v2LoyaltySubscriptionDiscounts(preV2, "yearly")).toBeUndefined();
  });
});

describe("subscriptionCarriedV2Loyalty", () => {
  it("recognises only our own marker", () => {
    expect(subscriptionCarriedV2Loyalty({ userId: "u1", v2Loyalty: "1" })).toBe(
      true,
    );
    expect(subscriptionCarriedV2Loyalty({ userId: "u1" })).toBe(false);
    expect(subscriptionCarriedV2Loyalty(null)).toBe(false);
    expect(subscriptionCarriedV2Loyalty(undefined)).toBe(false);
  });
});

describe("Catalyst scope and rollout checkout choice", () => {
  it("does not discount an old user merely because the migration marker is set", () => {
    expect(v2LoyaltyOffer({ ...preV2, creatorMemberships: [] }, "monthly")).toBeNull();
    expect(v2LoyaltyOffer({ ...preV2, creatorMemberships: undefined }, "monthly")).toBeNull();
    expect(v2LoyaltyOffer({ ...preV2, creatorMemberships: [{ brandId: "other-org" }] }, "monthly")).toBeNull();
  });
  it("qualifies a Catalyst member without an old migration marker", () => {
    expect(v2LoyaltyOffer({ ...preV2, migratedFromV1At: null }, "monthly")?.percentOff).toBe(10);
  });
  it("never reuses the old 30% environment coupon", () => {
    const old = process.env.STRIPE_V2_LOYALTY_COUPON_ID;
    try {
      delete process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID;
      process.env.STRIPE_V2_LOYALTY_COUPON_ID = "old_thirty_percent";
      expect(v2LoyaltyOffer(preV2, "monthly")).toBeNull();
    } finally {
      if (old === undefined) delete process.env.STRIPE_V2_LOYALTY_COUPON_ID;
      else process.env.STRIPE_V2_LOYALTY_COUPON_ID = old;
    }
  });
  it("marks an offered creator's plan choice even without a discount, but not before rollout", () => {
    const base = { mode: "subscription" as const, subscription_data: { metadata: { userId: "creator" } } };
    const offered = applyV2LoyaltyDiscountToCheckoutSessionParams(
      { ...nativeV2, creatorTrialOfferAt: new Date("2020-01-01Z") }, "monthly", base,
    );
    expect(offered.subscription_data?.metadata?.creatorTrialChoice).toBe("1");
    expect(offered.discounts).toBeUndefined();
    const future = applyV2LoyaltyDiscountToCheckoutSessionParams(
      { ...nativeV2, creatorTrialOfferAt: new Date("2100-01-01Z") }, "monthly", base,
    );
    expect(future.subscription_data?.metadata?.creatorTrialChoice).toBeUndefined();
  });
});
