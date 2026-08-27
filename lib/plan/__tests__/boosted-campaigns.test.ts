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
  INCLUDED_BOOSTED_CAMPAIGNS,
  boostedCampaignChargeKey,
  boostedCampaignEntitlement,
  boostedCampaignUsage,
  BOOSTED_BENEFIT_POINTS,
  includedBoostedCampaigns,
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

describe("what each plan includes (owner, 2026-08-08)", () => {
  it("PRO includes 1 and MAX includes 3", () => {
    expect(INCLUDED_BOOSTED_CAMPAIGNS.PRO).toBe(1);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.MAX).toBe(3);
  });

  it("LITE and FREE include NONE", () => {
    expect(INCLUDED_BOOSTED_CAMPAIGNS.LITE).toBe(0);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.FREE).toBe(0);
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
  it("PRO and MAX get their inclusion, plus anything they buy", () => {
    expect(boostedCampaignEntitlement("PRO")).toBe(1);
    expect(boostedCampaignEntitlement("MAX")).toBe(3);
    expect(boostedCampaignEntitlement("PRO", 4)).toBe(5);
    expect(boostedCampaignEntitlement("MAX", 2)).toBe(5);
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
  });
});

describe("the trial cap (owner, 2026-08-14: \"cap it to 1 boosted for trial\")", () => {
  it("a trial-funded MAX account (creditMetered=false) is capped at 1, not 3", () => {
    expect(boostedCampaignEntitlement("MAX", 0, false)).toBe(1);
  });

  it("a trial-funded PRO account is unaffected by the cap — 1 either way", () => {
    // PRO's own inclusion is already 1, so min(1, 1) === 1: the cap never
    // LOWERS anyone below what their tier already gave them.
    expect(boostedCampaignEntitlement("PRO", 0, false)).toBe(1);
  });

  it("a genuinely paying MAX account (creditMetered=true, the default) still gets 3", () => {
    expect(boostedCampaignEntitlement("MAX")).toBe(3);
    expect(boostedCampaignEntitlement("MAX", 0, true)).toBe(3);
  });

  it("a genuinely paying PRO account is unchanged: 1", () => {
    expect(boostedCampaignEntitlement("PRO", 0, true)).toBe(1);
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
    // The two production customers, as they would look once boosted: eight
    // campaigns on a plan that includes one is $175/month of unbilled cost.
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
    expect(bundled("PRO")).toBe(25);
    expect(bundled("MAX")).toBe(75);

    // Worst case: every credit spent on editing at $0.875 (4 credits buys an
    // edit that pays a human $3.50).
    const editCostPerCredit = 350 / (priceCredits("EDIT") * CREDIT_CENTS);
    const floor = (tier: "pro" | "max", TIER: "PRO" | "MAX") =>
      MONTHLY_LIST_PRICE[tier] -
      bundled(TIER) -
      MONTHLY_CREDIT_ALLOTMENT[TIER] * editCostPerCredit;

    expect(floor("pro", "PRO")).toBe(45.25);
    expect(floor("max", "MAX")).toBe(107.75);
    expect(Math.round((floor("pro", "PRO") / MONTHLY_LIST_PRICE.pro) * 100)).toBe(30);
    expect(Math.round((floor("max", "MAX") / MONTHLY_LIST_PRICE.max) * 100)).toBe(31);
  });

  it("un-bundling PRO's campaign would move its floor by ~17 points", () => {
    // Stated as arithmetic rather than prose so "just make it an add-on" is a
    // decision somebody has to argue with a number, in either direction.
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

  it("PRO's one inclusion goes to the campaign boosted EARLIEST", () => {
    const roster = splitBoostedCampaignRoster("PRO", [
      { id: "b", boostedAt: at("2026-03-01") },
      { id: "a", boostedAt: at("2026-01-01") },
      { id: "c", boostedAt: at("2026-02-01") },
    ]);
    expect(roster.included.map((c) => c.id)).toEqual(["a"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["c", "b"]);
    expect(roster.periodCredits).toBe(2 * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
  });

  it("sorts in JS as well as taking a pre-sorted list", () => {
    // A caller that forgot the `orderBy` would otherwise charge whichever rows
    // Postgres happened to return first — a different customer's bill on every
    // run, with nothing to notice it by.
    const unsorted = splitBoostedCampaignRoster("PRO", [
      { id: "z", boostedAt: at("2026-05-01") },
      { id: "a", boostedAt: at("2026-01-01") },
    ]);
    expect(unsorted.included.map((c) => c.id)).toEqual(["a"]);
  });

  it("⛔ a NULL boostedAt sorts LAST, never first", () => {
    // "We do not know when this was boosted" must land in the PAID tier: the
    // fail-safe direction for an unknown is to charge, because guessing it was
    // first would evict a campaign whose timestamp we DO have.
    const roster = splitBoostedCampaignRoster("PRO", [
      { id: "unknown", boostedAt: null },
      { id: "known", boostedAt: at("2026-04-01") },
    ]);
    expect(roster.included.map((c) => c.id)).toEqual(["known"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["unknown"]);
  });

  it("ties break on id, so the split is TOTAL and never depends on row order", () => {
    const same = at("2026-01-01");
    const roster = splitBoostedCampaignRoster("PRO", [
      { id: "b", boostedAt: same },
      { id: "a", boostedAt: same },
    ]);
    expect(roster.included.map((c) => c.id)).toEqual(["a"]);
  });

  it("⛔ an INELIGIBLE plan has NO free slots — every boost it holds is chargeable", () => {
    const roster = splitBoostedCampaignRoster("LITE", [
      { id: "a", boostedAt: at("2026-01-01") },
    ]);
    expect(roster.entitledCount).toBe(0);
    expect(roster.included).toEqual([]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["a"]);
  });

  it("MAX's three inclusions are handed out in the same order", () => {
    const roster = splitBoostedCampaignRoster(
      "MAX",
      ["e", "d", "c", "b", "a"].map((id, i) => ({
        id,
        boostedAt: at(`2026-0${5 - i}-01`),
      })),
    );
    expect(roster.included.map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["d", "e"]);
  });
});

describe("⛳ THE QUOTE — what ONE MORE costs, before the creator confirms", () => {
  it("is FREE while the inclusion has room", () => {
    expect(quoteCampaignBoost("PRO", 0)).toMatchObject({
      eligible: true,
      withinInclusion: true,
      remainingIncluded: 1,
      chargeCredits: 0,
    });
  });

  it("⛔ says the price AND that it RECURS — the fact most likely to be missed", () => {
    const q = quoteCampaignBoost("PRO", 1);
    expect(q.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    // Same number, stated twice ON PURPOSE: the UI needs to say "50 now AND 50
    // every month after". A `recurringCredits` of 0 here would let the copy
    // quietly become a one-off.
    expect(q.recurringCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(q.withinInclusion).toBe(false);
  });

  it("⛔ an INELIGIBLE plan is quoted NOTHING, not a price it could pay", () => {
    // LITE holds no credits and has no premium rail. Quoting it 50 would render
    // a buyable-looking control that can only ever refuse.
    const q = quoteCampaignBoost("LITE", 0);
    expect(q).toMatchObject({ eligible: false, chargeCredits: 0, entitledCount: 0 });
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
        expect(quote.chargeCredits > 0, `${plan}/${existing}`).toBe(rosterSaysCharged);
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
      // A write is `fulfilment:` appearing in a Prisma `data` position. The
      // cheap, honest approximation: the token followed by a BOOSTED/NORMAL
      // value anywhere outside the two owning modules.
      if (/fulfilment\s*:\s*(?:CAMPAIGN_FULFILMENT\.)?["']?(BOOSTED|NORMAL)["']?/.test(src)) {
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
