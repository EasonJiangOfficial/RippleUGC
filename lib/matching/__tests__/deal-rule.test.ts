/**
 * The exact-bucket rule shared by every matcher, the merge and the manual
 * group routes (oneBucket), and the multi-deal repair's helpers.
 */
import { describe, it, expect } from "vitest";
import {
  dealsOf,
  oneBucket,
  pickKeeperBucket,
  pickKeeperDeal,
} from "@/lib/matching/deal-rule";

describe("oneBucket", () => {
  it("no deal + no deal is one bucket; one deal is one bucket", () => {
    expect(oneBucket([null, null])).toBe(true);
    expect(oneBucket(["deal-a", "deal-a"])).toBe(true);
  });
  it("a deal + no deal is NOT one bucket", () => {
    expect(oneBucket([null, "deal-a"])).toBe(false);
    expect(oneBucket(["deal-a", null, "deal-a"])).toBe(false);
  });
  it("two different deals are NOT one bucket", () => {
    expect(oneBucket(["deal-a", "deal-b"])).toBe(false);
  });
});

describe("dealsOf (the repair's view)", () => {
  it("ignores no deal", () => {
    expect([...dealsOf(["deal-a", null, "deal-a"])]).toEqual(["deal-a"]);
  });
});

describe("pickKeeperBucket", () => {
  const m = (entries: [string | null, number][]) =>
    new Map(entries.map(([k, n]) => [k, Array(n).fill(0)]));

  it("keeps the bucket with the most posts", () => {
    expect(pickKeeperBucket(m([["deal-a", 1], [null, 2]]))).toBeNull();
    expect(pickKeeperBucket(m([[null, 1], ["deal-a", 2]]))).toBe("deal-a");
  });
  it("on a tie a deal beats no deal, whatever the order", () => {
    expect(pickKeeperBucket(m([[null, 2], ["deal-a", 2]]))).toBe("deal-a");
    expect(pickKeeperBucket(m([["deal-a", 2], [null, 2]]))).toBe("deal-a");
  });
  it("on a deal-vs-deal tie the smaller campaignId wins, whatever the order", () => {
    expect(pickKeeperBucket(m([["deal-b", 1], ["deal-a", 1]]))).toBe("deal-a");
    expect(pickKeeperBucket(m([["deal-a", 1], ["deal-b", 1]]))).toBe("deal-a");
  });
  it("returns undefined for no buckets", () => {
    expect(pickKeeperBucket(new Map())).toBeUndefined();
  });
});

describe("pickKeeperDeal (the repair)", () => {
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
