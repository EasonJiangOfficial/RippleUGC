/**
 * V2 pricing decision (owner, 2026-07-31, discount scheme revised 2026-08-14) —
 * the invariants, not the pixels.
 *
 * Two things are pinned here, and they fail for different reasons:
 *
 *   1. ⬅️ INVERTED 2026-08-14. The annual discount used to be ONE shared rule
 *      (yearly = monthly × 10 ÷ 12, "2 months free" on every tier). The owner
 *      retired that: yearly per-month prices are now hand-entered PER TIER
 *      ({@link YEARLY_MONTHLY_PRICE}) and the discount they imply is
 *      DELIBERATELY UNEQUAL and ASCENDING — lite < pro < max, so a higher
 *      tier earns a bigger annual incentive. This is what the pre-2026-07-31
 *      scheme broke on by ACCIDENT (Pro ~29% off, Max only ~20% — unranked,
 *      nobody chose that order, nothing caught it because there was no rule
 *      to violate). The guard now is two-part: `annualise()` in
 *      pricing-display.ts throws at import time if a tier's declared discount
 *      doesn't match what its price actually implies, and THIS test pins the
 *      ascending-order product decision, since that is a relationship, not a
 *      single number, and relationships are exactly what silently inverts
 *      when someone edits one tier without checking the other two.
 *
 *   2. **FREE is never SOLD, but is still a valid INTERNAL state.** Both halves
 *      matter. Asserting only "no free tier" would pass just as well if someone
 *      deleted FREE from `PLAN_LIMITS`, which would crash every limit lookup for
 *      a lapsed trial (`effectivePlan` returns FREE) and for provisioned
 *      coaching accounts. So each half is asserted explicitly.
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

describe("V2 sold tiers", () => {
  it("sells exactly lite / pro / max, in ascending order", () => {
    expect(SOLD_TIERS).toEqual(["lite", "pro", "max"]);
  });

  it("⬅️ INVERTED 2026-08-08 — carries the owner's monthly list prices: 49 / 149 / 349", () => {
    // Owner, verbatim: *"im willing to increase price to 149 and 349"*. PRO went
    // UP ($129 → $149); MAX is unchanged at $349. One half of the pricing-ladder
    // change — the other half is the credit allotments, re-derived from the
    // partner's and the editor's real costs (lib/credits/plans.ts). At $129 with
    // 1 bundled $25/month boosted campaign, PRO's worst-case floor was under
    // 20%; $149 puts it at 30%.
    // INVERTED, NOT DELETED: this is still the ratchet that says the prices are
    // the OWNER's, so it still names all three explicitly.
    expect(MONTHLY_LIST_PRICE.lite).toBe(49);
    expect(MONTHLY_LIST_PRICE.pro).toBe(149);
    expect(MONTHLY_LIST_PRICE.max).toBe(349);
    // The ladder must stay a ladder.
    expect(MONTHLY_LIST_PRICE.lite).toBeLessThan(MONTHLY_LIST_PRICE.pro);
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

  it("⬅️ INVERTED 2026-08-14 — discounts are UNEQUAL and STRICTLY ASCENDING by tier, not identical", () => {
    // The old version of this test asserted all three discounts were equal
    // (the shared-rule scheme). The owner retired that: higher tiers now earn
    // a deliberately bigger annual incentive. Asserting "ascending" instead of
    // "equal" is the whole point of the rewrite — a relationship, not a
    // number, so it is exactly what would silently invert if a later edit
    // touched one tier's figures without checking the other two.
    expect(ANNUAL_DISCOUNT_PERCENT.lite).toBeLessThan(
      ANNUAL_DISCOUNT_PERCENT.pro,
    );
    expect(ANNUAL_DISCOUNT_PERCENT.pro).toBeLessThan(
      ANNUAL_DISCOUNT_PERCENT.max,
    );
    // Not equal, unlike the pre-2026-08-14 scheme.
    expect(
      new Set(SOLD_TIERS.map((t) => ANNUAL_DISCOUNT_PERCENT[t])).size,
    ).toBe(3);
  });

  it("ANNUAL_DISCOUNT_PERCENT_MAX is the biggest of the three declared discounts", () => {
    // This is what shared copy ("save up to N%") is now allowed to claim —
    // never a single flat number implying every tier gets the same cut.
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(ANNUAL_DISCOUNT_PERCENT.max);
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBeGreaterThanOrEqual(
      ANNUAL_DISCOUNT_PERCENT.lite,
    );
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBeGreaterThanOrEqual(
      ANNUAL_DISCOUNT_PERCENT.pro,
    );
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
    // What replaces it is the OTHER number those cards state about money and
    // the one that was also wrong on two of the three surfaces: the "Save up to
    // N%" badge said 29 when the true maximum is 26 (Pro's 29% dated from Pro
    // costing $129). `ANNUAL_DISCOUNT_PERCENT_MAX` is now what they render, so
    // this pins that it really is the ceiling and that no tier beats it.
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(26);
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
    // ⛔ 29 IS NOT A DISCOUNT ANY TIER CARRIES. The literal the two pages had.
    expect(SOLD_TIERS.map((t) => PRICING[t].annualDiscountPercent)).not.toContain(29);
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
  ])("%s is keyed by exactly the sold tiers — no free key", (_name, record) => {
    expect(Object.keys(record).sort()).toEqual([...SOLD_TIERS].sort());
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
      `${PLAN_LIMITS.lite.postsPerDay} video uploads per day`,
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
      "AI Video Feedback (brain-response scoring)",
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

  it("the two genuine LITE exclusions stay excluded", () => {
    // The other half of the ruling, and the half that costs real money if it
    // ever loosens. Boosted is a PERSON warming accounts up and posting by
    // hand; credits are what editing (4) and premium posting (0.5/platform)
    // spend, and LITE is outside the credit system entirely.
    for (const name of PLAN_FEATURES.map((f) => f.name)) {
      // ⬅️ Row renamed to "Boosted UGC Deals" on 2026-09-02 (copy rule).
      if (name.startsWith("Boosted UGC Deals")) {
        expect(PLAN_FEATURES.find((f) => f.name === name)!.lite).toBe(false);
      }
      if (name.startsWith("Credits for")) {
        expect(PLAN_FEATURES.find((f) => f.name === name)!.lite).toBe(false);
      }
    }
  });
});
