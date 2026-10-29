/**
 * The pricing decision — the invariants, not the pixels.
 *
 * ⬅️ 2026-10-21: owner, "Old plans exactly". Boosted posting has ended, the
 * tiers on sale are PRO and MAX again, and the prices are the pre-V2 ones
 * (commit 5280b18a0): PRO $69 or $49/mo yearly ($588), MAX $99 or $79/mo
 * yearly ($948). LITE is OFF SALE; its price keys stay at $49 / $44 for its
 * existing subscribers. This REPLACES the V2 pins (LITE/PRO/MAX on sale at
 * $49/$149/$349 with strictly ascending annual discounts): the restored prices
 * imply PRO 29% and MAX 20% off, and they are restored as they were.
 *
 * Pinned here:
 *   1. The sold tiers and the prices, literally, so a price move can never
 *      land silently on the marketing surfaces.
 *   2. Each declared annual discount is exactly what its prices imply
 *      (`annualise()` also throws at import time if one drifts).
 *   3. **FREE is never SOLD, but is still a valid INTERNAL state.** Both halves
 *      matter: deleting FREE from `PLAN_LIMITS` would crash every limit lookup
 *      for a lapsed trial and for provisioned coaching accounts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ANNUAL_DISCOUNT_PERCENT,
  ANNUAL_DISCOUNT_PERCENT_MAX,
  MONTHLY_LIST_PRICE,
  MONTHS_PER_YEAR,
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PRICING,
  SOLD_TIERS,
  YEARLY_MONTHLY_PRICE,
  formatPrice,
} from "@/lib/pricing-display";
import { PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";
import { PLAN_TIERS, isPlanTier } from "@/lib/plan-tiers";

describe("sold tiers (owner, 2026-10-21: \"Old plans exactly\"; 2026-10-23: Lite is sold)", () => {
  // SPEC CHANGE 2026-10-23: this required exactly pro / max with LITE off sale.
  // Owner: "make sure lite plan is still a thing and shows up on landing page".
  it("sells exactly lite / pro / max, in ascending order of price", () => {
    expect([...SOLD_TIERS]).toEqual(["lite", "pro", "max"]);
    expect(MONTHLY_LIST_PRICE.lite).toBeLessThan(MONTHLY_LIST_PRICE.pro);
  });

  it("carries the restored pre-V2 prices: Pro $69 / $49 yearly, Max $99 / $79 yearly", () => {
    expect(MONTHLY_LIST_PRICE.pro).toBe(69);
    expect(MONTHLY_LIST_PRICE.max).toBe(99);
    expect(YEARLY_MONTHLY_PRICE.pro).toBe(49);
    expect(YEARLY_MONTHLY_PRICE.max).toBe(79);
    // What Stripe must bill once a year.
    expect(PRICING.pro.yearlyTotal).toBe(588);
    expect(PRICING.max.yearlyTotal).toBe(948);
    // 2026-10-23 ruling: LITE $29 monthly, $24 a month billed yearly ($288 a year).
    expect(MONTHLY_LIST_PRICE.lite).toBe(29);
    expect(YEARLY_MONTHLY_PRICE.lite).toBe(24);
    expect(PRICING.lite.yearlyTotal).toBe(288);
    // The ladder must stay a ladder.
    expect(MONTHLY_LIST_PRICE.pro).toBeLessThan(MONTHLY_LIST_PRICE.max);
  });
});

describe("annual pricing is per-tier and self-consistent", () => {
  it("MONTHS_PER_YEAR is 12 — the only shared constant left", () => {
    expect(MONTHS_PER_YEAR).toBe(12);
  });

  it.each(SOLD_TIERS)(
    "%s: yearlyMonthly matches the declared input, and yearlyTotal === yearlyMonthly × 12",
    (tier) => {
      const price = PRICING[tier];
      // The declared yearly per-month figure IS what the card displays —
      // no silent rounding or re-derivation between the input and the display.
      expect(price.yearlyMonthly).toBe(YEARLY_MONTHLY_PRICE[tier]);
      // yearlyTotal is always DERIVED (× 12), never a second hand-typed
      // number — that half of the old rule still stands.
      expect(price.yearlyTotal).toBe(price.yearlyMonthly * MONTHS_PER_YEAR);
    },
  );

  it.each(SOLD_TIERS)(
    "%s: the declared discount matches what the price actually implies (the drift guard)",
    (tier) => {
      const price = PRICING[tier];
      const impliedDiscountPercent = Math.round(
        (1 - price.yearlyTotal / (price.monthly * MONTHS_PER_YEAR)) * 100,
      );
      expect(price.annualDiscountPercent).toBe(ANNUAL_DISCOUNT_PERCENT[tier]);
      expect(price.annualDiscountPercent).toBe(impliedDiscountPercent);
    },
  );

  it("⬅️ 2026-10-21 — the declared discounts are what the restored prices imply: Pro 29, Max 20", () => {
    // This was "STRICTLY ASCENDING by tier" (the V2 scheme). The owner restored
    // the old plans as they were, and their prices imply Pro (69-49)/69 = 29%
    // and Max (99-79)/99 = 20%. Pinned as numbers, so neither can move alone.
    expect(ANNUAL_DISCOUNT_PERCENT.pro).toBe(29);
    expect(ANNUAL_DISCOUNT_PERCENT.max).toBe(20);
    // 2026-10-23 ruling: Lite (29-24)/29 = 17%.
    expect(ANNUAL_DISCOUNT_PERCENT.lite).toBe(17);
  });

  it("ANNUAL_DISCOUNT_PERCENT_MAX is the biggest declared discount on a tier on sale", () => {
    // This is what shared copy ("save up to N%") is allowed to claim — never a
    // single flat number implying every tier gets the same cut.
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(
      Math.max(...SOLD_TIERS.map((t) => ANNUAL_DISCOUNT_PERCENT[t])),
    );
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(ANNUAL_DISCOUNT_PERCENT.pro);
  });

  it("renders cents without dropping a trailing zero", () => {
    // The bug this guards: `${107.5}` renders "107.5", which reads as a typo on
    // a pricing card. Whole dollars must NOT gain ".00".
    for (const tier of SOLD_TIERS) {
      expect(formatPrice(PRICING[tier].monthly)).toBe(
        String(PRICING[tier].monthly),
      );
      expect(formatPrice(PRICING[tier].yearlyMonthly)).toBe(
        Number.isInteger(PRICING[tier].yearlyMonthly)
          ? String(PRICING[tier].yearlyMonthly)
          : PRICING[tier].yearlyMonthly.toFixed(2),
      );
    }
  });

  it("⬅️ INVERTED 2026-09-10 — every declared discount is the truth, including the 'up to'", () => {
    // This test PINNED the deleted UGC-video framing:
    //
    //     expect(vidsForPrice(PRICING.lite.monthly)).toBe(2);   // $49  ≈ 2 × $25
    //     expect(vidsForPrice(PRICING.pro.monthly)).toBe(6);    // $149 ≈ 6 × $25
    //     expect(vidsForPrice(PRICING.max.monthly)).toBe(14);   // $349 ≈ 14 × $25
    //
    // It called that "recomputes HONESTLY", and the `≈` in its own comments is
    // the refutation: 2 × $25 is $50, not $49; 14 × $25 is $350, not $349. The
    // cards printed the rounded count as a fact. Owner, 2026-09-04: *"just use
    // the actual price"*, so the surfaces print `PRICING` and the helper is
    // gone (lib/pricing-display.ts).
    //
    // What replaces it is the OTHER number those cards state about money: the
    // "Save up to N%" badge. `ANNUAL_DISCOUNT_PERCENT_MAX` is what they render,
    // so this pins that it really is the ceiling and that no tier beats it.
    // ⬅️ 2026-10-21: with the restored prices that ceiling is Pro's 29%.
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(29);
    for (const tier of SOLD_TIERS) {
      expect(PRICING[tier].annualDiscountPercent).toBeLessThanOrEqual(
        ANNUAL_DISCOUNT_PERCENT_MAX,
      );
    }
    expect(
      SOLD_TIERS.some(
        (t) => PRICING[t].annualDiscountPercent === ANNUAL_DISCOUNT_PERCENT_MAX,
      ),
    ).toBe(true);
  });

  it("⛔ the video-count helpers are GONE from this module, not merely unused", () => {
    // An orphaned exported helper is an invitation: the next surface imports it
    // because it is there. `UGC_VIDEO_RATE` was also a straight duplicate of
    // `FLOW_DEFAULTS.basePayPerVideo` (lib/landing/earnings-flow.ts), so two
    // constants could disagree about what a UGC video pays.
    //
    // Asserted on the SOURCE because a deleted export cannot be imported to be
    // asserted against — `import { vidsForPrice }` would not compile.
    const src = readFileSync(
      join(process.cwd(), "lib/pricing-display.ts"),
      "utf8",
    );
    expect(src).not.toContain("export function vidsForPrice");
    expect(src).not.toContain("export const UGC_VIDEO_RATE");
  });
});

describe("FREE is never displayed as a purchasable tier", () => {
  it("is absent from SOLD_TIERS", () => {
    expect(SOLD_TIERS as readonly string[]).not.toContain("free");
    expect(SOLD_TIERS as readonly string[]).not.toContain("FREE");
  });

  it.each([
    ["PRICING", PRICING],
    ["PLAN_CARD_TAGLINES", PLAN_CARD_TAGLINES],
    ["PLAN_CARD_HIGHLIGHTS", PLAN_CARD_HIGHLIGHTS],
    ["PLAN_LANDING_INCLUDED", PLAN_LANDING_INCLUDED],
  ])("%s is keyed by the priced tiers (the sold ones plus off-sale LITE) — no free key", (_name, record) => {
    // LITE keeps its key so an existing LITE subscriber still renders.
    expect(Object.keys(record).sort()).toEqual(["lite", "max", "pro"]);
    for (const tier of SOLD_TIERS) expect(record).toHaveProperty(tier);
  });

  it("the marketed comparison table has a lite column and no free column", () => {
    expect(PLAN_FEATURES.length).toBeGreaterThan(0);
    for (const row of PLAN_FEATURES) {
      expect(row).toHaveProperty("lite");
      expect(row).not.toHaveProperty("free");
    }
  });
});

describe("FREE survives as an internal-only state", () => {
  it("is still a real plan tier the app can resolve", () => {
    // `effectivePlan` returns FREE for a lapsed trial and lib/team/provision.ts
    // puts coaching accounts on it. Deleting it would not be "cleanup".
    expect(PLAN_TIERS as readonly string[]).toContain("FREE");
    expect(isPlanTier("FREE")).toBe(true);
  });

  it("still has enforceable limits, so a lapsed trial can't crash a lookup", () => {
    expect(PLAN_LIMITS.free).toBeDefined();
    expect(typeof PLAN_LIMITS.free.postsPerDay).toBe("number");
    expect(typeof PLAN_LIMITS.free.campaigns).toBe("number");
  });
});

describe("LITE's marketed bullets match what the code actually enforces", () => {
  it("advertises exactly the software features LITE now has", () => {
    // ⬅️ INVERTED 2026-08-15. This asserted the card advertised NONE of these,
    // because LITE sat outside `PRO_TIER_PLANS` and `requireProUser()` refused
    // it — so a bullet would have promised a 403. The owner moved the line
    // ("give LITE everything except boosted") and the routes moved with it to
    // `requireSoftwareFeatureUser`, so the same bullets are now the opposite:
    // omitting them hides features a LITE customer has paid for.
    //
    // The assertion is kept, not deleted, because the failure it catches is
    // still "the card and the gate disagree" — only the direction flipped.
    const bullets = PLAN_LANDING_INCLUDED.lite.join(" | ").toLowerCase();
    expect(bullets).toContain("drive");
    expect(bullets).toContain("view refresh");
    // ⬅️ INVERTED AGAIN 2026-09-03. This line read
    // `expect(bullets).toContain("inspiration")`. Owner, verbatim: *"limit the
    // inspiration page to pro and max plan no lite, adjust the pricing cards
    // throughout the interface to reflect this"*. The gate is
    // `requireInspirationUser()` on every `/api/inspiration/*` route, so the
    // bullet would now advertise a 403 — the exact defect this case was written
    // to catch in 2026-08-15, pointing the other way for the second time.
    expect(bullets).not.toContain("inspiration");
    // ⬅️ INVERTED AGAIN 2026-08-31. This line read
    // `expect(bullets).toContain("research agent")`. Owner, verbatim: *"Allow
    // the new pro plan to have the inspiration page but don't allow them to
    // have the ripple agent"* — and LITE moves with PRO, because the cheaper
    // tier cannot keep a feature the tier above it is denied. The gate is
    // `requireResearchAgentUser()` on all three Ask routes, so a bullet here
    // would advertise a 403. Everything else LITE was unlocked for in
    // 2026-08-15 stays asserted above.
    expect(bullets).not.toContain("research agent");
  });

  it("still advertises NEITHER of the two things LITE genuinely cannot have", () => {
    // The half that must never loosen. Boosted is a person doing work; credits
    // are what editing and premium posting spend, and LITE is outside the
    // credit system entirely. A bullet for either would promise a purchase a
    // LITE account cannot make.
    const bullets = PLAN_LANDING_INCLUDED.lite.join(" | ").toLowerCase();
    expect(bullets).not.toContain("boosted");
    expect(bullets).not.toContain("credit");
  });

  it("quotes LITE's real caps rather than hand-written numbers", () => {
    expect(PLAN_LANDING_INCLUDED.lite).toContain(
      // 2026-10-23 (review UI-2): Lite says "posts a day", the same unit as Pro and Max.
      `${PLAN_LIMITS.lite.postsPerDay} posts per day`,
    );
    // Pinned so a caps change can't leave the card stale.
    // ⬅️ WAS `toBe(0)` (2026-08-15). LITE now has a real, non-zero refresh
    // allowance. The assertion is INVERTED rather than deleted: a regression to
    // 0 is a silent removal of a feature the pricing card advertises.
    expect(PLAN_LIMITS.lite.refreshesPerDay).toBeGreaterThan(0);
    // …and still strictly below PRO's, or the numeric ladder that justifies the
    // upgrade collapses.
    expect(PLAN_LIMITS.lite.refreshesPerDay).toBeLessThan(
      PLAN_LIMITS.pro.refreshesPerDay,
    );
  });

  it("the software-feature rows are TRUE for lite in the comparison table", () => {
    // ⬅️ INVERTED 2026-08-15. This test asserted `.lite === false` for all
    // three, because LITE sat outside `PRO_TIER_PLANS`. The owner moved the
    // line: *"make sure the lite plan has the inspiration library and basically
    // all the features unlocked except the boosted campaigns and posting"*, and
    // *"give LITE everything except boosted"*. The gates moved to
    // `SOFTWARE_FEATURE_PLANS` in the same commit.
    //
    // Kept as an assertion (not deleted) because the failure it now catches is
    // the reverse and just as bad: a well-meaning revert to `false` would
    // un-sell a tier's headline features with nothing else going red.
    //
    // ⬅️ "Research agent" WAS IN THIS LIST AND IS NOW ASSERTED THE OTHER WAY
    // (2026-08-31). Owner, verbatim: *"Allow the new pro plan to have the
    // inspiration page but don't allow them to have the ripple agent"*. LITE
    // moves with PRO.
    //
    // ⬅️ AND "Video inspiration scraper" LEFT THE LIST ON 2026-09-03, THE SAME
    // WAY. Owner, verbatim: *"limit the inspiration page to pro and max plan no
    // lite, adjust the pricing cards throughout the interface to reflect this"*
    // and *"also adjust the gating"*. Its `lite: false` is now pinned in the
    // exclusions case below, so the row is still asserted — in the other
    // direction — rather than dropped and left unwatched.
    //
    // Everything remaining is the part of the 2026-08-15 unlock the owner has
    // NOT moved, and that is the whole value of this list now: two of the five
    // features have been taken back one at a time, so the next such ruling must
    // reach this line and be argued for, not arrive as a broad "LITE loses the
    // software set".
    const softwareRows = [
      "Google Drive batch auto-import",
      "Auto-feedback via Discord & Slack",
    ];
    for (const name of softwareRows) {
      const row = PLAN_FEATURES.find((f) => f.name === name);
      expect(row, `missing row: ${name}`).toBeDefined();
      expect(row!.lite, name).toBe(true);
    }
  });

  it("the inspiration LIBRARY row is PRO+, and the LITE card does not claim it", () => {
    // ⬅️ NEW 2026-09-03, and it is the drift guard for today's ruling. Owner,
    // verbatim: *"limit the inspiration page to pro and max plan no lite,
    // adjust the pricing cards throughout the interface to reflect this"*.
    //
    // Deliberately shaped like the research-agent case below it, because the
    // failure mode is identical: the comparison table and the card copy drift
    // apart independently, and a well-meaning revert of either alone is what
    // this catches.
    const row = PLAN_FEATURES.find((f) => f.name === "Video inspiration scraper");
    expect(row, "the inspiration row must still exist").toBeDefined();
    expect(row!.lite, "LITE").toBe(false);
    // ⛳ PRO AND MAX BOTH KEEP IT. This is the half that separates today's
    // ruling from 2026-08-31's: the owner narrowed the AGENT to MAX and the
    // LIBRARY to PRO, and reading one as the other collapses two tiers.
    expect(row!.pro, "PRO").toBe(true);
    expect(row!.max, "MAX").toBe(true);

    expect(
      PLAN_LANDING_INCLUDED.lite.join(" | ").toLowerCase(),
      "the LITE card must not sell a library requireInspirationUser() refuses",
    ).not.toContain("inspiration");
    // PRO and MAX keep the bullet — this is a narrowing, not a deletion, and
    // PRO keeping it is what puts the row in its "Everything in Lite, plus:"
    // delta, which is the visible half of what the owner asked for.
    expect(PLAN_LANDING_INCLUDED.pro.join(" | ").toLowerCase()).toContain(
      "inspiration",
    );
    expect(PLAN_LANDING_INCLUDED.max.join(" | ").toLowerCase()).toContain(
      "inspiration",
    );

    // The tagline is a third, separately-authored copy of the same claim, and
    // it is the one that has now been wrong twice by naming a feature the tier
    // had just lost (2026-08-15 and 2026-08-31, both recorded on
    // PLAN_CARD_TAGLINES). Pinned so there is no third time.
    expect(PLAN_CARD_TAGLINES.lite.toLowerCase()).not.toContain("inspiration");
    expect(PLAN_CARD_TAGLINES.pro.toLowerCase()).toContain("inspiration");
  });

  it("no tagline restates a figure — the card's rows are its one home (owner, 2026-10-20)", () => {
    // Max's tagline read "10 UGC Deals, 40 posts a day, …" directly above
    // rows saying "UGC Deals: 10" and "Posts per day: 40".
    for (const [tier, tagline] of Object.entries(PLAN_CARD_TAGLINES)) {
      expect(tagline, tier).not.toMatch(/\d/);
    }
  });

  it("the research agent row is MAX-only, and no card claims it below MAX", () => {
    // ⬅️ NEW 2026-08-31, and it is the drift guard for the whole ruling. Owner,
    // verbatim: *"Allow the new pro plan to have the inspiration page but don't
    // allow them to have the ripple agent"*.
    //
    // Two halves, because the copy and the table drift apart independently: a
    // well-meaning revert of either one alone is what this catches.
    const row = PLAN_FEATURES.find((f) => f.name === "Research agent");
    expect(row, "the Research agent row must still exist").toBeDefined();
    expect(row!.lite, "LITE").toBe(false);
    expect(row!.pro, "PRO").toBe(false);
    expect(row!.max, "MAX").toBe(true);

    expect(
      PLAN_LANDING_INCLUDED.pro.join(" | ").toLowerCase(),
      "the PRO card must not sell a feature requireResearchAgentUser() refuses",
    ).not.toContain("research agent");
    expect(
      PLAN_LANDING_INCLUDED.lite.join(" | ").toLowerCase(),
      "nor the LITE card",
    ).not.toContain("research agent");
    // MAX keeps it — this is a narrowing, not a deletion.
    expect(PLAN_LANDING_INCLUDED.max.join(" | ").toLowerCase()).toContain(
      "research agent",
    );

    // ⬅️ THIS BLOCK USED TO PIN "the inspiration LIBRARY did not move", listing
    // "Video inspiration scraper" alongside Drive import, with the note "if
    // this ever goes red alongside the rows above, someone read 'no ripple
    // agent' as 'no inspiration page'".
    //
    // ⚠️ THAT WAS THE RIGHT GUARD FOR 2026-08-31 AND IT DID ITS JOB. The
    // library genuinely did not move on the AGENT ruling. It moved on its own
    // ruling, five weeks later — owner, 2026-09-03: *"limit the inspiration
    // page to pro and max plan no lite"* — so this is a superseding decision,
    // not the misreading this block was watching for. PRO is what tells the two
    // apart, and PRO is what the assertion now names: the agent ruling took the
    // library from NOBODY, so PRO keeps it, while today's ruling takes it from
    // LITE only. A change that leaves PRO without the library is still the
    // misreading, and still fails here.
    expect(
      PLAN_FEATURES.find((f) => f.name === "Video inspiration scraper")!.pro,
      "PRO keeps the library — 'no ripple agent' never meant 'no library'",
    ).toBe(true);
    expect(
      PLAN_FEATURES.find((f) => f.name === "Google Drive batch auto-import")!
        .lite,
      "Google Drive batch auto-import",
    ).toBe(true);
  });

  it("no row sells credits or boosted posting", () => {
    // SPEC CHANGE 2026-10-23 (owner: "Just offer editing services for Pro and
    // Max. Don't offer any credits."): this required exactly one "Credits for
    // editing" row with a false LITE cell. The row is gone; editing is stated
    // as a plain row that LITE lacks and PRO and MAX have. ⬅️ 2026-10-21: the
    // boosted row is gone with boosted posting.
    expect(PLAN_FEATURES.filter((f) => /credit/i.test(f.name))).toHaveLength(0);
    const editing = PLAN_FEATURES.find((f) => f.name === "Video editing done for you")!;
    expect([editing.lite, editing.pro, editing.max]).toEqual([false, true, true]);
    for (const f of PLAN_FEATURES) expect(f.name).not.toMatch(/boost/i);
  });
});
