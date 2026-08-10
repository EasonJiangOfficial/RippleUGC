/**
 * PARITY: the landing calculator vs. the engine that actually pays.
 *
 * lib/landing/earnings-calculator.ts re-implements ONE case of lib/pay-cpm.ts
 * (flat rate, no cap, no floor, no tiers) in integer arithmetic, because the
 * real engine computes in `Prisma.Decimal` and importing it would drag
 * `@prisma/client` into the landing page's CLIENT bundle.
 *
 * A duplicated formula is only safe if something forces the copies to agree.
 * This file is that something: it runs BOTH implementations over the same
 * table and asserts they land on the same cent. Change either one's semantics
 * — the rounding mode, the divisor, the zero handling — and this goes red.
 *
 * It is deliberately NOT in the landing module's own test file: this one
 * imports `@prisma/client` (via lib/pay-cpm.ts), and keeping that import out of
 * the calculator's unit tests is what proves the calculator itself is
 * Prisma-free.
 */
import { describe, it, expect } from "vitest";

import { computeCpmPay, type CpmSchedule } from "@/lib/pay-cpm";
import {
  CPM_VIEW_UNIT,
  DEFAULT_CPM_RATE,
  DEFAULT_MONTHLY_VIEWS,
  computeLandingEarnings,
} from "@/lib/landing/earnings-calculator";

/** The exact deal shape the landing calculator models — see its docblock. */
function flatSchedule(rate: number): CpmSchedule {
  return {
    ratePerUnit: rate,
    viewUnit: CPM_VIEW_UNIT,
    capViews: null,
    tiers: null,
    minViews: null,
  };
}

/** The engine's answer, in whole cents. */
function engineCents(views: number, rate: number): number {
  return Math.round(computeCpmPay(views, flatSchedule(rate)).toNumber() * 100);
}

/** The landing calculator's answer, in whole cents. */
function landingCents(views: number, rate: number): number {
  return computeLandingEarnings({ monthlyViews: views, cpmRate: rate })
    .monthlyCents;
}

const VIEW_CASES = [
  0,
  1,
  2,
  199,
  200,
  500,
  999,
  1_000,
  1_001,
  9_999,
  10_000,
  100_000,
  333_333,
  1_000_000,
  5_000_000,
  123_456_789,
  1_000_000_000,
];

const RATE_CASES = [0.25, 0.5, 1, 1.5, 2, 2.5, 3.33, 5, 7.75, 10];

