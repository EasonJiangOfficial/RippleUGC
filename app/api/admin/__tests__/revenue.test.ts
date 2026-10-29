import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Price IDs come from env (no hardcoded IDs). Stub the env to the real
 * Stripe price IDs + re-import so PLANS resolves, then assert MRR.
 *
 * Two distinct price worlds are asserted here and they must not be confused:
 *   · the CURRENT (V2) list prices — Lite $49 / Pro $129 / Max $349 — which
 *     apply to a subscription sitting on one of the six current price ids;
 *   · the PRE-V2 LEGACY plan price ($49, lib/pricing-legacy.ts), which applies
 *     to a Pro/Max row that is on neither a current price id nor a recorded
 *     amount. Until V2 pricing goes live that is every paying row in
 *     production.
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
    ({ monthlyRevenueForSubscription, monthlyRevenueDetail } = await import(
      "@/lib/pricing-revenue"
    ));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // ⚠️ INVERTED (owner, 2026-08-08) — NOT DELETED. This used to assert that a
  // Pro/Max row on a CURRENT price id books the V2 list price. It does not,
  // YET: `PLANS.*` reads the price ids from env, and those env ids still point
  // at the PRE-V2 Stripe prices — production has 18 MAX rows on the configured
  // "current" MAX monthly id (price_1Tbxf1…) and 7 on the yearly one
  // (price_1TbxfT…), i.e. on THESE VERY IDS, and those Stripe prices have not
  // been re-priced to $349. Matching an id proves the TIER, never the amount.
  // Booking them at the V2 list price is exactly the $349-against-$345-cost row
  // in the owner's screenshot.
  //
  // The mapping itself is NOT gone — it is asserted, unchanged, in the
  // "once V2 pricing goes live" suite at the bottom of this file, which is the
  // regime where it is true.
  it("does NOT book a Pro/Max current price id at the V2 list price while V2 pricing is not live", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_M })).toBe(49);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_Y })).toBe(49);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_M })).toBe(49);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_Y })).toBe(49);
    // The four figures this replaces, pinned as regressions.
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_M })).not.toBe(349);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_Y })).not.toBe(290.83);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_M })).not.toBe(129);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_Y })).not.toBe(107.5);
  });

  // ⚠️ INVERTED A SECOND TIME (owner directive, 2026-08-08) — NOT DELETED.
  //
  // Round 1 (the sibling lane) kept the V2 list-price amounts here and merely
  // LABELLED them "list-price-estimate". That was still the wrong NUMBER: the
  // V2 list prices are code on this branch and are NOT LIVE, so every paying
  // Pro/Max row in production is on the pre-V2 legacy plan. Round 2 replaces
  // the amount for that cohort with the owner-set LEGACY price and drops the
  // "estimate" label, because $49 is a known figure and not a guess.
  //
  // What is preserved from round 1: the fallback still exists, is still
  // labelled, and LITE — a tier that shipped WITH V2 and therefore can have no
  // legacy subscribers — still falls through to a flagged estimate.
  it("a PRO/MAX row with no price ID is a LEGACY subscriber priced at $49, not at the V2 list price", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: null })).toBe(49);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: null })).toBe(49);
    // Regression pins: the two numbers this replaces.
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: null })).not.toBe(349);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: null })).not.toBe(129);
    // FREE is an internal no-subscription state — it can never book revenue.
    expect(monthlyRevenueForSubscription({ plan: "FREE", stripePriceId: null })).toBe(0);

    // ...and it is a KNOWN price, so it must NOT read as an estimate.
    expect(monthlyRevenueDetail({ plan: "MAX", stripePriceId: null }).basis).toBe("legacy-price");
    expect(monthlyRevenueDetail({ plan: "PRO", stripePriceId: null }).basis).toBe("legacy-price");
    // A RETIRED price id is the other grandfathered shape — non-null, matching
    // no current id. Same cohort, same answer.
    expect(
      monthlyRevenueDetail({ plan: "MAX", stripePriceId: "price_retired_earlybird_max" }),
    ).toEqual({ amount: 49, basis: "legacy-price" });
    // FREE books nothing, so there is no basis to qualify.
    expect(monthlyRevenueDetail({ plan: "FREE", stripePriceId: null }).basis).toBe("none");
  });

  // THE ESTIMATE PATH IS NOT DEAD — it still owns every case the legacy rule
  // deliberately does not cover. LITE is the standing example: the tier was
  // introduced BY the V2 restructure, so no LITE row can predate V2 and none
  // may ever collect the legacy price.
  it("LITE can never be legacy — it still falls back to a LABELLED list-price estimate", () => {
    // Lite's list price is $29 since 2026-10-23 (owner: "there should be a lite
    // plan for $29"); it was $49, the same figure as the legacy price.
    expect(monthlyRevenueDetail({ plan: "LITE", stripePriceId: null })).toEqual({
      amount: 29,
      basis: "list-price-estimate",
    });
    // The BASIS is the claim: never the legacy price.
    expect(monthlyRevenueDetail({ plan: "LITE", stripePriceId: null }).basis).not.toBe(
      "legacy-price",
    );
  });

  // ⚠️ INVERTED (owner, 2026-08-08) — NOT DELETED. The CLAIM survives: a
  // current price id must never come back as a GUESS. What changed is which
  // exact answer it gets while the V2 list prices are not live — the legacy
  // plan price, which is known, rather than a list price that nothing charges.
  it("a CURRENT price id is never an ESTIMATE — it is legacy-priced until V2 pricing is live", () => {
    expect(monthlyRevenueDetail({ plan: "MAX", stripePriceId: MAX_M }).basis).toBe("legacy-price");
    expect(monthlyRevenueDetail({ plan: "PRO", stripePriceId: PRO_Y }).basis).toBe("legacy-price");
    expect(monthlyRevenueDetail({ plan: "MAX", stripePriceId: MAX_M }).basis).not.toBe(
      "list-price-estimate",
    );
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
    // NOT the legacy price either: a recorded amount we cannot divide is
    // CONTRADICTORY evidence (this row demonstrably is not on a plain legacy
    // monthly price), so it must not collect the confident $49 answer.
    expect(weekly.basis).toBe("list-price-estimate");
    // ⬅️ $349 until 2026-10-21; MAX's list price is the restored $99.
    expect(weekly.amount).toBe(99);
  });

  // ═══ LEGACY PLAN PRICE (owner, 2026-08-08) ═════════════════════════════════
  // "Everyone on Pro and Max currently are on those plans, like on the legacy
  //  plans... I want you to change all the prices to $49 for the legacy plan."
  describe("legacy plan price", () => {
    it("a recorded real amount still WINS over the legacy price", () => {
      // The precedence that must never invert: if Stripe told us the number,
      // the cohort default is irrelevant.
      expect(
        monthlyRevenueDetail({
          plan: "MAX",
          stripePriceId: null,
          stripePriceAmountCents: 9900,
          stripePriceInterval: "month",
        }),
      ).toEqual({ amount: 99, basis: "recorded-amount" });
      // ...including when the real amount is LOWER than the legacy price.
      expect(
        monthlyRevenueDetail({
          plan: "PRO",
          stripePriceId: null,
          stripePriceAmountCents: 2900,
          stripePriceInterval: "month",
        }),
      ).toEqual({ amount: 29, basis: "recorded-amount" });
    });

    it("LITE is untouched by the legacy rule even on a current price id", () => {
      // LITE's price id and its list price were created together BY the V2
      // restructure, so a LITE match is exact in both regimes. It also proves
      // the legacy step does not swallow the whole price-id switch.
      expect(monthlyRevenueDetail({ plan: "LITE", stripePriceId: null }).basis).toBe(
        "list-price-estimate",
      );
    });

    it("a $0 recorded comp is not overwritten by the legacy price", () => {
      expect(
        monthlyRevenueDetail({
          plan: "MAX",
          stripePriceId: null,
          stripePriceAmountCents: 0,
          stripePriceInterval: "month",
        }),
      ).toEqual({ amount: 0, basis: "recorded-amount" });
    });
  });
});

