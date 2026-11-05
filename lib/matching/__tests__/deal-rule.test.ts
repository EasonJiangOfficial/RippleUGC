/**
 * The one-deal rule shared by every matcher, the merge, the multi-deal repair
 * and the manual group routes: never two DIFFERENT deals; no deal fits any.
 */
import { describe, it, expect } from "vitest";
import { dealsOf, fitsOneDeal, pickKeeperDeal } from "@/lib/matching/deal-rule";

describe("fitsOneDeal", () => {
  it("no deal fits with no deal, and with any one deal", () => {
    expect(fitsOneDeal([null, null])).toBe(true);
    expect(fitsOneDeal([null, "deal-a"])).toBe(true);
    expect(fitsOneDeal(["deal-a", null, "deal-a"])).toBe(true);
  });
  it("two DIFFERENT deals never fit, whatever the no-deal members", () => {
    expect(fitsOneDeal(["deal-a", "deal-b"])).toBe(false);
    expect(fitsOneDeal(["deal-a", null, "deal-b"])).toBe(false);
  });
  it("dealsOf ignores no deal", () => {
    expect([...dealsOf(["deal-a", null, "deal-a"])]).toEqual(["deal-a"]);
  });
});

describe("pickKeeperDeal", () => {
  const m = (entries: [string, number][]) =>
    new Map(entries.map(([k, n]) => [k, Array(n).fill(0)]));

  it("keeps the deal with the most posts", () => {
    expect(pickKeeperDeal(m([["deal-a", 1], ["deal-b", 2]]))).toBe("deal-b");
  });
  it("on a tie the smaller campaignId wins, whatever the order", () => {
    expect(pickKeeperDeal(m([["deal-b", 1], ["deal-a", 1]]))).toBe("deal-a");
    expect(pickKeeperDeal(m([["deal-a", 1], ["deal-b", 1]]))).toBe("deal-a");
  });
  it("returns undefined for no deals", () => {
    expect(pickKeeperDeal(new Map())).toBeUndefined();
  });
});
