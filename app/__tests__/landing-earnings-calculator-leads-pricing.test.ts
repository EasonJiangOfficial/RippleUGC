/**
 * THE PRICING SECTION LEADS WITH EARNINGS, NOT WITH THE PRICE.
 *
 * Owner, verbatim: an earnings calculator on the landing pricing section, and
 * it "must NOT show prices straight up".
 *
 * That is an ORDERING instruction, and this file is what makes it enforceable.
 * "Not straight up" cannot be tested as an absence — the prices are still on
 * the page, deliberately, because hiding a price from a buyer is a different
 * (and worse) product than showing it second. So the guard asserts POSITION:
 * the calculator's markup must appear in app/page.tsx BEFORE the first dollar
 * figure, before the billing toggle and before the card grid. Move it below
 * them and this goes red.
 *
 * The second half is just as important and is asserted just as hard: the
 * prices must still be REACHABLE. A future edit that "simplified" the section
 * by deleting the cards would satisfy an ordering-only test trivially, which is
 * why the reachability block below exists.
 *
 * `app/page.tsx` is a heavy "use client" component (three.js Brain3D,
 * framer-motion, several `ssr:false` dynamic imports), so this follows the
 * repo's established static-source guard convention for that file — the same
 * one landing-pricing-lite-tier.test.ts and landing-no-ultra-tier.test.ts use,
 * and for the same reason.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

import {
  V2_LIST_PRICING_LIVE_AT,
  isLegacySubscriber,
} from "@/lib/pricing-legacy";
import {
  CPM_VIEW_UNIT,
  DEFAULT_CPM_RATE,
  DEFAULT_MONTHLY_VIEWS,
  EARNINGS_DISCLOSURES,
  computeLandingEarnings,
} from "@/lib/landing/earnings-calculator";

const source = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

/** The pricing section only — the same slice boundaries the sibling guard
 *  (landing-pricing-lite-tier.test.ts) uses, so the two agree on what "the
 *  pricing section" means and a boundary rename breaks both at once. */
const pricingSection = source.slice(
  source.indexOf("{/* ── Pricing ─"),
  source.indexOf('{/* (removed: "How we stack up"'),
);

describe("the slice itself", () => {
  it("is non-trivial (so nothing below passes vacuously)", () => {
    expect(pricingSection.length).toBeGreaterThan(1000);
    expect(source.indexOf("{/* ── Pricing ─")).toBeGreaterThan(-1);
  });
});

describe("the calculator is inside the pricing section", () => {
  it("renders <EarningsCalculator /> there, and imports it", () => {
    expect(pricingSection).toContain("<EarningsCalculator />");
    expect(source).toContain(
      'import { EarningsCalculator } from "@/components/pricing/EarningsCalculator";',
    );
  });

  it("renders it exactly once — a second copy would double the section", () => {
    const hits = pricingSection.split("<EarningsCalculator />").length - 1;
    expect(hits).toBe(1);
  });
});

