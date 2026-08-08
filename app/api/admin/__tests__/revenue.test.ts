import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Price IDs come from env (no hardcoded IDs). Stub the env to the real
 * Stripe price IDs + re-import so PLANS resolves, then assert MRR. Pro is
 * $69/mo or $49/mo billed yearly; Max is $99/mo or $79/mo yearly.
 */
describe("admin revenue MRR calculation", () => {
  let monthlyRevenueForSubscription: (u: {
    plan: string;
    stripePriceId: string | null;
    stripePriceAmountCents?: number | null;
    stripePriceInterval?: string | null;
  }) => number;
  let monthlyRevenueDetail: (u: {
    plan: string;
    stripePriceId: string | null;
    stripePriceAmountCents?: number | null;
    stripePriceInterval?: string | null;
  }) => { amount: number; basis: string };

  const PRO_M = "price_1TbxdfFDeEerKtlLamF2v0dA";
  const PRO_Y = "price_1TbxdfFDeEerKtlLwFofFweL";
  const MAX_M = "price_1Tbxf1FDeEerKtlLQs4LA7Sg";
  const MAX_Y = "price_1TbxfTFDeEerKtlLef8Em4Lj";

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", PRO_M);
    vi.stubEnv("STRIPE_PRICE_YEARLY", PRO_Y);
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", MAX_M);
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", MAX_Y);
    vi.resetModules();
    ({ monthlyRevenueForSubscription } = await import("../route"));
    ({ monthlyRevenueDetail } = await import("@/lib/pricing-revenue"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // Prices updated 2026-07-31 for the V2 restructure (Pro $129/mo, $107.50/mo
  // billed yearly; Max $349/mo, $290.83/mo yearly). A yearly subscription is
  // normalised to its per-month figure, which is why the yearly price ids map
  // to `yearlyMonthly` and not to the annual total.
  it("uses Stripe price IDs for monthly-equivalent subscription revenue", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_M })).toBe(129);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_Y })).toBe(107.5);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_M })).toBe(349);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_Y })).toBe(290.83);
  });

  // ⚠️ INVERTED, NOT DELETED (admin cost/revenue defect, 2026-08).
  // This case used to assert ONLY the numbers below, which made the list-price
  // fallback look like a verified answer. It is the branch every grandfathered
  // subscriber lands in — spec P4 keeps them renewing on RETIRED price ids that
  // the switch above cannot match — so `MAX -> 349` was reported for creators
  // actually paying the early-bird $49/mo. The AMOUNTS still hold (there is
  // nothing better to show), so they stay asserted; what is NEW is that the
  // figure must now come back LABELLED an estimate.
  it("falls back to the tier list price when a row lacks a price ID — but MARKS IT AN ESTIMATE", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: null })).toBe(129);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: null })).toBe(349);
    expect(monthlyRevenueForSubscription({ plan: "LITE", stripePriceId: null })).toBe(49);
    // FREE is an internal no-subscription state — it can never book revenue.
    expect(monthlyRevenueForSubscription({ plan: "FREE", stripePriceId: null })).toBe(0);

    // THE INVERSION: the same inputs must self-identify as guesses.
    expect(monthlyRevenueDetail({ plan: "MAX", stripePriceId: null }).basis).toBe(
      "list-price-estimate",
    );
    expect(monthlyRevenueDetail({ plan: "PRO", stripePriceId: null }).basis).toBe(
      "list-price-estimate",
    );
    // A RETIRED price id is the real grandfathered shape — it is non-null and
    // simply does not match any current id. It must be an estimate too, not be
    // mistaken for a current-list-price match.
    expect(
      monthlyRevenueDetail({ plan: "MAX", stripePriceId: "price_retired_earlybird_max" }).basis,
    ).toBe("list-price-estimate");
    // FREE books nothing, so there is no estimate to qualify.
    expect(monthlyRevenueDetail({ plan: "FREE", stripePriceId: null }).basis).toBe("none");
  });

  it("a CURRENT price id is exact, never an estimate", () => {
    expect(monthlyRevenueDetail({ plan: "MAX", stripePriceId: MAX_M }).basis).toBe("list-price");
    expect(monthlyRevenueDetail({ plan: "PRO", stripePriceId: PRO_Y }).basis).toBe("list-price");
  });

  // The whole point of the fix: once the amount Stripe ACTUALLY bills is
  // recorded, a grandfathered subscriber prices at what they pay, not at their
  // tier's current list price. This is the case from the owner's screenshot —
  // plan MAX, retired price, really paying $49/mo.
  it("prices a grandfathered subscriber at the RECORDED billed amount, not the tier list price", () => {
    const legacyMax = monthlyRevenueDetail({
      plan: "MAX",
      stripePriceId: "price_retired_earlybird_max",
      stripePriceAmountCents: 4900,
      stripePriceInterval: "month",
    });
    expect(legacyMax.amount).toBe(49);
    expect(legacyMax.basis).toBe("recorded-amount");
    // Regression pin: the old code returned the MAX list price here.
    expect(legacyMax.amount).not.toBe(349);
  });

  it("normalises a recorded YEARLY amount to its per-month figure", () => {
    // $3,490/yr is MAX's annual total; it must report the same $290.83/mo the
    // yearly list price does, not $3,490.
    expect(
      monthlyRevenueDetail({
        plan: "MAX",
        stripePriceId: null,
        stripePriceAmountCents: 349000,
        stripePriceInterval: "year",
      }),
    ).toEqual({ amount: 290.83, basis: "recorded-amount" });
  });

  it("a recorded amount beats even a CURRENT price id (coupon / negotiated rate)", () => {
    expect(
      monthlyRevenueDetail({
        plan: "MAX",
        stripePriceId: MAX_M,
        stripePriceAmountCents: 9900,
        stripePriceInterval: "month",
      }),
    ).toEqual({ amount: 99, basis: "recorded-amount" });
  });

  it("a recorded $0 is real information and is NOT treated as missing", () => {
    // A 100%-off comp genuinely bills nothing. `cents == null` must not be
    // written as `!cents`, or this silently falls through to the list price.
    expect(
      monthlyRevenueDetail({
        plan: "MAX",
        stripePriceId: null,
        stripePriceAmountCents: 0,
        stripePriceInterval: "month",
      }),
    ).toEqual({ amount: 0, basis: "recorded-amount" });
  });

  it("refuses to guess on an interval it does not model — falls back to a LABELLED estimate", () => {
    const weekly = monthlyRevenueDetail({
      plan: "MAX",
      stripePriceId: null,
      stripePriceAmountCents: 1000,
      stripePriceInterval: "week",
    });
    expect(weekly.basis).toBe("list-price-estimate");
    expect(weekly.amount).toBe(349);
  });
});
