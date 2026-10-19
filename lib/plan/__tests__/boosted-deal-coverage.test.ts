/**
 * ⛳ OWNER, 2026-10-19 (a creator asked if a lapsed Pro loses the boosted deal):
 * "naw it'll just be there but u cant post more vids unless u switch it back to
 * normal campaign". `classifyBoostedDeals` is the ONE predicate every door and
 * the daily charge sweep use for "may a new Boosted post go out on this deal?".
 */
import { describe, expect, it } from "vitest";

import {
  BOOSTED_DEAL_UNCOVERED_MESSAGE,
  boostedDealUncoveredBody,
  classifyBoostedDeals,
} from "@/lib/plan/boosted-campaigns";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";

const deal = (id: string, day: number, boostUnpaidAt: Date | null = null) => ({
  id,
  boostedAt: new Date(2026, 0, day),
  boostUnpaidAt,
});
const covered = (...args: Parameters<typeof classifyBoostedDeals>) =>
  [...classifyBoostedDeals(...args).covered].sort();

describe("classifyBoostedDeals — which boosted deals the plan covers right now", () => {
  it("LITE and FREE cover nothing, whatever was paid before", () => {
    expect(covered("LITE", [deal("a", 1)])).toEqual([]);
    expect(covered("FREE", [deal("a", 1)])).toEqual([]);
  });

  it("PRO covers its 1 included deal and paid deals inside the ceiling of 3", () => {
    expect(covered("PRO", [deal("a", 1), deal("b", 2), deal("c", 3)])).toEqual(["a", "b", "c"]);
  });

  it("⛔ PRO: a paid deal whose renewal failed is uncovered; the included one is not affected", () => {
    expect(covered("PRO", [deal("a", 1, new Date()), deal("b", 2, new Date())])).toEqual(["a"]);
  });

  it("⛔ PRO: a 4th deal (a MAX → PRO downgrade) is past the ceiling — never charged, never covered", () => {
    const r = classifyBoostedDeals("PRO", [deal("a", 1), deal("b", 2), deal("c", 3), deal("d", 4)]);
    expect([...r.covered].sort()).toEqual(["a", "b", "c"]);
    expect(r.payable.map((d) => d.id)).toEqual(["b", "c"]);
    expect(r.overCeiling.map((d) => d.id)).toEqual(["d"]);
  });

  it("MAX has no ceiling: every deal is covered unless its renewal failed", () => {
    const deals = [1, 2, 3, 4, 5].map((n) => deal(`d${n}`, n, n === 5 ? new Date() : null));
    expect(covered("MAX", deals)).toEqual(["d1", "d2", "d3", "d4"]);
  });

  it("a trial (not credit-metered) is clamped to its one boosted deal", () => {
    expect(covered("MAX", [deal("a", 1), deal("b", 2)], false)).toEqual(["a"]);
  });

  it("first boosted, first served: the oldest boost holds the included slot", () => {
    expect(covered("PRO", [deal("late", 9, new Date()), deal("early", 1, new Date())])).toEqual(["early"]);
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
