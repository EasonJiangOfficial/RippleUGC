/**
 * The reconcile script is dry-run-by-default and un-run here; what is tested
 * is the PLAN, because every risk lives in it — this script DELETES rows and
 * can move creator money.
 *
 * The three refusals are the whole point:
 *   - a twin nominated by two phantoms is ambiguous (7 in production);
 *   - a twin that already carries a target link would be overwritten on a
 *     UNIQUE column;
 *   - a phantom that pays money at 0 views is $513 across 24 TikTok rows, and
 *     must never leave without an explicit flag.
 */
import { describe, it, expect } from "vitest";
import {
  planReconciliation,
  phantomPayoutDollars,
  type DuplicatePairRow,
} from "@/scripts/reconcile-phantom-duplicate-posts";

function pair(overrides: Partial<DuplicatePairRow> = {}): DuplicatePairRow {
  return {
    stuckId: "phantom-1",
    stuckPlatformPostId: "v_pub_file~v2-1.767489",
    stuckTargetId: "target-1",
    stuckPayPerVideo: 20,
    stuckBasePayMinViews: 1000,
    stuckManualOverride: null,
    twinId: "twin-1",
    twinPlatformPostId: "7677475666245340424",
    twinTargetId: null,
    twinViewCount: 1451,
    platform: "TIKTOK",
    ...overrides,
  };
}

describe("phantomPayoutDollars", () => {
  it("is zero while a view gate is in the way — a phantom has no views", () => {
    expect(phantomPayoutDollars(pair({ stuckBasePayMinViews: 1000 }))).toBe(0);
    expect(phantomPayoutDollars(pair({ stuckBasePayMinViews: 25 }))).toBe(0);
  });

  it("is the full base pay when the gate is 0 — the 24 production rows", () => {
    expect(phantomPayoutDollars(pair({ stuckBasePayMinViews: 0 }))).toBe(20);
  });

  it("a manual override is the truth for finances and wins over the gate", () => {
    expect(
      phantomPayoutDollars(
        pair({ stuckBasePayMinViews: 1000, stuckManualOverride: 42 }),
      ),
    ).toBe(42);
  });
});

describe("planReconciliation", () => {
  it("retires an ordinary gated pair and moves no money", () => {
    const plan = planReconciliation([pair()]);
    expect(plan.retire.map((p) => p.stuckId)).toEqual(["phantom-1"]);
    expect(plan.skipped).toEqual([]);
    expect(plan.dollarsRemoved).toBe(0);
  });

  it("refuses both phantoms when they nominate the SAME twin", () => {
    const plan = planReconciliation([
      pair({ stuckId: "a" }),
      pair({ stuckId: "b" }),
    ]);
    expect(plan.retire).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual([
      "twin-claimed-twice",
      "twin-claimed-twice",
    ]);
  });

  it("refuses a twin that already carries its own target link", () => {
    const plan = planReconciliation([pair({ twinTargetId: "target-other" })]);
    expect(plan.retire).toEqual([]);
    expect(plan.skipped[0].reason).toBe("twin-already-linked");
  });

  it("allows the pair when the twin already holds the SAME target link", () => {
    const plan = planReconciliation([
      pair({ twinTargetId: "target-1", stuckTargetId: "target-1" }),
    ]);
    expect(plan.retire).toHaveLength(1);
  });

  it("REFUSES a paying phantom by default, and counts the dollars when forced", () => {
    const rows = [pair({ stuckBasePayMinViews: 0, stuckPayPerVideo: 16.6 })];

    const guarded = planReconciliation(rows);
    expect(guarded.retire).toEqual([]);
    expect(guarded.skipped[0].reason).toBe("phantom-is-paying");
    expect(guarded.dollarsRemoved).toBe(0);

    const forced = planReconciliation(rows, { includePaying: true });
    expect(forced.retire).toHaveLength(1);
    expect(forced.dollarsRemoved).toBeCloseTo(16.6, 5);
  });

  it("--include-paying never relaxes the two ambiguity refusals", () => {
    const plan = planReconciliation(
      [
        pair({ stuckId: "a", stuckBasePayMinViews: 0 }),
        pair({ stuckId: "b", stuckBasePayMinViews: 0 }),
        pair({
          stuckId: "c",
          twinId: "twin-2",
          twinTargetId: "target-other",
          stuckBasePayMinViews: 0,
        }),
      ],
      { includePaying: true },
    );
    expect(plan.retire).toEqual([]);
    expect(plan.dollarsRemoved).toBe(0);
    expect(new Set(plan.skipped.map((s) => s.reason))).toEqual(
      new Set(["twin-claimed-twice", "twin-already-linked"]),
    );
  });
});
