/**
 * ⛳ OWNER, 2026-10-19 (a creator asked if a lapsed Pro loses the boosted deal):
 * "naw it'll just be there but u cant post more vids unless u switch it back to
 * normal campaign". `classifyBoostedDeals` is the ONE predicate every door and
 * the daily charge sweep use for "may a new Boosted post go out on this deal?".
 */
import { describe, expect, it } from "vitest";

import {
  BOOSTED_DEAL_UNCOVERED_MESSAGE,
  BOOSTED_DEAL_UNPAID_MESSAGE,
  boostedDealUncoveredBody,
  boostedDealUncoveredMessage,
  classifyBoostedDeals,
} from "@/lib/plan/boosted-campaigns";
import { boostedCoveragePlan } from "@/lib/plan/boosted-coverage";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";

const deal = (id: string, day: number, boostUnpaidAt: Date | null = null) => ({
  id,
  boostedAt: new Date(2026, 0, day),
  boostUnpaidAt,
});
const paid = (...ids: string[]) => new Set(ids);
const covered = (...args: Parameters<typeof classifyBoostedDeals>) =>
  [...classifyBoostedDeals(...args).covered].sort();

describe("classifyBoostedDeals — which boosted deals the plan covers right now", () => {
  it("LITE and FREE cover nothing, whatever was paid before", () => {
    expect(covered("LITE", [deal("a", 1)])).toEqual([]);
    expect(covered("FREE", [deal("a", 1)])).toEqual([]);
  });

  it("PRO covers its 1 included deal and PAID deals inside the ceiling of 3", () => {
    expect(covered("PRO", [deal("a", 1), deal("b", 2), deal("c", 3)], true, paid("b", "c"))).toEqual(["a", "b", "c"]);
  });

  it("⛔ PRO: a paid deal whose renewal failed is uncovered (reason: unpaid); the included one is not affected", () => {
    const r = classifyBoostedDeals("PRO", [deal("a", 1, new Date()), deal("b", 2, new Date())], true, paid("b"));
    expect([...r.covered]).toEqual(["a"]);
    expect([...r.unpaid]).toEqual(["b"]);
  });

  it("⛔ F8: a deal that moved into the paid band without a charge (MAX → PRO with 3) waits for its charge", () => {
    // RED BEFORE: covered [a, b, c] — b and c posted free until the 03:20 sweep, or for as long as it deferred.
    const r = classifyBoostedDeals("PRO", [deal("a", 1), deal("b", 2), deal("c", 3)]);
    expect([...r.covered]).toEqual(["a"]);
    expect([...r.unpaid].sort()).toEqual(["b", "c"]);
    // The sweep still charges them (the 2026-08 billing model); once charged they are covered.
    expect(r.payable.map((d) => d.id)).toEqual(["b", "c"]);
  });

  it("a full admin is never charged, so a paid-band deal of theirs needs no charge", () => {
    expect(covered("MAX", [1, 2, 3, 4].map((n) => deal(`d${n}`, n)), true, undefined, true)).toEqual(["d1", "d2", "d3", "d4"]);
  });

  it("⛔ PRO: a 4th deal (a MAX → PRO downgrade) is past the ceiling — never charged, never covered", () => {
    const r = classifyBoostedDeals("PRO", [deal("a", 1), deal("b", 2), deal("c", 3), deal("d", 4)], true, paid("b", "c"));
    expect([...r.covered].sort()).toEqual(["a", "b", "c"]);
    expect(r.payable.map((d) => d.id)).toEqual(["b", "c"]);
    expect(r.overCeiling.map((d) => d.id)).toEqual(["d"]);
    expect(r.unpaid.has("d")).toBe(false); // the plan reason, not a payment one
  });

  it("⛔ F2: MAX → PRO, the deal ALREADY paid this streak keeps a paid slot; older never-paid deals do not take it", () => {
    // RED BEFORE: covered [a, b, c], payable [b, c], over [d] — the paid deal d was stranded.
    const r = classifyBoostedDeals("PRO", [deal("a", 1), deal("b", 2), deal("c", 3), deal("d", 4)], true, paid("d"));
    expect(r.payable.map((x) => x.id)).toEqual(["d", "b"]);
    expect(r.overCeiling.map((x) => x.id)).toEqual(["c"]);
    expect([...r.covered].sort()).toEqual(["a", "d"]);
  });

  it("MAX has no ceiling: every paid deal is covered unless its renewal failed", () => {
    const deals = [1, 2, 3, 4, 5].map((n) => deal(`d${n}`, n, n === 5 ? new Date() : null));
    expect(covered("MAX", deals, true, paid("d4", "d5"))).toEqual(["d1", "d2", "d3", "d4"]);
  });

  it("a trial (not credit-metered) is clamped to its one boosted deal", () => {
    expect(covered("MAX", [deal("a", 1), deal("b", 2)], false)).toEqual(["a"]);
  });

  it("first boosted, first served: the oldest boost holds the included slot", () => {
    expect(covered("PRO", [deal("late", 9, new Date()), deal("early", 1, new Date())])).toEqual(["early"]);
  });
});

