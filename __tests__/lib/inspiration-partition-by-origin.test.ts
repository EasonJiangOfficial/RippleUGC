/**
 * Edge-case tests for inspiration origin partitioning (#190).
 * Pure helpers — no DB, no React.
 */
import { describe, it, expect } from "vitest";
import {
  isManualInspirationOrigin,
  partitionInspirationSourcesByOrigin,
  visibleAccountSlice,
  hiddenAccountCount,
} from "@/lib/inspiration/partition-by-origin";

describe("isManualInspirationOrigin", () => {
  it("returns true only for explicit MANUAL", () => {
    expect(isManualInspirationOrigin("MANUAL")).toBe(true);
  });

  it("treats CAMPAIGN, null, undefined, and garbage as non-manual", () => {
    expect(isManualInspirationOrigin("CAMPAIGN")).toBe(false);
    expect(isManualInspirationOrigin(null)).toBe(false);
    expect(isManualInspirationOrigin(undefined)).toBe(false);
    // @ts-expect-error runtime guard
    expect(isManualInspirationOrigin("manual")).toBe(false);
  });
});

describe("partitionInspirationSourcesByOrigin", () => {
  it("splits mixed origins and preserves order within each bucket", () => {
    const sources = [
      { id: "a", origin: "MANUAL" as const },
      { id: "b", origin: "CAMPAIGN" as const },
      { id: "c" },
      { id: "d", origin: "MANUAL" as const },
    ];
    const { manual, campaign } = partitionInspirationSourcesByOrigin(sources);
    expect(manual.map((s) => s.id)).toEqual(["a", "d"]);
    expect(campaign.map((s) => s.id)).toEqual(["b", "c"]);
  });

  it("returns empty buckets for empty input", () => {
    const { manual, campaign } = partitionInspirationSourcesByOrigin([]);
    expect(manual).toEqual([]);
    expect(campaign).toEqual([]);
  });

  it("puts every row in campaign when none are MANUAL (legacy API)", () => {
    const sources = [{ id: "1" }, { id: "2", origin: "CAMPAIGN" as const }];
    const { manual, campaign } = partitionInspirationSourcesByOrigin(sources);
    expect(manual).toHaveLength(0);
    expect(campaign).toHaveLength(2);
  });

  it("does not mutate the input array", () => {
    const sources = [{ id: "x", origin: "MANUAL" as const }];
    const copy = [...sources];
    partitionInspirationSourcesByOrigin(sources);
    expect(sources).toEqual(copy);
  });
});

describe("visibleAccountSlice", () => {
  const items = ["a", "b", "c", "d", "e", "f", "g"];

  it("returns first N when collapsed", () => {
    expect(visibleAccountSlice(items, false, 5)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("returns all when expanded", () => {
    expect(visibleAccountSlice(items, true, 5)).toEqual(items);
  });

  it("returns all when list is shorter than limit", () => {
    expect(visibleAccountSlice(["a", "b"], false, 5)).toEqual(["a", "b"]);
  });

  it("handles empty list", () => {
    expect(visibleAccountSlice([], false, 5)).toEqual([]);
  });
});

describe("hiddenAccountCount", () => {
  it("never returns negative", () => {
    expect(hiddenAccountCount(3, 5)).toBe(0);
    expect(hiddenAccountCount(0, 5)).toBe(0);
  });

  it("counts overflow correctly at boundary", () => {
    expect(hiddenAccountCount(5, 5)).toBe(0);
    expect(hiddenAccountCount(6, 5)).toBe(1);
    expect(hiddenAccountCount(12, 5)).toBe(7);
  });
});