describe('"must NOT show prices straight up" — asserted as ORDER', () => {
  const calcAt = pricingSection.indexOf("<EarningsCalculator />");

  it("the calculator precedes every plan price in the section", () => {
    // The first appearance of ANY price interpolation. Both cards read from
    // PRICING.<tier>.*, so this is the first dollar figure a reader meets.
    const firstPrice = pricingSection.search(/PRICING\.\w+\.(monthly|yearly)/);
    expect(calcAt).toBeGreaterThan(-1);
    expect(firstPrice).toBeGreaterThan(-1);
    expect(calcAt).toBeLessThan(firstPrice);
  });

  it("the calculator precedes the billing toggle", () => {
    // The Monthly/Yearly toggle is a PRICE control. Leading with it puts the
    // visitor in a cost frame before the earning frame exists.
    const toggleAt = pricingSection.indexOf("Toggle yearly billing");
    expect(toggleAt).toBeGreaterThan(-1);
    expect(calcAt).toBeLessThan(toggleAt);
  });

  it("the calculator precedes the plan card grid", () => {
    const gridAt = pricingSection.indexOf("md:grid-cols-2 gap-6");
    expect(gridAt).toBeGreaterThan(-1);
    expect(calcAt).toBeLessThan(gridAt);
  });

  it("the section HEADING frames earning, not price", () => {
    const headingSlice = pricingSection.slice(0, calcAt);
    expect(headingSlice).toMatch(/earn/i);
    // The old cost-first headline must not be what the eye lands on.
    expect(headingSlice).not.toContain("Pricing, <span");
  });

  it("the cost framing is introduced only AFTER the calculator", () => {
    const costAt = pricingSection.indexOf("And what it costs");
    expect(costAt).toBeGreaterThan(-1);
    expect(calcAt).toBeLessThan(costAt);
  });

  it("the plan-mechanics sentence sits with the cards, not above the calculator", () => {
    // PLAN_RAILS_SUMMARY explains what a PLAN includes (API posting is free,
    // credits buy the phone farm). That is cost-side copy, so under
    // "earnings first" it belongs below the calculator with the cards it
    // explains. It used to be the third element in the section.
    const railsAt = pricingSection.indexOf("PLAN_RAILS_SUMMARY");
    expect(railsAt).toBeGreaterThan(-1);
    expect(calcAt).toBeLessThan(railsAt);
    // …and it must still be RENDERED. Its own docblock calls it the single
    // most load-bearing line on any pricing surface; moving it must not become
    // deleting it.
    expect(pricingSection).toContain("{PLAN_RAILS_SUMMARY}");
  });
});