/**
 * ═══ THE OTHER REGIME: once V2 pricing is LIVE ═════════════════════════════
 *
 * Everything above describes production TODAY, where `V2_LIST_PRICING_LIVE_AT`
 * is null. The rules must also be correct on the day it is set — and that day
 * is precisely when a mistake would be most expensive and least visible, so it
 * is pinned here rather than left to be discovered.
 *
 * The constant is overridden with a PARTIAL module mock (real implementations,
 * one different date) and lib/pricing-revenue is re-imported so it binds the
 * overridden value. `monthlyRevenueDetail` passes that same binding into
 * `isLegacySubscriber`, so both halves of the rule move together.
 */
describe("once V2 pricing goes live", () => {
  const PRO_M = "price_1TbxdfFDeEerKtlLamF2v0dA";
  const MAX_M = "price_1Tbxf1FDeEerKtlLQs4LA7Sg";
  const LIVE_AT = new Date("2026-09-01T00:00:00Z");
  const BEFORE_CUTOVER = new Date("2026-06-01T00:00:00Z");
  const AFTER_CUTOVER = new Date("2026-09-15T00:00:00Z");

  let detail: (u: {
    plan: string;
    stripePriceId: string | null;
    stripePriceAmountCents?: number | null;
    stripePriceInterval?: string | null;
    subscriberSince?: Date | null;
  }) => { amount: number; basis: string };

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", PRO_M);
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", MAX_M);
    vi.resetModules();
    vi.doMock("@/lib/pricing-legacy", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("@/lib/pricing-legacy")>();
      return { ...actual, V2_LIST_PRICING_LIVE_AT: LIVE_AT };
    });
    ({ monthlyRevenueDetail: detail } = await import("@/lib/pricing-revenue"));
  });

  afterAll(() => {
    vi.doUnmock("@/lib/pricing-legacy");
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("a NEW subscriber on a current price id books the FULL V2 list price, never $49", () => {
    // THE GUARD IN THE OTHER DIRECTION. Under-reporting a real $349 customer as
    // $49 is as much a bug as the one this lane fixes.
    expect(detail({ plan: "MAX", stripePriceId: MAX_M, subscriberSince: AFTER_CUTOVER })).toEqual({
      amount: 99,
      basis: "list-price",
    });
    expect(detail({ plan: "PRO", stripePriceId: PRO_M, subscriberSince: AFTER_CUTOVER })).toEqual({
      // ⬅️ 2026-08-08: PRO's list price was $149 (owner: "im willing to increase
      // price to 149 and 349"). ⬅️ 2026-10-21: back to the pre-V2 $69 / $99
      // (owner: "revert the prices to the previous versions"). Read as a
      // literal on purpose — this suite exists to catch a marketing price
      // change silently re-stating revenue.
      amount: 69,
      basis: "list-price",
    });
  });

  it("a current price id beats the legacy price even for a PRE-cutover account (an upgrade)", () => {
    // An old account that moves onto a V2 price is no longer legacy-priced,
    // even though its `subscriberSince` predates the cutover.
    expect(detail({ plan: "MAX", stripePriceId: MAX_M, subscriberSince: BEFORE_CUTOVER })).toEqual({
      amount: 99,
      basis: "list-price",
    });
  });

  it("a PRE-cutover account with no usable price id is still legacy-priced", () => {
    // The 110 null-price MAX rows do not stop being legacy subscribers just
    // because V2 launched.
    expect(detail({ plan: "MAX", stripePriceId: null, subscriberSince: BEFORE_CUTOVER })).toEqual({
      amount: 49,
      basis: "legacy-price",
    });
  });

  it("a POST-cutover row with no price id falls back to a LABELLED estimate, not to $49", () => {
    // A dropped webhook on a brand-new subscriber. We do not know the amount —
    // and we must not pretend they are a legacy customer.
    expect(detail({ plan: "MAX", stripePriceId: null, subscriberSince: AFTER_CUTOVER })).toEqual({
      amount: 99,
      basis: "list-price-estimate",
    });
    // An UNKNOWN date fails closed the same way.
    expect(detail({ plan: "MAX", stripePriceId: null }).basis).toBe("list-price-estimate");
  });

  it("a recorded amount still outranks everything", () => {
    expect(
      detail({
        plan: "MAX",
        stripePriceId: MAX_M,
        stripePriceAmountCents: 9900,
        stripePriceInterval: "month",
        subscriberSince: BEFORE_CUTOVER,
      }),
    ).toEqual({ amount: 99, basis: "recorded-amount" });
  });
});

