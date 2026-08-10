/**
 * The landing earnings calculator's own arithmetic — Prisma-free.
 *
 * This file must NOT import lib/pay-cpm.ts (or anything that reaches
 * `@prisma/client`). Keeping the import graph clean here is half of what
 * proves the calculator is safe to ship in a marketing page's client bundle;
 * the agreement with the real engine is proven separately, in
 * earnings-calculator-parity.test.ts.
 *
 * Covered here: the boring cases (0 / 1 / absurd views), the shipped defaults,
 * the sanitisation guards, the annual projection's cadence, and the two
 * formatters.
 */
import { readFileSync } from "node:fs";

import { describe, it, expect } from "vitest";

import {
  CPM_RATE_STEP,
  CPM_VIEW_UNIT,
  DEFAULT_CPM_RATE,
  DEFAULT_MONTHLY_VIEWS,
  EARNINGS_DISCLOSURES,
  MAX_CPM_RATE,
  MAX_MONTHLY_VIEWS,
  MIN_CPM_RATE,
  MIN_MONTHLY_VIEWS,
  MONTHS_PER_YEAR,
  computeLandingEarnings,
  formatEarnings,
  formatViews,
} from "@/lib/landing/earnings-calculator";

const calc = (monthlyViews: number, cpmRate: number) =>
  computeLandingEarnings({ monthlyViews, cpmRate });