describe("prices stay REACHABLE — this is ordering, not concealment", () => {
  it("both plan cards still render, still from PRICING", () => {
    expect(pricingSection).toContain(">Pro<");
    expect(pricingSection).toContain(">Max<");
    for (const tier of ["pro", "max"] as const) {
      expect(pricingSection).toContain(`PRICING.${tier}.monthly`);
      expect(pricingSection).toContain(`PRICING.${tier}.yearlyMonthly`);
      expect(pricingSection).toContain(`PRICING.${tier}.yearlyTotal`);
    }
  });

  it("the monthly/yearly billing toggle still works the price", () => {
    expect(pricingSection).toContain("Toggle yearly billing");
    expect(pricingSection).toContain("ANNUAL_MONTHS_FREE");
    expect(pricingSection).toContain("months free");
  });

  it("a real dollar amount is still printed, not just a video count", () => {
    // The cards quote "$X/mo" beneath the UGC-video headline. Losing that
    // line would turn "show the price second" into "never show the price".
    expect(pricingSection).toMatch(/\$\{formatPrice\(/);
    expect(pricingSection).toContain("/year billed annually");
  });

  it("the trial offer survived the reorder", () => {
    expect(pricingSection).toContain("7-day free trial");
    expect(pricingSection).toContain("Start free trial");
  });
});

describe("the calculator component itself", () => {
  const component = readFileSync(
    new URL("../../components/pricing/EarningsCalculator.tsx", import.meta.url),
    "utf8",
  );

  /**
   * The component with comments removed.
   *
   * ⚠️ LOAD-BEARING, AND IT SHIPPED BROKEN WITHOUT IT. The docblock in
   * EarningsCalculator.tsx EXPLAINS why the component has no framer-motion
   * entrance and reads nothing from `window` — so it contains the strings
   * "framer-motion", "whileInView", "motion." and "window." as prose. Matched
   * against the raw source, the two code-shape guards below failed on the file
   * that was obeying them, which is precisely the bug
   * __tests__/design/no-hardcoded-palette.test.ts records having shipped
   * ("a docblock naming a banned class is documentation, not a violation").
   *
   * Only whole-line `//` comments are stripped, so a `//` inside a URL or a
   * string literal is left alone.
   */
  const code = component
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  it("the comment-stripper actually stripped something (guards the guard)", () => {
    // If the strip ever became a no-op, the two guards below would go back to
    // failing on prose — or worse, a future rewrite could make them pass
    // vacuously. Pin that `code` is a real, shorter, still-substantial subset.
    expect(code.length).toBeLessThan(component.length);
    expect(code.length).toBeGreaterThan(1500);
    expect(component).toContain("framer-motion"); // …in the docblock,
    expect(code).not.toContain("framer-motion"); // …and nowhere else.
  });

  it("prints every disclosure the maths module defines", () => {
    // "Show the assumption next to the number" — enforced by requiring the
    // component to reference each sentence, so adding a disclosure without
    // rendering it fails here.
    for (const key of Object.keys(EARNINGS_DISCLOSURES)) {
      expect(component).toContain(`EARNINGS_DISCLOSURES.${key}`);
    }
  });

  it("derives every number from the maths module, hard-coding none", () => {
    expect(component).toContain(
      'from "@/lib/landing/earnings-calculator"',
    );
    expect(component).toContain("computeLandingEarnings");
    // No literal dollar-per-mille rate and no literal view total in the JSX.
    expect(component).not.toMatch(/\$1\.00 per 1,000/);
    expect(component).not.toContain("100,000 views");
  });

  it("has no framer-motion entrance (first-paint layout shift)", () => {
    // Every sibling block in this section animates in on whileInView. This one
    // owns the section's height above the cards, so an entrance here moves
    // them. See the component docblock.
    expect(code).not.toContain("framer-motion");
    expect(code).not.toContain("whileInView");
    expect(code).not.toContain("motion.");
  });

  it("seeds state from constants only — SSR and first client paint agree", () => {
    expect(code).toContain("useState(DEFAULT_MONTHLY_VIEWS)");
    expect(code).toContain("useState(DEFAULT_CPM_RATE)");
    // Anything read from the browser makes the first client render differ from
    // the server one, which IS the layout shift.
    expect(code).not.toContain("localStorage");
    expect(code).not.toContain("window.");
    expect(code).not.toContain("matchMedia");
    expect(code).not.toContain("useEffect");
  });

  it("reserves the headline's height and uses tabular figures", () => {
    expect(component).toMatch(/min-h-\[\d+px\]/);
    expect(component).toContain("nums");
  });

  it("uses semantic tokens only — no raw palette classes", () => {
    // The V2 palette ratchet (__tests__/design/no-hardcoded-palette.test.ts)
    // scans this file too; asserting it here as well means a violation names
    // THIS component rather than appearing as one line in a repo-wide sweep.
    const PALETTE =
      "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
    const PROPERTY =
      "bg|text|border|ring|from|via|to|fill|stroke|divide|placeholder|decoration|outline|shadow|accent|caret";
    expect(code).not.toMatch(
      new RegExp(`\\b(?:${PROPERTY})-(?:${PALETTE})-(?:50|\\d{3})\\b`),
    );
  });

  it("is keyboard- and screen-reader-reachable", () => {
    expect(component).toContain('aria-labelledby="earnings-calculator-heading"');
    expect(component).toContain('htmlFor="earnings-views"');
    expect(component).toContain('htmlFor="earnings-rate"');
    expect(component).toContain('id="earnings-views"');
    expect(component).toContain('id="earnings-rate"');
  });
});

describe("zero typing: the defaults alone produce a believable number", () => {
  it("100,000 views at $1.00 per 1,000 renders as $100/mo, $1,200/yr", () => {
    const r = computeLandingEarnings({
      monthlyViews: DEFAULT_MONTHLY_VIEWS,
      cpmRate: DEFAULT_CPM_RATE,
    });
    expect(r.monthlyDollars).toBe(100);
    expect(r.annualDollars).toBe(1_200);
    expect(CPM_VIEW_UNIT).toBe(1000);
  });
});

/**
 * ═══ THE PRICING GATE — READ BEFORE EDITING ════════════════════════════════
 *
 * ⚠️ `V2_LIST_PRICING_LIVE_AT` DOES NOT GATE WHETHER LIST PRICING IS PUBLIC.
 * That was the working assumption when this unit was briefed, and it is wrong.
 * The constant (lib/pricing-legacy.ts) is a REVENUE-ATTRIBUTION cutover marker:
 * "the instant the V2 LIST prices went LIVE in Stripe". Its only consumer is
 * lib/pricing-revenue.ts, where it decides whether a subscriber must PROVE it
 * predates the cutover to be priced as legacy, and whether a current-price-id
 * match outranks the legacy price. It is admin/reporting machinery.
 *
 * NOTHING on any pricing DISPLAY surface reads it — not app/page.tsx, not
 * app/pricing/**, not lib/pricing-display.ts, not components/pricing/**. The
 * landing prices have always been unconditional. So reordering this section
 * cannot break the gate, and the honest way to prove that is to assert the
 * INDEPENDENCE rather than to claim it in a report. That is what the block
 * below does, plus a re-pin of the gate's own documented behaviour.
 */
describe("the V2 list-pricing gate still behaves, and is still independent", () => {
  it("is still null — V2 list prices have not gone live", () => {
    // The whole legacy-attribution rule rests on this being null in production
    // (see lib/pricing-legacy.ts). Flipping it is a deliberate launch-day act.
    expect(V2_LIST_PRICING_LIVE_AT).toBeNull();
  });

  it("prices every surviving Pro/Max row as legacy while it is null", () => {
    expect(isLegacySubscriber({ plan: "PRO" }, null)).toBe(true);
    expect(isLegacySubscriber({ plan: "MAX" }, null)).toBe(true);
    // LITE shipped WITH V2 and can never be legacy.
    expect(isLegacySubscriber({ plan: "LITE" }, null)).toBe(false);
  });

  it("after the cutover, an unknown date FAILS CLOSED to not-legacy", () => {
    const liveAt = new Date("2026-09-01T00:00:00Z");
    expect(isLegacySubscriber({ plan: "MAX" }, liveAt)).toBe(false);
    expect(
      isLegacySubscriber(
        { plan: "MAX", subscriberSince: new Date("2026-08-01T00:00:00Z") },
        liveAt,
      ),
    ).toBe(true);
    expect(
      isLegacySubscriber(
        { plan: "MAX", subscriberSince: new Date("2026-10-01T00:00:00Z") },
        liveAt,
      ),
    ).toBe(false);
  });

  it("no pricing DISPLAY surface has started depending on the gate", () => {
    // The real risk this reorder could introduce is a display surface quietly
    // acquiring a dependency on a reporting constant. Assert it has not.
    const surfaces = [
      new URL("../page.tsx", import.meta.url),
      new URL("../pricing/page.tsx", import.meta.url),
      new URL("../pricing/decide/page.tsx", import.meta.url),
      new URL("../../lib/pricing-display.ts", import.meta.url),
      new URL("../../lib/landing/earnings-calculator.ts", import.meta.url),
      new URL(
        "../../components/pricing/EarningsCalculator.tsx",
        import.meta.url,
      ),
    ];
    for (const url of surfaces) {
      const src = readFileSync(url, "utf8");
      expect(src, url.pathname).not.toContain("V2_LIST_PRICING_LIVE_AT");
      expect(src, url.pathname).not.toContain("pricing-legacy");
    }
  });

  it("the earnings calculator does not touch subscription pricing at all", () => {
    // It prices VIEWS, not plans. If it ever imports PRICING/MONTHLY_LIST_PRICE
    // the two concerns have merged and the "earnings first" frame is gone.
    const calc = readFileSync(
      new URL("../../lib/landing/earnings-calculator.ts", import.meta.url),
      "utf8",
    );
    expect(calc).not.toContain("MONTHLY_LIST_PRICE");
    expect(calc).not.toContain("PRICING");
    // MONTHS_PER_YEAR is the ONE thing it borrows — a calendar fact.
    expect(calc).toContain("MONTHS_PER_YEAR");
  });
});
