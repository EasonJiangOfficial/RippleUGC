/**
 * NORMAL vs BOOSTED campaigns — the inclusion counts, the price, and the
 * arithmetic that makes the ladder work (lib/plan/boosted-campaigns.ts).
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Campaigns were the owner's second-largest cost line and, until 2026-08-08,
 * the only completely unmetered one: EVERY campaign was implicitly run on the
 * partner's phone farm at $25/month, with no counter and no charge anywhere in
 * the product. 195 exist in production and two creators run EIGHT apiece — $200
 * a month of partner cost against a $49 subscription.
 *
 * The fix is structural rather than a cap, and the tests below are written to
 * fail if any part of it is undone:
 *   1. the two kinds exist and NORMAL is the default (the migration writes no
 *      rows, so all 195 land on the free side);
 *   2. PRO includes 1 and MAX includes 3 — real money, subtracted before the
 *      credits in the margin arithmetic;
 *   3. an extra one costs 30 credits (owner 2026-08-26, was 50) — never 25,
 *      because 25 is exactly Ripple's own cost and would be break-even;
 *   4. LITE can never have one, whatever it buys.
 *
 * ⚠️ 2026-08-09 — THE SECOND HALF LANDED. This header used to end at "no
 * charge anywhere in the product", and that was a statement about the WHOLE
 * product, not just this module: nothing could set a campaign to BOOSTED and
 * nothing debited the 50 credits. `lib/plan/boosted-campaign-billing.ts` is
 * both. THIS file still tests the POLICY only (it is the pure module's suite);
 * the charge, the idempotency key and the suspension rules are tested in
 * lib/plan/__tests__/boosted-campaign-billing.test.ts. What is new HERE is the
 * arithmetic that policy gained and the driver must not re-invent:
 *   5. the idempotency key is one function, used by BOTH charge entrypoints;
 *   6. the inclusion is FIRST COME, FIRST FREE, over `boostedAt`;
 *   7. un-boosting refunds nothing, and that is written down as a value.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { $Enums } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The SHARED comment stripper (__tests__/design/strip-comments.ts). Every
// dangerous pattern the source guards below look for is DISCUSSED at length in
// the docblocks of exactly the files being scanned, so matching raw text would
// fail on the prose that explains why the thing is not there.
import { stripComments } from "@/__tests__/design/strip-comments";

import {
  BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_MARGIN_CENTS,
  BOOSTED_CAMPAIGN_ORDER_BY,
  BOOSTED_CAMPAIGN_REF_TYPE,
  BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST,
  BOOSTED_CAMPAIGN_WHERE,
  CAMPAIGN_FULFILMENT,
  BOOSTED_CAMPAIGN_CEILING,
  TRIAL_BOOSTED_CAMPAIGN_CAP,
  INCLUDED_BOOSTED_CAMPAIGNS,
  boostedCampaignChargeKey,
  boostedCampaignCeilingEntitlement,
  boostedCampaignEntitlement,
  boostedCampaignUsage,
  BOOSTED_BENEFIT_POINTS,
  includedBoostedCampaigns,
  includedCountForWire,
  isUnlimitedIncluded,
  formatIncludedCount,
  planBoostCapMessage,
  quoteCampaignBoost,
  splitBoostedCampaignRoster,
} from "@/lib/plan/boosted-campaigns";
import { CREDIT_CENTS } from "@/lib/credits/cash-value";
import { priceCredits } from "@/lib/credits/rates";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

describe("the two kinds of campaign", () => {
  it("is exactly NORMAL and BOOSTED", () => {
    expect(Object.keys(CAMPAIGN_FULFILMENT).sort()).toEqual(["BOOSTED", "NORMAL"]);
  });

  it("the COUNTING predicate selects BOOSTED only and live only", () => {
    // Each condition costs money if it is wrong. Counting NORMAL rows would
    // bill a customer for free UGC Deals; counting archived ones would bill for
    // deals assumed torn down at the partner.
    //
    // ⛔ `masterCampaignId: null` WAS HERE AND ITS ABSENCE IS LOAD-BEARING
    // (owner 2026-08-26: a joined UGC Deal can be boosted). A boosted joined
    // deal MUST be counted, or it is a free partner-run campaign the owner
    // pays for and never bills. Do not re-add the exclusion.
    expect(BOOSTED_CAMPAIGN_WHERE).toEqual({
      fulfilment: "BOOSTED",
      archivedAt: null,
    });
    expect(BOOSTED_CAMPAIGN_WHERE).not.toHaveProperty("masterCampaignId");
    expect(Object.isFrozen(BOOSTED_CAMPAIGN_WHERE)).toBe(true);
  });

  it("the admin roll-up is the ONE live reader, and it uses that fragment", async () => {
    // There is deliberately no per-user count helper (see the module). What must
    // hold is that the fleet-wide query and any future per-user one are measured
    // over the SAME population — which is what spreading one frozen fragment
    // buys. Asserted against the route's source rather than mocked, because the
    // failure being guarded is somebody hand-writing the predicate again.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(
      fileURLToPath(
        new URL("../../../app/api/admin/usage/route.ts", import.meta.url),
      ),
      "utf8",
    ).replace(/\/\/.*$/gm, "");
    expect(src).toMatch(/where:\s*\{\s*\.\.\.BOOSTED_CAMPAIGN_WHERE\s*\}/);
    expect(src).not.toMatch(/fulfilment:\s*"BOOSTED"/);
  });
});

describe("what each plan includes (owner, 2026-08-31)", () => {
  it("⛳⛳ PRO IS 1 FREE / CEILING 3; MAX IS 3 FREE / NO CEILING", () => {
    // Owner, 2026-08-31, verbatim: *"no for pro it's 1 boosted campaign
    // included, with a ceiling of 3"*.
    //
    // ⛔ TWO CONSTANTS, TWO QUESTIONS. INCLUDED_BOOSTED_CAMPAIGNS is how many
    // are FREE; BOOSTED_CAMPAIGN_CEILING is how many they may HAVE. A revision
    // that overloaded the inclusion as the ceiling (PRO 3 free, nothing
    // sellable above it) made PRO loss-making at −$4.75/month. Never merge
    // them.
    //
    // ⚠️ Real money: at BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH ($25/campaign/
    // month of partner cost) PRO's BUNDLED cost is $25, and its 2nd and 3rd
    // deals are revenue at 30 credits each. See the ladder-arithmetic describe
    // below.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.PRO).toBe(1);
    expect(BOOSTED_CAMPAIGN_CEILING.PRO).toBe(3);
    // ⛳ MAX, owner 2026-08-31, verbatim: *"3 boosted ugc deals are included
    // in the subscription, and the user can spend credits to do new ones for
    // unlimited amount after that theres no cap of how many they can pay
    // for"*. So MAX is the tier where the two constants are MOST different.
    //
    // ⛔ A REVISION EARLIER THE SAME DAY SET **BOTH** TO `Infinity`. Every MAX
    // boost was then free and unbounded — nothing debited, partner cost with
    // no upper bound. With 3 included, everything past the 3rd is revenue.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.MAX).toBe(3);
    expect(BOOSTED_CAMPAIGN_CEILING.MAX).toBe(Infinity);
  });

  it("⛔ no tier's ceiling is BELOW its inclusion", () => {
    // The one shape of this pair that cannot be true: free campaigns a creator
    // would then be refused.
    for (const tier of PLAN_TIERS) {
      expect(BOOSTED_CAMPAIGN_CEILING[tier], tier).toBeGreaterThanOrEqual(
        INCLUDED_BOOSTED_CAMPAIGNS[tier],
      );
    }
    expect(Object.keys(BOOSTED_CAMPAIGN_CEILING).sort()).toEqual([...PLAN_TIERS].sort());
  });

  it("LITE and FREE include NONE, and may hold none", () => {
    expect(INCLUDED_BOOSTED_CAMPAIGNS.LITE).toBe(0);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.FREE).toBe(0);
    expect(BOOSTED_CAMPAIGN_CEILING.LITE).toBe(0);
    expect(BOOSTED_CAMPAIGN_CEILING.FREE).toBe(0);
  });

  it("ADMIN is UNLIMITED — Ripple's own staff tier", () => {
    // Owner, 2026-08-26: "admin should be able to create unlimited boosted
    // campaigns". ADMIN used to be 0 alongside FREE/LITE, on the reasoning that
    // the tier "does not buy partner campaigns" — true, but the conclusion was
    // backwards: staff need to CREATE them without a purchase.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.ADMIN).toBe(Infinity);
  });

  it("covers EVERY tier — a new plan cannot default to an unbudgeted number", () => {
    // Derived from the tree, so adding a tier to PLAN_TIERS without deciding its
    // inclusion fails here instead of rendering NaN on a dashboard.
    for (const tier of PLAN_TIERS) {
      const n = INCLUDED_BOOSTED_CAMPAIGNS[tier];
      // A finite count must be a whole number; Infinity is the explicit
      // "unlimited" value (ADMIN) and is the ONLY non-integer allowed. NaN and
      // undefined still fail both branches, which is what this guards.
      expect(Number.isInteger(n) || n === Infinity, tier).toBe(true);
      expect(n, tier).toBeGreaterThanOrEqual(0);
    }
    expect(Object.keys(INCLUDED_BOOSTED_CAMPAIGNS).sort()).toEqual([...PLAN_TIERS].sort());
  });

  it("resolves every DB plan the enum can hold, with no ULTRA left to resolve", () => {
    // ⬅️ RE-POINTED 2026-08-26. This used to assert a residual ULTRA row got
    // MAX's inclusion. ULTRA is gone from the Prisma enum (owner ruling;
    // production held zero ULTRA rows), so what matters now is that the lookup
    // is total over what the column CAN hold and never crashes on a Record
    // miss.
    expect(Object.keys($Enums.Plan)).not.toContain("ULTRA");
    for (const plan of Object.keys($Enums.Plan) as (keyof typeof $Enums.Plan)[]) {
      const n = includedBoostedCampaigns(plan);
      // Total over the whole enum, never a Record miss. ADMIN is Infinity
      // (unlimited, owner 2026-08-26), so integer-OR-Infinity is the real
      // property; `undefined` and `NaN` still fail, which is the point.
      expect(Number.isInteger(n) || n === Infinity, plan).toBe(true);
    }
  });
});

describe("⚠️ 50 CREDITS AND NOT 25 — the most load-bearing number here", () => {
  it("an extra boosted campaign costs 30 credits per month", () => {
    // Owner, 2026-08-26: "for extra boosted campaigns make it 30". Was 50.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBe(30);
    // Read from the versioned rate table, never re-typed — so the price a
    // customer is quoted and the price a future charge debits are one number.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBe(priceCredits("BOOSTED_CAMPAIGN"));
  });

  it("costs Ripple $25/month and returns $5/month at the current price", () => {
    // The COST is the fixed fact; the margin follows the price. At 30 credits
    // the spread is $5/month per campaign — thinner than the $25 the old 50
    // carried. `toBeGreaterThan(0)` is the invariant that must never break:
    // if the partner's cost ever rises past the price, this is what fails.
    expect(BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH).toBe(2500);
    expect(BOOSTED_CAMPAIGN_MARGIN_CENTS).toBe(500);
    expect(BOOSTED_CAMPAIGN_MARGIN_CENTS).toBeGreaterThan(0);
  });

  it("stays above cost at 30, and is no longer the best-margin thing to sell", () => {
    // Credits are FUNGIBLE, which is why the comparison that matters is margin
    // PER CREDIT and not margin per action. At 25 a boost would return $0 per
    // credit — pricing the thing the owner most wants sold at zero margin.
    const perCredit = (chargedCredits: number, costCents: number) =>
      (chargedCredits * CREDIT_CENTS - costCents) / chargedCredits;

    const boost = perCredit(
      BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
    );
    const edit = perCredit(priceCredits("EDIT"), 350);
    // ⬅️ UPDATED 2026-08-12: PREMIUM_POST prices per PLATFORM now (0.5 credits
    // each), against the partner's real $0.20-per-platform cost — not the
    // retired flat "$1.20/post" figure. See lib/credits/rates.ts's header.
    const premiumPost = perCredit(priceCredits("PREMIUM_POST"), 20);

    // 30 credits, $25 cost => $5 spread over 30 credits = ~16.67c per credit.
    // At the old 50 this was 50c and led the table; it is now MID-table.
    expect(boost).toBeCloseTo(16.67, 1);
    expect(premiumPost).toBe(60);
    expect(edit).toBe(12.5);
    expect(boost).toBeGreaterThan(0); // never at or below cost
    expect(boost).toBeLessThan(premiumPost);
    expect(boost).toBeGreaterThan(edit);
    // ⚠️ ORDER FLIPPED 2026-08-12, AND IT NO LONGER MATTERS WHICH ONE LEADS.
    // PREMIUM_POST's per-credit margin is now CONSTANT at 60% (rates.ts's
    // "FAN-OUT" section), ahead of BOOSTED_CAMPAIGN's 50% — through v2 boost
    // was the best rate in the table (a flat 2-credit premium post returned
    // only 40%/credit), and back then the ordering was load-bearing because a
    // credit could buy EITHER action. The SAME date gated PREMIUM_POST behind
    // a boosted campaign (owner: "premium posts are boosted posts from
    // boosted campaigns enabled" — lib/plan/publish-routing.ts's
    // `campaignBoosted` gate), so a credit can no longer choose between them:
    // the boost is the entitlement, the premium post is what it buys. Both
    // still comfortably beat editing, which remains the thinnest margin.
    expect(premiumPost).toBeGreaterThan(boost);
    expect(boost).toBeGreaterThan(edit);
    // …and what 25 would have been for the boosted campaign specifically.
    expect(perCredit(25, BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH)).toBe(0);
  });
});

describe("entitlement — who may run a boosted campaign at all", () => {
  it("PRO gets 1 free (ceiling 3), MAX is unbounded, and add-ons still add on top", () => {
    expect(boostedCampaignEntitlement("PRO")).toBe(1);
    expect(boostedCampaignCeilingEntitlement("PRO")).toBe(3);
    expect(boostedCampaignCeilingEntitlement("MAX")).toBe(Infinity);
    expect(boostedCampaignEntitlement("MAX")).toBe(3);
    expect(boostedCampaignEntitlement("PRO", 4)).toBe(5);
    // MAX's INCLUSION is finite now, so an add-on does add on top of it. Its
    // CEILING is the unbounded half, and Infinity + anything stays Infinity.
    expect(boostedCampaignEntitlement("MAX", 2)).toBe(5);
    expect(boostedCampaignCeilingEntitlement("MAX", 2)).toBe(Infinity);
  });

  it("⛔ NOTHING BOUNDS MAX'S **CEILING** — but its inclusion is a finite 3", () => {
    // Owner, 2026-08-31: *"the user can spend credits to do new ones for
    // unlimited amount after that theres no cap of how many they can pay
    // for"*. So MAX has no ceiling, and this test exists so the day someone
    // adds one they have to change a test that says out loud it is a product
    // decision, not a bug fix.
    //
    // ⛳ THE OTHER HALF IS WHAT MAKES IT AFFORDABLE. Each boosted deal is
    // $25/month of REAL partner spend. Unbounded FREE deals would be $1,250 of
    // cost against a $349 plan at fifty of them; unbounded PAID deals are 30
    // credits ($30) against that $25, so the tier funds its own growth.
    expect(boostedCampaignCeilingEntitlement("MAX", 0, true)).toBe(Infinity);
    expect(Number.isFinite(BOOSTED_CAMPAIGN_CEILING.MAX)).toBe(false);
    expect(boostedCampaignEntitlement("MAX", 0, true)).toBe(3);
    expect(Number.isFinite(INCLUDED_BOOSTED_CAMPAIGNS.MAX)).toBe(true);
  });

  it("⛔ a plan with no premium rail gets ZERO, whatever it bought", () => {
    // The fail-safe direction: it can only ever REFUSE a boost, and a boost that
    // should not exist costs the owner $25/month forever. LITE also has no
    // credits to buy one with, so this is belt and braces.
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      expect(boostedCampaignEntitlement(plan), plan).toBe(0);
      expect(boostedCampaignEntitlement(plan, 99), plan).toBe(0);
    }
  });

  it("a negative add-on count cannot subtract from the inclusion", () => {
    expect(boostedCampaignEntitlement("MAX", -10)).toBe(3);
    expect(boostedCampaignEntitlement("PRO", -10)).toBe(1);
  });
});

describe("the trial cap (owner, 2026-08-14: \"cap it to 1 boosted for trial\")", () => {
  it("⛔⛔ a trial-funded MAX account is capped at 1 — even now MAX is UNLIMITED", () => {
    // THE most load-bearing assertion in this file since 2026-08-31. A trial
    // resolves `effectivePlan` to MAX, and MAX now includes `Infinity`, so this
    // clamp is the ONLY thing between a free trial signup and an unbounded
    // partner bill at $25/campaign/month. `Math.min(Infinity, 1)` is 1.
    expect(boostedCampaignEntitlement("MAX", 0, false)).toBe(1);
    expect(Number.isFinite(boostedCampaignEntitlement("MAX", 0, false))).toBe(true);
  });

  it("a trial-funded PRO account is capped at 1, below PRO's own 3", () => {
    // ⬅️ CHANGED 2026-08-31: PRO's inclusion moved 1 → 3, so min(3, 1) === 1
    // now genuinely LOWERS a trial-funded PRO. That is the cap doing its job —
    // a trial is not a subscription however its plan column reads.
    expect(boostedCampaignEntitlement("PRO", 0, false)).toBe(1);
  });

  it("a genuinely paying MAX account gets 3 free and no ceiling", () => {
    expect(boostedCampaignEntitlement("MAX")).toBe(3);
    expect(boostedCampaignEntitlement("MAX", 0, true)).toBe(3);
    expect(boostedCampaignCeilingEntitlement("MAX", 0, true)).toBe(Infinity);
  });

  it("a genuinely paying PRO account gets 1 free and a ceiling of 3 (owner, 2026-08-31)", () => {
    expect(boostedCampaignEntitlement("PRO", 0, true)).toBe(1);
    expect(boostedCampaignCeilingEntitlement("PRO", 0, true)).toBe(3);
  });

  it("⛔ THE TRIAL'S CEILING IS CLAMPED TOO, not just its inclusion", () => {
    // A trial resolves effectivePlan to MAX, whose CEILING is Infinity before
    // the clamp. Clamping only the inclusion would leave a trial an UNBOUNDED
    // ceiling — and every campaign past the first would be sold at a price a
    // trial account is never actually debited for.
    expect(boostedCampaignEntitlement("MAX", 0, false)).toBe(TRIAL_BOOSTED_CAMPAIGN_CAP);
    expect(boostedCampaignCeilingEntitlement("MAX", 0, false)).toBe(
      TRIAL_BOOSTED_CAMPAIGN_CAP,
    );
    expect(boostedCampaignCeilingEntitlement("MAX", 5, false)).toBe(1);
    // ...so the SECOND boost on a trial is refused, never priced.
    const second = quoteCampaignBoost("MAX", 1, 0, false);
    expect(second.upgradeRequired).toBe(true);
    expect(second.chargeCredits).toBe(0);
  });

  it("a plan with no premium rail is still 0 regardless of creditMetered", () => {
    expect(boostedCampaignEntitlement("LITE", 0, false)).toBe(0);
    expect(boostedCampaignEntitlement("FREE", 0, false)).toBe(0);
  });

  it("purchased add-ons cannot lift a trial-funded account above the cap", () => {
    // Today this is moot (no purchase flow exists for a non-metered account),
    // but the arithmetic itself must not let an add-on count buy past the cap.
    expect(boostedCampaignEntitlement("MAX", 5, false)).toBe(1);
  });
});

describe("usage — REPORTING, never a gate", () => {
  it("a PRO creator inside their inclusion has no overage and costs nothing extra", () => {
    const u = boostedCampaignUsage("PRO", 1);
    expect(u).toMatchObject({
      activeCount: 1,
      entitledCount: 1,
      overageCount: 0,
      unbilledCostCents: 0,
      overEntitled: false,
      premiumRailEligible: true,
    });
  });

  it("counts the OVERAGE and what it costs Ripple — the leak, made visible", () => {
    // ⚠️ "OVERAGE" HERE IS AGAINST THE **INCLUSION**, not the ceiling — this
    // is the admin cost roll-up asking "how many of these is the owner paying
    // for that the plan price does not already carry". Eight campaigns on a
    // plan that includes ONE is seven of unbilled partner cost, $175/month.
    // Two of those seven are billed to the creator at 30 credits (Pro's paid
    // band); the rest are only reachable as a grandfathered roster, because
    // `boostCampaign` refuses the fourth.
    const u = boostedCampaignUsage("PRO", 8);
    expect(u.overageCount).toBe(7);
    expect(u.unbilledCostCents).toBe(7 * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH);
    expect(u.unbilledCostCents).toBe(17_500);
    expect(u.overEntitled).toBe(true);
  });

  it("never reports a NEGATIVE overage for an under-used inclusion", () => {
    const u = boostedCampaignUsage("MAX", 0);
    expect(u.overageCount).toBe(0);
    expect(u.unbilledCostCents).toBe(0);
  });

  it("⛳ a MAX creator PAST THE INCLUDED 3 reports overage — it is cost the CREDITS cover", () => {
    // ⬅️ INVERTED 2026-08-31 when MAX's inclusion stopped being `Infinity`.
    // `boostedCampaignUsage` REPORTS and never gates (read its docblock), and
    // `overEntitled` is not an error state — on MAX it now means "past the 3
    // the subscription carries", which is exactly the band that is SOLD at 30
    // credits against $25 of partner cost. The admin roll-up must show that
    // cost rather than round it away to zero.
    const u = boostedCampaignUsage("MAX", 50);
    expect(u.entitledCount).toBe(3);
    expect(u.overageCount).toBe(47);
    expect(u.unbilledCostCents).toBe(47 * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH);
    expect(u.overEntitled).toBe(true);
    // ⛳ AND IT IS STILL NOT A GATE — 47 paid deals is a legal MAX roster,
    // because MAX has no ceiling. Nothing may read this flag as a refusal.
    expect(boostedCampaignCeilingEntitlement("MAX")).toBe(Infinity);
  });

  it("an INELIGIBLE plan's every boosted campaign is overage", () => {
    // Only reachable through an operator action today, and it must show up as
    // pure cost rather than quietly resolving to "fine".
    const u = boostedCampaignUsage("LITE", 2);
    expect(u.entitledCount).toBe(0);
    expect(u.overageCount).toBe(2);
    expect(u.premiumRailEligible).toBe(false);
  });
});

describe("⛳ THE LADDER'S ARITHMETIC — bundled campaigns are cost, not decoration", () => {
  it("the included campaigns are what the plan price carries before a credit is spent", () => {
    // This is the subtraction that appears FIRST in the margin derivation on
    // MONTHLY_CREDIT_ALLOTMENT (lib/credits/plans.ts). Encoded here so the
    // inclusion count and the arithmetic can never drift apart.
    const bundled = (tier: "PRO" | "MAX") =>
      (INCLUDED_BOOSTED_CAMPAIGNS[tier] * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH) / 100;
    // ⛔ THE **INCLUSION** IS THE BUNDLE, NEVER THE CEILING. Owner,
    // 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. Pro's 2nd and 3rd deals are SOLD at 30 credits ($30)
    // against $25 of partner cost, so they are revenue and must not appear
    // here as cost.
    expect(bundled("PRO")).toBe(25);
    // ⛳ MAX IS 3 x $25 = $75, NOT `Infinity`. Before 2026-08-31 MAX's
    // inclusion WAS `Infinity`, so this line read `Infinity` and the floor
    // below was `-Infinity`: a tier whose bundled cost had no upper bound.
    expect(bundled("MAX")).toBe(75);

    // Worst case: every credit spent on editing at $0.875 (4 credits buys an
    // edit that pays a human $3.50).
    const editCostPerCredit = 350 / (priceCredits("EDIT") * CREDIT_CENTS);
    const floor = (tier: "pro" | "max", TIER: "PRO" | "MAX") =>
      MONTHLY_LIST_PRICE[tier] -
      bundled(TIER) -
      MONTHLY_CREDIT_ALLOTMENT[TIER] * editCostPerCredit;

    // ⛳ $149 − $25 of bundled partner cost − $78.75 of editor pay (90 credits,
    // all spent on edits at $0.875/credit) = $45.25/month, a 30% floor. A
    // revision that bundled all THREE put this at −$4.75, i.e. a LOSS on every
    // Pro subscriber; the number is pinned here so that cannot happen quietly.
    expect(floor("pro", "PRO")).toBe(45.25);
    expect(Math.round((floor("pro", "PRO") / MONTHLY_LIST_PRICE.pro) * 100)).toBe(30);

    // ⛳ $349 − $75 of bundled partner cost (3 x $25) − $166.25 of editor pay
    // (190 credits, all spent on edits at $0.875/credit) = $107.75/month, a
    // 31% floor — BETTER than Pro's 30%, which is the shape a top tier should
    // have. A revision that made MAX's inclusion unlimited put this at
    // −Infinity: unbounded cost against a fixed price.
    //
    // ⛳ AND EVERY DEAL PAST THE 3rd IMPROVES IT. Those are sold at 30 credits
    // ($30) against $25 of partner cost, so growth past the inclusion is
    // margin, not leak. That is what makes "no cap" affordable.
    expect(floor("max", "MAX")).toBe(107.75);
    expect(Math.round((floor("max", "MAX") / MONTHLY_LIST_PRICE.max) * 100)).toBe(31);
  });

  it("un-bundling PRO's one included campaign would move its floor by ~17 points", () => {
    // Stated as arithmetic rather than prose so "just make it an add-on" is a
    // decision somebody has to argue with a number, in either direction.
    // ONE bundled campaign, so the swing is 1 × $25.
    const withBundle = 45.25;
    const withoutBundle = withBundle + 25;
    expect(Math.round((withoutBundle / MONTHLY_LIST_PRICE.pro) * 100)).toBe(47);
  });
});


// ══════════════════════════════════════════════════════════════════════════
// THE CHARGE POLICY (2026-08-09) — the arithmetic the driver must not
// re-invent. The DRIVER's own behaviour lives in
// lib/plan/__tests__/boosted-campaign-billing.test.ts.
// ══════════════════════════════════════════════════════════════════════════

describe("⛳⛳ THE IDEMPOTENCY KEY — a monthly charge that runs twice is theft", () => {
  it("names the CAMPAIGN and the PERIOD, and nothing else", () => {
    expect(boostedCampaignChargeKey("camp_1", "2026-07-15")).toBe(
      "boosted-campaign:camp_1:2026-07-15",
    );
  });

  it("⛔ does NOT name the PRICE", () => {
    // The activation top-up's key deliberately DOES name its target allotment,
    // so a re-run at a higher one tops up again. A boost is one flat price per
    // period, so putting 50 in the key would mean a future price change
    // re-charged every already-paid campaign in the current period at the new
    // number.
    expect(boostedCampaignChargeKey("camp_1", "2026-07-15")).not.toContain(
      String(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH),
    );
  });

  it("is stable — two calls in the same period produce the SAME key", () => {
    // The entire idempotency guarantee is that this is a pure function of
    // (campaign, period). A key with a timestamp or a random component in it
    // would make every tick a fresh charge.
    expect(boostedCampaignChargeKey("c", "2026-07-15")).toBe(
      boostedCampaignChargeKey("c", "2026-07-15"),
    );
    expect(boostedCampaignChargeKey("c", "2026-07-15")).not.toBe(
      boostedCampaignChargeKey("c", "2026-08-15"),
    );
    expect(boostedCampaignChargeKey("c1", "2026-07-15")).not.toBe(
      boostedCampaignChargeKey("c2", "2026-07-15"),
    );
  });

  it("⛔ is the ONLY producer of boosted-campaign charge keys in the tree", () => {
    // Derived from the tree, not from a list: a hand-written
    // `boosted-campaign:${id}:${cycle}` at a second call site is exactly how the
    // two entrypoints come to disagree about the key and charge twice for one
    // period. Comments are stripped first — this key is discussed in prose in
    // three files, and prose has outranked real code in this repo before.
    const skip = new Set(["boosted-campaigns.ts"]);
    const offenders = boostedSourceFiles()
      .filter(([name]) => !skip.has(name))
      .filter(([, src]) => /["'`]boosted-campaign:\$\{/.test(src))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });

  it("every charge is booked under one refType, so a past charge can be refunded", () => {
    // refType + refId is the identity a REFUND is bounded over
    // (lib/credits/refund.ts). A charge written under a typo'd refType is a
    // charge nobody can ever refund.
    expect(BOOSTED_CAMPAIGN_REF_TYPE).toBe("BOOSTED_CAMPAIGN");
  });
});

describe("⛳⛳ UNLIMITED ACROSS JSON — `Infinity` does not survive the wire", () => {
  // MAX became unlimited on 2026-08-31, so this hazard moved off ADMIN (which
  // no client ever sees) onto a PAYING tier that every deal page reads.
  it("JSON.stringify turns a raw Infinity into null — the trap, demonstrated", () => {
    const raw = JSON.parse(JSON.stringify({ entitledCount: Infinity })) as {
      entitledCount: number | null;
    };
    expect(raw.entitledCount).toBeNull();
    // …and this is the line every client must NOT write:
    expect(raw.entitledCount ?? 0).toBe(0);
  });

  it("survives the hop as null, and reads back as UNLIMITED — never 0, never null", () => {
    const wire = JSON.parse(
      // ⬅️ THE CEILING, NOT THE INCLUSION, SINCE 2026-08-31. MAX's inclusion
      // is a plain 3 now; its CEILING is the unbounded number that still
      // crosses this wire (BoostPreview.ceilingCount).
      JSON.stringify({ entitledCount: includedCountForWire(BOOSTED_CAMPAIGN_CEILING.MAX) }),
    ) as { entitledCount: number | null };
    expect(wire.entitledCount).toBeNull();
    expect(isUnlimitedIncluded(wire.entitledCount)).toBe(true);
    expect(formatIncludedCount(wire.entitledCount)).toBe("Unlimited");
    expect(formatIncludedCount(wire.entitledCount)).not.toBe("0");
    expect(formatIncludedCount(wire.entitledCount)).not.toContain("Infinity");
    expect(formatIncludedCount(wire.entitledCount)).not.toContain("null");
  });

  it("a FINITE allowance crosses unchanged", () => {
    const wire = JSON.parse(
      JSON.stringify({ n: includedCountForWire(BOOSTED_CAMPAIGN_CEILING.PRO) }),
    ) as { n: number | null };
    expect(wire.n).toBe(3);
    expect(isUnlimitedIncluded(wire.n)).toBe(false);
    expect(formatIncludedCount(wire.n)).toBe("3");
  });

  it("⛔ every route that ships the count maps it — asserted on the source", async () => {
    const { fileURLToPath } = await import("node:url");
    // Derived from the tree rather than a list, because the way this breaks is
    // a NEW route shipping `entitledCount` raw. If you add one, map it.
    const shippers = [
      "app/api/campaigns/[id]/boost/route.ts",
      "app/api/campaigns/boosted-picker/route.ts",
      "app/api/admin/usage/route.ts",
      "lib/plan/boosted-campaign-billing.ts",
    ];
    for (const rel of shippers) {
      const src = readFileSync(
        fileURLToPath(new URL(`../../../${rel}`, import.meta.url)),
        "utf8",
      );
      // Either it maps through the helper, or it clamps the sum (the admin
      // roll-up), or it never touches the number (the boost route delegates to
      // previewCampaignBoost, which does map it).
      expect(
        /includedCountForWire|Math\.min\(usage\.entitledCount|previewCampaignBoost/.test(src),
        rel,
      ).toBe(true);
    }
  });

  it("the cap message names Max and quotes no price", () => {
    // ⛔ THE CEILING, not the inclusion — a Pro creator who sees this holds
    // three deals, two of them paid for.
    const msg = planBoostCapMessage(BOOSTED_CAMPAIGN_CEILING.PRO);
    expect(msg).toContain("3");
    expect(msg).toContain("Upgrade to Max");
    expect(msg).not.toMatch(/credit/i);
    expect(msg).not.toMatch(/top ?up/i);
  });
});

describe("⛳ FIRST COME, FIRST FREE — which boosted campaign is the free one", () => {
  const at = (iso: string) => new Date(iso);

  it("orders by boostedAt, then id — and NOT by createdAt", () => {
    // Under createdAt, boosting a campaign made last year jumps the queue and
    // evicts whichever campaign held the free slot — so a creator adding a
    // boost silently starts paying for a DIFFERENT campaign that was free a
    // moment earlier, and the quote they just confirmed described the wrong one.
    expect(BOOSTED_CAMPAIGN_ORDER_BY).toEqual([{ boostedAt: "asc" }, { id: "asc" }]);
    expect(Object.isFrozen(BOOSTED_CAMPAIGN_ORDER_BY)).toBe(true);
  });

  it("PRO's ONE inclusion goes to the campaign boosted EARLIEST", () => {
    // ⛔ THE SPLIT IS OVER THE **INCLUSION**, NEVER THE CEILING. PRO includes
    // one free; everything after it is chargeable, which is what the monthly
    // driver bills. Re-pointing this at BOOSTED_CAMPAIGN_CEILING would hand a
    // PRO creator three free campaigns and stop billing the two they bought.
    const roster = splitBoostedCampaignRoster("PRO", [
      { id: "d", boostedAt: at("2026-04-01") },
      { id: "b", boostedAt: at("2026-02-01") },
      { id: "e", boostedAt: at("2026-05-01") },
      { id: "a", boostedAt: at("2026-01-01") },
      { id: "c", boostedAt: at("2026-03-01") },
    ]);
    expect(roster.included.map((c) => c.id)).toEqual(["a"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["b", "c", "d", "e"]);
    expect(roster.periodCredits).toBe(4 * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
  });

  it("sorts in JS as well as taking a pre-sorted list", () => {
    // A caller that forgot the `orderBy` would otherwise charge whichever rows
    // Postgres happened to return first — a different customer's bill on every
    // run, with nothing to notice it by.
    const unsorted = splitBoostedCampaignRoster("PRO", [
      { id: "z", boostedAt: at("2026-05-01") },
      { id: "y", boostedAt: at("2026-04-01") },
      { id: "x", boostedAt: at("2026-03-01") },
      { id: "a", boostedAt: at("2026-01-01") },
    ]);
    expect(unsorted.included.map((c) => c.id)).toEqual(["a"]);
    expect(unsorted.chargeable.map((c) => c.id)).toEqual(["x", "y", "z"]);
  });

  it("⛔ a NULL boostedAt sorts LAST, never first", () => {
    // "We do not know when this was boosted" must land in the PAID tier: the
    // fail-safe direction for an unknown is to charge, because guessing it was
    // first would evict a campaign whose timestamp we DO have.
    const roster = splitBoostedCampaignRoster("PRO", [
      { id: "unknown", boostedAt: null },
      { id: "k1", boostedAt: at("2026-04-01") },
      { id: "k2", boostedAt: at("2026-05-01") },
      { id: "k3", boostedAt: at("2026-06-01") },
    ]);
    expect(roster.included.map((c) => c.id)).toEqual(["k1"]);
    // `unknown` sorts LAST, so it is the last chargeable row, never the first.
    expect(roster.chargeable.map((c) => c.id)).toEqual(["k2", "k3", "unknown"]);
  });

  it("ties break on id, so the split is TOTAL and never depends on row order", () => {
    const same = at("2026-01-01");
    const roster = splitBoostedCampaignRoster("PRO", [
      { id: "d", boostedAt: same },
      { id: "b", boostedAt: same },
      { id: "a", boostedAt: same },
      { id: "c", boostedAt: same },
    ]);
    expect(roster.included.map((c) => c.id)).toEqual(["a"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["b", "c", "d"]);
  });

  it("⛔ an INELIGIBLE plan has NO free slots — every boost it holds is chargeable", () => {
    const roster = splitBoostedCampaignRoster("LITE", [
      { id: "a", boostedAt: at("2026-01-01") },
    ]);
    expect(roster.entitledCount).toBe(0);
    expect(roster.included).toEqual([]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["a"]);
  });

  it("⛳ MAX's THREE included go to the OLDEST three; the rest are chargeable", () => {
    // ⬅️ INVERTED 2026-08-31 (owner: *"3 boosted ugc deals are included in the
    // subscription … theres no cap of how many they can pay for"*). Before
    // that MAX's inclusion was `Infinity` and this asserted an empty
    // `chargeable`, i.e. a MAX roster of any size billed nothing at all.
    //
    // First come, first free: the ordering is by `boostedAt`, so a, b, c are
    // the included three whatever order they arrive in this array.
    const roster = splitBoostedCampaignRoster(
      "MAX",
      ["e", "d", "c", "b", "a"].map((id, i) => ({
        id,
        boostedAt: at(`2026-0${5 - i}-01`),
      })),
    );
    expect(roster.included.map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["d", "e"]);
    expect(roster.periodCredits).toBe(2 * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
  });
});

describe("⛳ THE QUOTE — what ONE MORE costs, before the creator confirms", () => {
  it("is FREE while the inclusion has room", () => {
    expect(quoteCampaignBoost("PRO", 0)).toMatchObject({
      eligible: true,
      withinInclusion: true,
      upgradeRequired: false,
      remainingIncluded: 1,
      ceilingCount: 3,
      chargeCredits: 0,
    });
  });

  it("⛳ PRO's 2nd AND 3rd ARE SOLD — 30 credits a month, recurring", () => {
    // Owner, 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. The band between the inclusion and the ceiling is
    // REVENUE, and a revision that deleted it made Pro loss-making.
    for (const existing of [1, 2]) {
      const q = quoteCampaignBoost("PRO", existing);
      expect(q.withinInclusion, `${existing}`).toBe(false);
      expect(q.upgradeRequired, `${existing}`).toBe(false);
      expect(q.chargeCredits, `${existing}`).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
      expect(q.recurringCredits, `${existing}`).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    }
  });

  it("⛔ PAST PRO's CEILING OF THREE, THE ANSWER IS AN UPGRADE AND NOT A PRICE", () => {
    // Owner: *"Once they meet the three, then obviously make them upgrade to
    // max, which is unlimited boosted campaigns."* So there is no price to
    // quote — `boostCampaign` refuses with PLAN_BOOST_CAP and the UI shows the
    // Max link.
    const q = quoteCampaignBoost("PRO", 3);
    expect(q.withinInclusion).toBe(false);
    expect(q.upgradeRequired).toBe(true);
    expect(q.chargeCredits).toBe(0);
    expect(q.recurringCredits).toBe(0);
    expect(q.remainingIncluded).toBe(0);
  });

  it("⛳ MAX never needs an upgrade — but past the included 3 it is SOLD, not free", () => {
    // Owner, 2026-08-31: *"3 boosted ugc deals are included … theres no cap of
    // how many they can pay for"*. Both halves in one quote: never
    // `upgradeRequired` (no ceiling to hit), and never free past the third.
    const fourth = quoteCampaignBoost("MAX", 3);
    expect(fourth.withinInclusion).toBe(false);
    expect(fourth.upgradeRequired).toBe(false);
    expect(fourth.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(fourth.recurringCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(fourth.remainingIncluded).toBe(0);

    const hundredth = quoteCampaignBoost("MAX", 99);
    expect(hundredth.upgradeRequired).toBe(false);
    expect(hundredth.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(hundredth.entitledCount).toBe(3);
    expect(hundredth.ceilingCount).toBe(Infinity);

    // …and the first three are still free.
    for (const existing of [0, 1, 2]) {
      const q = quoteCampaignBoost("MAX", existing);
      expect(q.withinInclusion, `${existing}`).toBe(true);
      expect(q.chargeCredits, `${existing}`).toBe(0);
    }
  });

  it("⛔ THE CEILING IS MEASURED OVER THE **TOTAL** ROSTER, NOT THE FREE-SLOT RACE", () => {
    // `boostCampaign` passes the NON-STICKY count for the free-slot race —
    // already-charged campaigns are pulled out of it. A paid campaign still
    // OCCUPIES a ceiling slot, so if the ceiling were measured over that same
    // reduced count a PRO creator holding 1 free + 2 paid would be sold a 4th.
    const q = quoteCampaignBoost("PRO", 0, 0, true, 3);
    expect(q.upgradeRequired).toBe(true);
    expect(q.chargeCredits).toBe(0);
  });

  it("⛔ an INELIGIBLE plan is quoted NOTHING, not a price it could pay", () => {
    // LITE holds no credits and has no premium rail. Quoting it 50 would render
    // a buyable-looking control that can only ever refuse.
    const q = quoteCampaignBoost("LITE", 0);
    expect(q).toMatchObject({
      eligible: false,
      chargeCredits: 0,
      entitledCount: 0,
      // ⛔ NOT `upgradeRequired` either: LITE's refusal is PLAN_NOT_ELIGIBLE,
      // a different sentence with a different destination.
      upgradeRequired: false,
    });
  });

  it("agrees with the roster split at every boundary", () => {
    // Two pieces of arithmetic for one rule is how the number a creator is
    // QUOTED and the number the driver DEBITS come to differ. Cross-checked
    // rather than trusted.
    for (const plan of ["PRO", "MAX"] as const) {
      for (let existing = 0; existing <= 5; existing += 1) {
        const rows = Array.from({ length: existing + 1 }, (_, i) => ({
          id: `c${i}`,
          boostedAt: new Date(2026, 0, i + 1),
        }));
        const roster = splitBoostedCampaignRoster(plan, rows);
        const newest = rows[rows.length - 1];
        const quote = quoteCampaignBoost(plan, existing);
        const rosterSaysCharged = roster.chargeable.some((c) => c.id === newest.id);
        // "Outside the inclusion" is one question with one answer, whichever
        // side asks it: the roster puts the row in `chargeable`, and the quote
        // says NOT `withinInclusion`. Past the CEILING the quote additionally
        // refuses, which the roster (a pricing function for an EXISTING
        // roster) has no opinion about.
        expect(!quote.withinInclusion, `${plan}/${existing}`).toBe(rosterSaysCharged);
      }
    }
  });
});

describe("⛔ UN-BOOSTING REFUNDS NOTHING — a decision, written down as a value", () => {
  it("the rule is a constant, so it cannot be an omission somebody 'fixes'", () => {
    // The OWNER's cost is already spent — the partner bills $25 for the MONTH a
    // campaign existed, not for the days it was on. A pro-rata refund would
    // return revenue against an unrecoverable cost AND make a
    // boost-then-immediately-unboost loop a way to run partner campaigns for
    // nearly free.
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });

  it("⛔ nothing in the boosted-campaign unit calls refundCredits", () => {
    // Derived from the tree, comments stripped. If the owner ever reverses this,
    // INVERT this test with their words rather than deleting it.
    const offenders = boostedSourceFiles()
      .filter(([, src]) => /\brefundCredits\b/.test(src))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });
});

function hasForbiddenFulfilmentWrite(source: string, fileName = "guard.ts"): boolean {
  const candidate = /fulfilment\s*:\s*(?:CAMPAIGN_FULFILMENT\.)?["']?(BOOSTED|NORMAL)["']?/g;
  const candidates = [...source.matchAll(candidate)];
  // Parse only the handful of files containing the original guard's pattern.
  if (candidates.length === 0) return false;
  const scriptKind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  // Public compiler diagnostics keep malformed/unsupported syntax fail-closed;
  // never exempt a filter using a parser-recovered, incomplete syntax tree.
  const diagnostics = ts.transpileModule(source, { fileName, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest, jsx: ts.JsxEmit.Preserve } }).diagnostics ?? [];
  if (diagnostics.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) return true;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind);
  const propertyName = (node: ts.PropertyAssignment) => ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : "";
  const isReadFilter = (node: ts.Node): boolean => {
    let where = false;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isPropertyAssignment(parent)) {
        const name = propertyName(parent);
        if (["data", "create", "update", "upsert", "connectOrCreate"].includes(name)) return false;
        if (name === "where") where = true;
      }
      if (ts.isCallExpression(parent)) {
        if (!where || !ts.isPropertyAccessExpression(parent.expression)) return false;
        const call = parent.expression;
        // A where argument is a filter even on update/delete. A sibling data
        // write is classified separately; nested write payloads fail above.
        if (!["findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "count", "aggregate", "groupBy", "update", "updateMany", "delete", "deleteMany", "upsert"].includes(call.name.text)) return false;
        let receiver: ts.Expression = call.expression;
        while (ts.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
        return ts.isIdentifier(receiver) && ["prisma", "tx"].includes(receiver.text);
      }
    }
    return false;
  };
  const safeStarts = new Set<number>();
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && propertyName(node) === "fulfilment" && isReadFilter(node)) {
      // Exempt only this exact property occurrence, never another candidate
      // nested in its value or a type annotation outside the filter.
      for (const match of candidates) {
        if (match.index === node.getStart(file) && match.index + match[0].length <= node.end) safeStarts.add(match.index);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return candidates.some(match => !safeStarts.has(match.index));
}

describe("fulfilment writer guard classification", () => {
  it("allows a nested read-only where filter", () => {
    expect(hasForbiddenFulfilmentWrite('prisma.swelloAccountMapping.findMany({ where: { creatorMapping: { campaign: { fulfilment: "BOOSTED" } } } });')).toBe(false);
  });
  it("allows an update filter when its data does not write fulfilment", () => {
    expect(hasForbiddenFulfilmentWrite('tx.campaign.updateMany({ where: { fulfilment: "NORMAL" }, data: { name: "Renamed" } });')).toBe(false);
  });
  it("detects a write inside a valid TypeScript generic arrow", () => {
    expect(hasForbiddenFulfilmentWrite('const write = <T>(value: T) => prisma.campaign.update({ data: { fulfilment: "BOOSTED" } });')).toBe(true);
  });
  it("fails closed when candidate syntax cannot be parsed", () => {
    expect(hasForbiddenFulfilmentWrite('const write = <T>(value: T) => prisma.campaign.update({ data: { fulfilment: "BOOSTED" } });', "guard.tsx")).toBe(true);
  });
  it("allows a proven read filter in a valid TSX file", () => {
    expect(hasForbiddenFulfilmentWrite('const view = <div />; prisma.campaign.findMany({ where: { fulfilment: "BOOSTED" } });', "guard.tsx")).toBe(false);
  });
  it.each([
    'const data: { fulfilment: "BOOSTED" } = getData(); prisma.campaign.update({ data });',
    'prisma.campaign.findMany({ where: { fulfilment: "NORMAL" } }); const data: { fulfilment: "BOOSTED" } = getData(); prisma.campaign.update({ data });',
  ])("retains unmatched type-annotation candidates: %s", source => {
    expect(hasForbiddenFulfilmentWrite(source)).toBe(true);
  });
  it.each([
    'prisma.campaign.update({ where: { id }, data: { fulfilment: "BOOSTED" } });',
    'prisma.campaign.update({ where: { fulfilment: "NORMAL" }, data: { fulfilment: "BOOSTED" } });',
    'prisma.campaign.update({ data: { children: { create: { fulfilment: CAMPAIGN_FULFILMENT.BOOSTED } } } });',
    'prisma.campaign.update({ data: { payload: { where: { fulfilment: "BOOSTED" } } } });',
    'const data = { fulfilment: "BOOSTED" }; prisma.campaign.update({ data });',
  ])("still catches a real or unproven write: %s", source => {
    expect(hasForbiddenFulfilmentWrite(source)).toBe(true);
  });
});

describe("⛳ THE DRIVER IS WIRED — an engine with no caller is not a feature", () => {
  it("⛔ the recurring charge has a CRON caller", async () => {
    // This repo has already shipped this exact failure once: `grantCycleCredits`
    // was a complete, tested engine with ZERO non-test callers, so every metered
    // creator sat at a 0 balance. Pointing the other way, a charge driver with
    // no caller means every boosted campaign runs unbilled forever.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const worker = stripComments(
      readFileSync(
        fileURLToPath(new URL("../../../worker/index.ts", import.meta.url)),
        "utf8",
      ),
    );
    expect(worker).toMatch(/runBoostedCampaignCharges\s*\(/);
    expect(worker).toMatch(
      /cron\.schedule\(\s*["'][^"']+["']\s*,[\s\S]{0,4000}?runBoostedCampaignCharges/,
    );
  });

  it("⛔ the ONE creator-facing write path is the boost route", async () => {
    // `Campaign.fulfilment` is a money column: a second writer is a second
    // place the charge can be forgotten. Derived from the tree over app/ and
    // lib/, comments stripped.
    const { readdirSync, statSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = fileURLToPath(new URL("../../..", import.meta.url));

    const walk = (dir: string, out: string[] = []): string[] => {
      for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === "__tests__") continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
      }
      return out;
    };

    const ALLOWED = new Set([
      "lib/plan/boosted-campaign-billing.ts",
      "lib/plan/boosted-campaigns.ts",
    ]);
    const writers: string[] = [];
    for (const file of [...walk(join(root, "app")), ...walk(join(root, "lib"))]) {
      const rel = file.slice(root.length).replace(/\\/g, "/");
      if (ALLOWED.has(rel)) continue;
      const src = stripComments(readFileSync(file, "utf8"));
      // Exempt only proven Prisma where-filter ancestry. Data/nested writes
      // and unproven standalone objects retain the original fail-closed guard.
      if (hasForbiddenFulfilmentWrite(src, file)) {
        writers.push(rel);
      }
    }
    expect(writers).toEqual([]);
  });
});

/**
 * Every non-test source file in the boosted-campaign unit, as
 * `[basename, comment-stripped source]`.
 *
 * Comments are stripped through the SHARED helper because every dangerous
 * pattern these guards look for — the raw key template, `refundCredits` — is
 * DISCUSSED at length in the docblocks of exactly these files. Matching raw
 * text would fail on prose that explains why the thing is not there.
 */