describe("boostedCoveragePlan — the trial cap reaches every door (F7)", () => {
  const now = new Date("2026-10-19T12:00:00Z");
  it("a creator-rollout trial user is trial-capped, as the boost route caps them", () => {
    // RED BEFORE: only trialEndsAt/stripeSubscriptionId reached isTrialFunded, so the
    // rollout branch never ran and this user read as credit-metered (full MAX coverage).
    const user = {
      plan: "LITE",
      creatorTrialAcceptedAt: new Date("2026-10-18T12:00:00Z"),
      creatorTrialCompletedAt: null,
      creatorTrialGrantedAt: new Date("2026-10-18T12:00:00Z"),
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      scheduledPosts: [],
      adminRole: null,
    };
    const { plan, creditMetered } = boostedCoveragePlan(user as never, now);
    expect(plan).toBe("MAX");
    expect(creditMetered).toBe(false);
  });
});

describe("the unpaid renewal has its own sentence and its own way out (F3)", () => {
  it("names the monthly charge and the top-up, never the upgrade", () => {
    expect(BOOSTED_DEAL_UNPAID_MESSAGE).toMatch(/monthly charge of 30 credits/);
    expect(BOOSTED_DEAL_UNPAID_MESSAGE).toMatch(/Top up your credits/);
    expect(BOOSTED_DEAL_UNPAID_MESSAGE).toMatch(/switch it to normal posting/);
    expect(BOOSTED_DEAL_UNPAID_MESSAGE).not.toMatch(/upgrade|premium/i);
    expect(boostedDealUncoveredMessage("UNPAID")).toBe(BOOSTED_DEAL_UNPAID_MESSAGE);
    expect(boostedDealUncoveredMessage("PLAN")).toBe(BOOSTED_DEAL_UNCOVERED_MESSAGE);
    expect(boostedDealUncoveredMessage(null)).toBe(BOOSTED_DEAL_UNCOVERED_MESSAGE);
  });

  it("the 403 body for an unpaid deal carries a top-up, not the upgrade flag", () => {
    expect(boostedDealUncoveredBody("c1", "UNPAID")).toEqual({
      error: BOOSTED_DEAL_UNPAID_MESSAGE,
      code: "BOOSTED_DEAL_UNPAID",
      campaignId: "c1",
      topUpHref: "/credits",
      switchToNormalHref: "/campaigns/c1",
    });
    expect(swelloRefusalCopy("BOOSTED_DEAL_UNPAID")).toBe(BOOSTED_DEAL_UNPAID_MESSAGE);
  });
});

describe("one sentence, both ways out, at every door", () => {
  it("names the switch to normal posting and the upgrade, in the owner's vocabulary", () => {
    expect(BOOSTED_DEAL_UNCOVERED_MESSAGE).toMatch(/Switch it to normal posting/);
    expect(BOOSTED_DEAL_UNCOVERED_MESSAGE).toMatch(/upgrade/);
    expect(BOOSTED_DEAL_UNCOVERED_MESSAGE).toMatch(/UGC deal/);
    expect(BOOSTED_DEAL_UNCOVERED_MESSAGE).not.toMatch(/premium|boosted campaign|partner rail/i);
  });

  it("the Swello send refusal (PLAN_INELIGIBLE) reads the same sentence", () => {
    // RED BEFORE 2026-10-19: "Your plan does not include Boosted posting.
    // Upgrade to schedule this post." — upgrade only, no switch.
    expect(swelloRefusalCopy("PLAN_INELIGIBLE")).toBe(BOOSTED_DEAL_UNCOVERED_MESSAGE);
  });

  it("the 403 body carries the upgrade flag and the deal page for the switch", () => {
    expect(boostedDealUncoveredBody("c1")).toEqual({
      error: BOOSTED_DEAL_UNCOVERED_MESSAGE,
      code: "BOOSTED_DEAL_UNCOVERED",
      upgradeRequired: true,
      campaignId: "c1",
      switchToNormalHref: "/campaigns/c1",
    });
  });
});