describe("the boring cases", () => {
  it("0 views pays nothing at any rate", () => {
    for (const rate of [0.25, 1, 2, 10]) {
      expect(calc(0, rate).monthlyCents).toBe(0);
      expect(calc(0, rate).monthlyDollars).toBe(0);
      expect(calc(0, rate).annualCents).toBe(0);
    }
  });

  it("1 view pays a sub-cent amount that rounds to zero at ordinary rates", () => {
    // $1.00 / 1,000 views on ONE view is a tenth of a cent. The honest answer
    // is $0.00, and a calculator that showed a cent here would be inventing
    // money at the smallest possible scale.
    expect(calc(1, 1).monthlyCents).toBe(0);
    expect(calc(1, 2).monthlyCents).toBe(0);
  });

  it("1 view crosses to a whole cent only once the rate makes it real", () => {
    // Exactly half a cent → HALF-UP → 1c. The rounding rule stated out loud.
    expect(calc(1, 5).monthlyCents).toBe(1);
    // A hair under half a cent → 0c.
    expect(calc(1, 4.9999).monthlyCents).toBe(0);
    // A hair over → 1c.
    expect(calc(1, 5.0001).monthlyCents).toBe(1);
  });

  it("exactly one view-unit pays exactly one rate", () => {
    expect(calc(CPM_VIEW_UNIT, 1).monthlyCents).toBe(100);
    expect(calc(CPM_VIEW_UNIT, 2.5).monthlyCents).toBe(250);
    expect(calc(CPM_VIEW_UNIT, 0.25).monthlyCents).toBe(25);
  });

  it("ABSURD view counts stay exact, and stay SAFE integers", () => {
    // The intermediate `2 x views x rateTenThousandths` at these magnitudes is
    // 10^16..10^19 — past Number.MAX_SAFE_INTEGER (~9.007 x 10^15). BigInt
    // makes that a non-question. (The calculator's docblock is explicit that
    // NO counterexample was found for the plain-Number form; these cases pin
    // the RESULTS — they are not evidence of a float bug. The measured float
    // failure is the half-cent case in the next test.)
    expect(calc(1e12, 1).monthlyCents).toBe(100_000_000_000);
    expect(calc(1e12, 1).monthlyDollars).toBe(1_000_000_000);

    // 10^15 views x $10.00/1,000 = $10,000,000,000,000 = 10^15 cents — which
    // is itself still inside Number.MAX_SAFE_INTEGER, so the RESULT is
    // representable even though the intermediate (10^19) is not.
    expect(calc(1e15, 10).monthlyCents).toBe(1_000_000_000_000_000);
    expect(Number.isSafeInteger(calc(1e15, 10).monthlyCents)).toBe(true);

    // And the annual projection of an absurd month is still exactly x12.
    expect(calc(1e12, 1).annualCents).toBe(100_000_000_000 * MONTHS_PER_YEAR);
  });

  it("rounds the half-cent UP, where a float pipeline rounds it DOWN", () => {
    // MEASURED against lib/pay-cpm.ts (pinned in the parity test): 1,000 views
    // at $1.005 is exactly 100.5c, and ROUND_HALF_UP makes that 101c. The
    // float expression `Math.round(1000 * 1.005 / 1000 * 100)` yields 100,
    // because `1000 * 1.005` evaluates to 1004.9999999999999.
    //
    // These are the assertions that fail if the exact path is ever
    // "simplified" to floating point, and the rates are ordinary ones:
    // Campaign.cpmRate is Decimal(12,4), so a three-decimal rate is a rate a
    // brand can actually save.
    expect(calc(1_000, 1.005).monthlyCents).toBe(101);
    expect(calc(1_000, 0.285).monthlyCents).toBe(29);
    expect(calc(1_000, 1.255).monthlyCents).toBe(126);

    // Sanity — the float form really does disagree, so the three cases above
    // are not merely restating what any implementation would produce.
    expect(Math.round(((1_000 * 1.005) / 1000) * 100)).toBe(100);
  });

  it("rounds the half-cent UP at ABSURD magnitude too", () => {
    // The half-up rule must not quietly become truncation once the numbers get
    // big — which is exactly what a mutation to the rounding term does, and
    // what NO other case in this file catches, because every other large input
    // happens to land on a whole cent.
    //
    // 1,000,000,000,005 views at $1.00/1,000 = 100,000,000,000.5c.
    // HALF-UP -> 100,000,000,001c. Truncation -> 100,000,000,000c.
    expect(calc(1_000_000_000_005, 1).monthlyCents).toBe(100_000_000_001);
    expect(calc(500_000_000_005, 1).monthlyCents).toBe(50_000_000_001);

    // The intermediate here (2 x v x r ~ 2e16) is past Number.MAX_SAFE_INTEGER,
    // so this is the case that justifies BigInt over Number integer maths.
    expect(2 * 1_000_000_000_005 * 10_000).toBeGreaterThan(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("never returns NaN, Infinity or a negative for hostile input", () => {
    const hostile: Array<[number, number]> = [
      [Number.NaN, 1],
      [Number.POSITIVE_INFINITY, 1],
      [Number.NEGATIVE_INFINITY, 1],
      [-1, 1],
      [-1e12, 1],
      [100_000, Number.NaN],
      [100_000, Number.POSITIVE_INFINITY],
      [100_000, -5],
      [Number.NaN, Number.NaN],
    ];
    for (const [views, rate] of hostile) {
      const r = calc(views, rate);
      expect(Number.isFinite(r.monthlyCents), `${views}/${rate}`).toBe(true);
      expect(Number.isFinite(r.annualCents), `${views}/${rate}`).toBe(true);
      expect(r.monthlyCents, `${views}/${rate}`).toBe(0);
      expect(r.annualCents, `${views}/${rate}`).toBe(0);
      // The ECHOED inputs are sanitised too. The UI prints `views` back at the
      // visitor ("your views"), so a negative that merely fails to EARN
      // anything is still a negative rendered on the page. A mutation that
      // dropped the `views <= 0` clause from sanitizeViews survived every
      // money assertion above and was caught only by these lines.
      expect(r.views, `${views}/${rate}`).toBeGreaterThanOrEqual(0);
      expect(r.rate, `${views}/${rate}`).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(r.views), `${views}/${rate}`).toBe(true);
      expect(Number.isFinite(r.rate), `${views}/${rate}`).toBe(true);
    }
  });

  it("floors fractional views rather than throwing on them", () => {
    // A slider can emit a float. BigInt() throws on a non-integer, so the
    // floor is load-bearing, not cosmetic.
    expect(() => calc(1000.7, 1)).not.toThrow();
    expect(calc(1000.7, 1).views).toBe(1000);
    expect(calc(1000.7, 1).monthlyCents).toBe(100);
    expect(calc(0.9, 1).monthlyCents).toBe(0);
  });

  it("quantises the rate to the 4dp its money column can store", () => {
    // Campaign.cpmRate is Decimal(12,4). A rate finer than that cannot be
    // saved, so it must not be computable here either.
    expect(calc(1_000_000, 1.00005).rate).toBe(1.0001);
    expect(calc(1_000_000, 1.00004).rate).toBe(1.0);
  });
});

describe("the defaults — the number shown with ZERO typing", () => {
  it("open with 100,000 views at $1.00 per 1,000 = $100/mo", () => {
    expect(DEFAULT_MONTHLY_VIEWS).toBe(100_000);
    expect(DEFAULT_CPM_RATE).toBe(1.0);
    const d = calc(DEFAULT_MONTHLY_VIEWS, DEFAULT_CPM_RATE);
    expect(d.monthlyCents).toBe(10_000);
    expect(d.monthlyDollars).toBe(100);
    expect(d.annualDollars).toBe(1_200);
  });

  it("the default rate is the one the product's own pay form starts a brand on", () => {
    // components/campaigns/PayStructureForm.tsx renders placeholder="1.00" on
    // the input aria-labelled "CPM rate". If that placeholder moves, this
    // default is no longer sourced and must be re-argued, not re-typed.
    const form = readFileSync(
      new URL("../../../components/campaigns/PayStructureForm.tsx", import.meta.url),
      "utf8",
    );
    expect(form).toContain('placeholder="1.00"');
    expect(form).toContain('aria-label="CPM rate"');
    expect(DEFAULT_CPM_RATE.toFixed(2)).toBe("1.00");
  });

  it("the view unit is the schema's, not a borrowed ad-industry convention", () => {
    const schema = readFileSync(
      new URL("../../../prisma/schema.prisma", import.meta.url),
      "utf8",
    );
    expect(schema).toContain("cpmViewUnit Int      @default(1000)");
    expect(CPM_VIEW_UNIT).toBe(1000);
  });

  it("both defaults sit strictly inside their control ranges", () => {
    // A default parked on a slider end reads as a floor or a ceiling. It also
    // makes the "adjust it" affordance invisible in one direction.
    expect(DEFAULT_MONTHLY_VIEWS).toBeGreaterThan(MIN_MONTHLY_VIEWS);
    expect(DEFAULT_MONTHLY_VIEWS).toBeLessThan(MAX_MONTHLY_VIEWS);
    expect(DEFAULT_CPM_RATE).toBeGreaterThan(MIN_CPM_RATE);
    expect(DEFAULT_CPM_RATE).toBeLessThan(MAX_CPM_RATE);
  });

  it("the default rate lands exactly on a slider step", () => {
    // Otherwise the first drag snaps the number to a value the visitor never
    // chose, and the reset button cannot return to the opening state.
    const steps = (DEFAULT_CPM_RATE - MIN_CPM_RATE) / CPM_RATE_STEP;
    expect(Number.isInteger(Math.round(steps * 1e6) / 1e6)).toBe(true);
  });
});

describe("monotonicity — the properties a visitor will assume without checking", () => {
  it("more views never pays less", () => {
    let prev = -1;
    for (const v of [0, 1, 999, 1_000, 25_000, 100_000, 999_999, 5_000_000]) {
      const cents = calc(v, 1.5).monthlyCents;
      expect(cents).toBeGreaterThanOrEqual(prev);
      prev = cents;
    }
  });

  it("a higher rate never pays less", () => {
    let prev = -1;
    for (let r = MIN_CPM_RATE; r <= MAX_CPM_RATE; r += CPM_RATE_STEP) {
      const cents = calc(250_000, r).monthlyCents;
      expect(cents).toBeGreaterThanOrEqual(prev);
      prev = cents;
    }
  });

  it("doubling the views doubles the money (no hidden tier or cap)", () => {
    // The flat lane is linear by construction. If someone ever adds a tier
    // here without saying so on the page, this breaks.
    expect(calc(200_000, 1).monthlyCents).toBe(2 * calc(100_000, 1).monthlyCents);
    expect(calc(4_000_000, 2).monthlyCents).toBe(
      4 * calc(1_000_000, 2).monthlyCents,
    );
  });
});

describe("the annual figure is TWELVE monthly payouts, not one annual sum", () => {
  it("is exactly monthlyCents x 12", () => {
    for (const v of [0, 1, 100_000, 333_333, 5_000_000]) {
      const r = calc(v, 1.25);
      expect(r.annualCents).toBe(r.monthlyCents * MONTHS_PER_YEAR);
    }
  });

  it("differs from round(annual views x rate) where rounding actually bites", () => {
    // 333,333 views at $1.00 = $333.333/mo -> $333.33 banked, x12 = $3,999.96.
    // Pricing the YEAR in one go would give $4,000.00 — 4c the creator never
    // receives, because a pay cycle settles and rounds monthly. Small, but it
    // is the difference between modelling the payout and modelling a formula.
    const r = calc(333_333, 1);
    expect(r.monthlyCents).toBe(33_333);
    expect(r.annualCents).toBe(399_996);
    expect(r.annualCents).not.toBe(400_000);
  });
});

describe("the disclosures", () => {
  it("every disclosure is a real, non-empty sentence", () => {
    const values = Object.values(EARNINGS_DISCLOSURES);
    expect(values.length).toBeGreaterThanOrEqual(4);
    for (const s of values) {
      expect(s.trim().length).toBeGreaterThan(20);
    }
  });

  it("the rate disclosure states the rate is per-campaign, not ours", () => {
    // The single most important sentence on the widget: a visitor must not
    // leave believing RippleUGC pays $1.00 per 1,000 views.
    expect(EARNINGS_DISCLOSURES.rate).toMatch(/campaigns set their own rate/i);
    expect(EARNINGS_DISCLOSURES.rate).toContain("$1.00");
    expect(EARNINGS_DISCLOSURES.rate).toContain("1,000 views");
  });

  it("the views disclosure refuses to call the default typical", () => {
    expect(EARNINGS_DISCLOSURES.views).toMatch(/your views/i);
    expect(EARNINGS_DISCLOSURES.views).not.toMatch(/\btypical\b|\baverage\b/i);
  });

  it("the shape disclosure names the terms the model leaves out", () => {
    expect(EARNINGS_DISCLOSURES.shape).toMatch(/cap/i);
    expect(EARNINGS_DISCLOSURES.shape).toMatch(/minimum/i);
    expect(EARNINGS_DISCLOSURES.shape).toMatch(/tier/i);
  });

  it("nothing promises guaranteed income", () => {
    const all = Object.values(EARNINGS_DISCLOSURES).join(" ");
    expect(all).not.toMatch(/guaranteed (income|earnings|pay)/i);
    expect(all).toMatch(/nothing here is guaranteed/i);
  });
});

describe("formatters", () => {
  it("formatEarnings prints whole dollars with separators", () => {
    expect(formatEarnings(0)).toBe("$0");
    expect(formatEarnings(100)).toBe("$100");
    expect(formatEarnings(1_200)).toBe("$1,200");
    expect(formatEarnings(333.33)).toBe("$333");
    expect(formatEarnings(333.5)).toBe("$334");
  });

  it("formatViews stays readable at phone width", () => {
    expect(formatViews(0)).toBe("0");
    expect(formatViews(1_000)).toBe("1,000");
    expect(formatViews(100_000)).toBe("100,000");
    expect(formatViews(999_999)).toBe("999,999");
    expect(formatViews(1_000_000)).toBe("1M");
    expect(formatViews(1_250_000)).toBe("1.3M");
    expect(formatViews(5_000_000)).toBe("5M");
  });
});

describe("the calculator module stays out of the Prisma import graph", () => {
  it("does not import @prisma/client, directly or via lib/pay-cpm", () => {
    // The landing page is a "use client" bundle. lib/pricing-display.ts's
    // header records the last time a money helper dragged the Stripe SDK into
    // it; this is the same failure with a different dependency.
    const src = readFileSync(
      new URL("../earnings-calculator.ts", import.meta.url),
      "utf8",
    );
    const imports = [...src.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map(
      (m) => m[1],
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(imports).not.toContain("@prisma/client");
    expect(imports).not.toContain("@/lib/pay-cpm");
    for (const spec of imports) {
      expect(spec).not.toMatch(/prisma/i);
    }
  });
});