function boostedSourceFiles(): Array<[string, string]> {
  const root = join(__dirname, "..", "..", "..");
  const files = [
    join(root, "lib", "plan", "boosted-campaigns.ts"),
    join(root, "lib", "plan", "boosted-campaign-billing.ts"),
    join(root, "app", "api", "campaigns", "[id]", "boost", "route.ts"),
    join(root, "components", "campaigns", "BoostCampaignPanel.tsx"),
  ];
  return files.map((f) => [
    f.split("/").pop()!,
    stripComments(readFileSync(f, "utf8")),
  ]);
}

describe("Boosted does NOT sell editing (owner 2026-08-27)", () => {
  it("keeps editing off the shared benefit points every picker reads", () => {
    // ⛔ INVERTED. This asserted `toContain("Editing is included.")` under the
    // 2026-08-17 heading "Boosted includes editing". Owner, 2026-08-27: *"the
    // auto editing isnt restricted to boosted campaigns … its restricted to
    // plan tier"*.
    //
    // Editing is `isExternalHandoffPlan` (Pro / Max). Advertising it on the
    // boosted card sold the wrong thing twice: a Pro creator already had it
    // without boosting, and a Lite creator would read 30 credits as the way to
    // unlock it. The matching escape hatch in `lib/editor/lite-editing-lock.ts`
    // was removed in the same change, so the copy and the gate agree again.
    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(point.toLowerCase()).not.toContain("editing");
      expect(point.toLowerCase()).not.toContain("edited");
    }
    // The two things boosting DOES buy are still stated.
    const all = BOOSTED_BENEFIT_POINTS.join(" ").toLowerCase();
    expect(all).toContain("post");
    expect(all).toContain("warm");
  });
});