describe("landing calculator agrees with lib/pay-cpm.ts to the cent", () => {
  it("covers a non-trivial grid (guards the table itself)", () => {
    // Without this, deleting a case list would make every assertion below
    // pass vacuously against an empty loop.
    expect(VIEW_CASES.length * RATE_CASES.length).toBeGreaterThan(150);
  });

  for (const rate of RATE_CASES) {
    it(`$${rate} per ${CPM_VIEW_UNIT} views — every view count matches`, () => {
      for (const views of VIEW_CASES) {
        expect(
          landingCents(views, rate),
          `views=${views} rate=${rate}`,
        ).toBe(engineCents(views, rate));
      }
    });
  }

  it("matches on the THREE-DECIMAL rates where float64 actually breaks", () => {
    // These were found by sweeping the 4dp rate space (Campaign.cpmRate is
    // Decimal(12,4)) for inputs where `Math.round(views * rate / 1000 * 100)`
    // disagrees with exact arithmetic, then confirming the winner against
    // lib/pay-cpm.ts. The engine and the landing calculator agree; the float
    // form is a cent LOW on every one — i.e. it under-quotes the creator.
    const measured: Array<[number, number, number]> = [
      [1_000, 1.005, 101],
      [1_000, 0.285, 29],
      [1_000, 1.255, 126],
      [1_000, 0.565, 57],
      [1_000, 1.035, 104],
    ];
    for (const [views, rate, cents] of measured) {
      expect(engineCents(views, rate), `engine ${views}@${rate}`).toBe(cents);
      expect(landingCents(views, rate), `landing ${views}@${rate}`).toBe(cents);
      expect(
        Math.round(((views * rate) / 1000) * 100),
        `float ${views}@${rate} should be the WRONG one`,
      ).toBe(cents - 1);
    }
  });

  it("matches at the HALF-CENT boundary, where a float pipeline diverges", () => {
    // 1 view at $5.00/1,000 is exactly 0.5c. ROUND_HALF_UP says 1c. This is
    // the single case a naive `Math.round(views * rate / 1000 * 100)` gets
    // wrong on some inputs, and the reason both sides do exact arithmetic.
    expect(engineCents(1, 5)).toBe(1);
    expect(landingCents(1, 5)).toBe(1);

    // 1 view at $4.99 is 0.499c → rounds DOWN to 0. Proves the boundary is a
    // boundary and not a floor-everything or ceil-everything rule.
    expect(engineCents(1, 4.99)).toBe(0);
    expect(landingCents(1, 4.99)).toBe(0);

    // 3 views at $1.6667 = 0.500010c → 1c on both sides.
    expect(landingCents(3, 1.6667)).toBe(engineCents(3, 1.6667));
    expect(landingCents(3, 1.6667)).toBe(1);
  });

  it("matches on the drift case lib/pay-cpm.ts's own header names", () => {
    // "$2 x 333,333 / 1000" — the worked example that motivated Decimal.
    expect(landingCents(333_333, 2)).toBe(engineCents(333_333, 2));
    // 333,333 x $2 / 1,000 = $666.666 -> $666.67 = 66,667c. (An earlier draft
    // of this line wrote the literal as 6,666,660c and the parity comparison
    // on the line above still PASSED — the two implementations agreed with
    // each other and only the hand-typed expectation was wrong. That is the
    // argument for pinning against the engine rather than against literals.)
    expect(landingCents(333_333, 2)).toBe(66_667);
  });

  it("matches on the degenerate inputs the engine refuses to throw on", () => {
    for (const views of [0, -1, -1_000_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(landingCents(views, 1), `views=${views}`).toBe(0);
      expect(engineCents(views, 1), `views=${views}`).toBe(0);
    }
    for (const rate of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(landingCents(100_000, rate), `rate=${rate}`).toBe(0);
      expect(engineCents(100_000, rate), `rate=${rate}`).toBe(0);
    }
  });

  it("matches on the shipped DEFAULTS — the number a visitor sees first", () => {
    // The zero-typing headline is the one number that must be right, because
    // it is the one number nobody chose to compute.
    expect(landingCents(DEFAULT_MONTHLY_VIEWS, DEFAULT_CPM_RATE)).toBe(
      engineCents(DEFAULT_MONTHLY_VIEWS, DEFAULT_CPM_RATE),
    );
    expect(landingCents(DEFAULT_MONTHLY_VIEWS, DEFAULT_CPM_RATE)).toBe(10_000);
  });
});

describe("the modelled shape is the CONSERVATIVE one, proven against the engine", () => {
  /**
   * The calculator's docblock claims each omitted deal term can only move the
   * number in a stated direction. That is a claim about lib/pay-cpm.ts's
   * behaviour, so it is checked against lib/pay-cpm.ts rather than asserted in
   * prose — otherwise the "we are not flattering ourselves" argument rests on
   * a comment.
   */
  const views = 250_000;
  const rate = 1;
  const flat = landingCents(views, rate);

  it("a CAP can only pay LESS than the flat model", () => {
    const capped = Math.round(
      computeCpmPay(views, {
        ...flatSchedule(rate),
        capViews: 100_000,
      }).toNumber() * 100,
    );
    expect(capped).toBeLessThan(flat);
  });

  it("a MINIMUM-VIEWS floor can only pay LESS than the flat model", () => {
    const floored = Math.round(
      computeCpmPay(views, {
        ...flatSchedule(rate),
        minViews: 50_000,
      }).toNumber() * 100,
    );
    expect(floored).toBeLessThan(flat);
  });

  it("RATE TIERS above the base pay MORE than the flat model", () => {
    const tiered = Math.round(
      computeCpmPay(views, {
        ...flatSchedule(rate),
        tiers: [{ views: 100_000, ratePerUnit: 3 }],
      }).toNumber() * 100,
    );
    expect(tiered).toBeGreaterThan(flat);
  });
});