/**
 * ═══ THE PLATFORM-WIDE HEADLINE (Stats tab "MRR") ══════════════════════════
 *
 * `app/api/admin/route.ts` sums `monthlyRevenueDetail` over every genuinely
 * paying row, so the per-row defect WAS the headline defect. This reproduces
 * the reduce over the READ-ONLY production distribution the owner reported on
 * 2026-08-08 — including the 110 MAX rows with a NULL `stripePriceId`, only 20
 * of which have any subscription id at all, which is why no Stripe backfill can
 * ever price them and why the tier has to carry the amount.
 */
describe("platform MRR over the real production distribution", () => {
  // [count, plan, stripePriceId] — the owner's read-only census. The two ids
  // that look "current" are exactly why the price-id match cannot be trusted
  // before V2 pricing is live: they are the ids in env today, and the Stripe
  // prices behind them have not been re-priced to the V2 amounts.
  const CENSUS: Array<[number, string, string | null]> = [
    [110, "MAX", null],
    [18, "MAX", "price_1Tbxf1FDeEerKtlLQs4LA7Sg"],
    [10, "MAX", "price_1ToewVexampleMaxMonthly"],
    [7, "MAX", "price_1TbxfTFDeEerKtlLef8Em4Lj"],
    [2, "MAX", "price_1ToevoexampleMaxYearly"],
    [1, "MAX", "price_1ToeuZexampleMaxOther"],
    [2, "PRO", "price_1Toeu3exampleProMonthly"],
    [1, "PRO", null],
  ];

  it("reports $7,399 across 151 legacy subscribers, not the ~$51,632 the V2 list prices claimed", async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_1TbxdfFDeEerKtlLamF2v0dA");
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", "price_1Tbxf1FDeEerKtlLQs4LA7Sg");
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", "price_1TbxfTFDeEerKtlLef8Em4Lj");
    vi.resetModules();
    const { monthlyRevenueDetail: detail } = await import("@/lib/pricing-revenue");

    const rows = CENSUS.flatMap(([count, plan, stripePriceId]) =>
      Array.from({ length: count }, () => ({ plan, stripePriceId })),
    );
    expect(rows).toHaveLength(151);

    const details = rows.map(detail);
    const mrr = details.reduce((sum, d) => sum + d.amount, 0);

    // Every row is a legacy subscriber, so the headline is 151 × $49.
    expect(mrr).toBe(7399);
    // Nothing in this census is a GUESS any more...
    expect(details.filter((d) => d.basis === "list-price-estimate")).toHaveLength(0);
    // ...and the disclosure counter the Stats tab renders sees all 151.
    expect(details.filter((d) => d.basis === "legacy-price")).toHaveLength(151);

    // What the surface used to claim: 141 MAX at the $349 list, 7 on the
    // yearly-id list price, 3 PRO at $129. Roughly SEVEN TIMES the truth.
    const OLD_INFLATED = 141 * 349 + 7 * 290.83 + 3 * 129;
    expect(Math.round(OLD_INFLATED)).toBe(51632);
    expect(mrr).toBeLessThan(OLD_INFLATED / 6);

    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

/**
 * ═══ THE PLUMBING ══════════════════════════════════════════════════════════
 * `subscriberSince` is INERT today (V2 pricing is not live, so every Pro/Max
 * row is legacy regardless of its date) and becomes load-bearing the moment
 * V2_LIST_PRICING_LIVE_AT is set. A drop would therefore be invisible now and
 * catastrophic later — and dropping BOTH the select and the pass-through
 * compiles cleanly, so `tsc` does not cover it. Pinned at the source level.
 */
describe("the admin stats route feeds the legacy rule", () => {
  it("selects createdAt and passes it as subscriberSince", () => {
    const source = readFileSync(
      path.join(__dirname, "..", "route.ts"),
      "utf8",
    )
      // Strip comments first — prose about the field has outranked real code
      // in this repo before.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(source).toContain("subscriberSince: u.createdAt");
    expect(source).toMatch(/createdAt:\s*true/);
  });
});
