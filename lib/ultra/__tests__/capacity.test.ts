import { describe, it, expect } from "vitest";
import {
  computeVaCapacityRemaining,
  countAssignmentsByVa,
} from "@/lib/ultra/capacity";

describe("countAssignmentsByVa", () => {
  it("groups rows by vaUserId", () => {
    const map = countAssignmentsByVa([
      { vaUserId: "va-1" },
      { vaUserId: "va-1" },
      { vaUserId: "va-2" },
    ]);
    expect(map.get("va-1")).toBe(2);
    expect(map.get("va-2")).toBe(1);
  });
});

describe("computeVaCapacityRemaining", () => {
  it("sums remaining slots across all VAs including zero-assignment VAs", () => {
    const remaining = computeVaCapacityRemaining(
      ["va-1", "va-2", "va-3"],
      new Map([
        ["va-1", 2],
        ["va-2", 0],
        ["va-3", 3],
      ]),
      3,
    );
    expect(remaining).toBe(4); // 1 + 3 + 0
  });

  it("counts full cap for a VA with no assignments", () => {
    const remaining = computeVaCapacityRemaining(["va-new"], new Map(), 3);
    expect(remaining).toBe(3);
  });

  it("uses each VA's own cap from maxByVa, falling back to maxPerVa when absent", () => {
    const remaining = computeVaCapacityRemaining(
      ["va-1", "va-2", "va-3"],
      new Map([
        ["va-1", 2],
        ["va-2", 0],
        ["va-3", 3],
      ]),
      3,
      // va-1 raised to 5, va-3 lowered to 3; va-2 has no override → default 3.
      new Map([
        ["va-1", 5],
        ["va-3", 3],
      ]),
    );
    // (5-2) + (3-0) + (3-3) = 3 + 3 + 0
    expect(remaining).toBe(6);
  });

  it("never returns negative slots when a VA holds more than a since-lowered cap", () => {
    const remaining = computeVaCapacityRemaining(
      ["va-1"],
      new Map([["va-1", 3]]),
      3,
      new Map([["va-1", 2]]), // cap lowered to 2 but VA still holds 3
    );
    expect(remaining).toBe(0);
  });
});
