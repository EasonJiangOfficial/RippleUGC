/**
 * Tests for lib/planner/sort-order.ts — fractional-indexing math for
 * the planner's drag-and-drop reorder (FIX 4).
 *
 * The helper is pure — no I/O — so every branch is covered with simple
 * input/output assertions. Edge cases covered:
 *   - Empty section drop (both neighbours null).
 *   - Top drop (prev=null).
 *   - Bottom drop (next=null).
 *   - Midpoint between neighbours.
 *   - Tight gap triggers needsRebalance.
 *   - Sentinel clamps (MIN/MAX) protect from underflow/overflow.
 *   - moveRow preserves immutability and handles out-of-bound indices.
 *   - rebalanceSortOrders produces strictly ascending DESC-sort order.
 */
import { describe, it, expect } from "vitest";
import {
  computeNewRowSortOrder,
  computeSortOrder,
  rebalanceSortOrders,
  moveRow,
  REBALANCE_STEP,
  REBALANCE_THRESHOLD,
  INITIAL_TOP_SORT_ORDER,
  MAX_SORT_ORDER,
  MIN_SORT_ORDER,
} from "@/lib/planner/sort-order";

describe("computeSortOrder", () => {
  it("empty section → INITIAL_TOP_SORT_ORDER", () => {
    const { sortOrder, needsRebalance } = computeSortOrder(null, null);
    expect(sortOrder).toBe(INITIAL_TOP_SORT_ORDER);
    expect(needsRebalance).toBe(false);
  });

  it("drop at top adds REBALANCE_STEP above the current head", () => {
    const { sortOrder, needsRebalance } = computeSortOrder(null, {
      id: "head",
      sortOrder: 50_000,
    });
    expect(sortOrder).toBe(50_000 + REBALANCE_STEP);
    expect(needsRebalance).toBe(false);
  });

  it("drop at top clamps to MAX_SORT_ORDER (overflow guard)", () => {
    const { sortOrder, needsRebalance } = computeSortOrder(null, {
      id: "head",
      sortOrder: MAX_SORT_ORDER,
    });
    expect(sortOrder).toBe(MAX_SORT_ORDER);
    expect(needsRebalance).toBe(true);
  });

  it("drop at bottom subtracts REBALANCE_STEP below the tail", () => {
    const { sortOrder, needsRebalance } = computeSortOrder(
      { id: "tail", sortOrder: 100_000 },
      null,
    );
    expect(sortOrder).toBe(100_000 - REBALANCE_STEP);
    expect(needsRebalance).toBe(false);
  });

  it("drop at bottom clamps to MIN_SORT_ORDER (underflow guard)", () => {
    const { sortOrder, needsRebalance } = computeSortOrder(
      { id: "tail", sortOrder: 1 },
      null,
    );
    expect(sortOrder).toBe(MIN_SORT_ORDER);
    expect(needsRebalance).toBe(true);
  });

  it("midpoint between neighbours (well-separated) → no rebalance", () => {
    // DESC sort: prev=200, next=100 → midpoint 150
    const { sortOrder, needsRebalance } = computeSortOrder(
      { id: "p", sortOrder: 200 },
      { id: "n", sortOrder: 100 },
    );
    expect(sortOrder).toBe(150);
    expect(needsRebalance).toBe(false);
  });

  it("tight midpoint (gap < REBALANCE_THRESHOLD) flags rebalance", () => {
    // gap = 1 → no integer strictly between 100 and 101. Helper
    // returns SOME valid value AND signals needsRebalance so the
    // caller schedules a follow-up batch rebalance.
    const { sortOrder, needsRebalance } = computeSortOrder(
      { id: "p", sortOrder: 101 },
      { id: "n", sortOrder: 100 },
    );
    expect(sortOrder).toBeGreaterThanOrEqual(100);
    expect(sortOrder).toBeLessThanOrEqual(101);
    expect(needsRebalance).toBe(true);
    expect(101 - 100).toBeLessThan(REBALANCE_THRESHOLD);
  });

  it("zero gap (a === b, duplicates already exist) still signals rebalance", () => {
    // Codex P1.3: a section with collided sortOrders should not let
    // the helper silently pick yet another duplicate; the caller MUST
    // be told to rebalance.
    const { sortOrder, needsRebalance } = computeSortOrder(
      { id: "p", sortOrder: 100 },
      { id: "n", sortOrder: 100 },
    );
    expect(sortOrder).toBe(100);
    expect(needsRebalance).toBe(true);
  });

  it("handles misordered prev/next without dropping below next", () => {
    // Pathological input where the caller swapped prev/next — the
    // helper still picks something between them.
    const { sortOrder } = computeSortOrder(
      { id: "p", sortOrder: 50 },
      { id: "n", sortOrder: 150 },
    );
    expect(sortOrder).toBeGreaterThanOrEqual(50);
    expect(sortOrder).toBeLessThanOrEqual(150);
  });
});

describe("rebalanceSortOrders", () => {
  it("empty input → empty output", () => {
    expect(rebalanceSortOrders([])).toEqual([]);
  });

  it("single item → single output with step value", () => {
    const out = rebalanceSortOrders([{ id: "a", sortOrder: 999 }]);
    expect(out).toEqual([{ id: "a", sortOrder: REBALANCE_STEP }]);
  });

  it("produces strictly descending integers (DESC render order)", () => {
    const rows = ["a", "b", "c", "d"].map((id) => ({ id, sortOrder: 0 }));
    const out = rebalanceSortOrders(rows);
    expect(out).toHaveLength(4);
    // First row (top of DESC) has the largest sortOrder
    expect(out[0].sortOrder).toBe(4 * REBALANCE_STEP);
    expect(out[3].sortOrder).toBe(1 * REBALANCE_STEP);
    // Strictly descending
    for (let i = 1; i < out.length; i++) {
      expect(out[i].sortOrder).toBeLessThan(out[i - 1].sortOrder);
    }
  });

  it("preserves input order (id sequence)", () => {
    const rows = [
      { id: "first", sortOrder: 1 },
      { id: "second", sortOrder: 2 },
      { id: "third", sortOrder: 3 },
    ];
    const out = rebalanceSortOrders(rows);
    expect(out.map((r) => r.id)).toEqual(["first", "second", "third"]);
  });

  it("all output sortOrders fit under MAX_SORT_ORDER for typical sections", () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      id: `r${i}`,
      sortOrder: 0,
    }));
    const out = rebalanceSortOrders(rows);
    for (const r of out) {
      expect(r.sortOrder).toBeLessThanOrEqual(MAX_SORT_ORDER);
      expect(r.sortOrder).toBeGreaterThanOrEqual(MIN_SORT_ORDER);
    }
  });
});

describe("moveRow", () => {
  const base = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

  it("does not mutate the input", () => {
    const snapshot = base.map((r) => ({ ...r }));
    moveRow(base, 0, 2);
    expect(base).toEqual(snapshot);
  });

  it("moves an item forward", () => {
    const out = moveRow(base, 0, 2);
    expect(out.map((r) => r.id)).toEqual(["b", "c", "a", "d"]);
  });

  it("moves an item backward", () => {
    const out = moveRow(base, 3, 1);
    expect(out.map((r) => r.id)).toEqual(["a", "d", "b", "c"]);
  });

  it("returns a copy when from === to", () => {
    const out = moveRow(base, 1, 1);
    expect(out.map((r) => r.id)).toEqual(base.map((r) => r.id));
    expect(out).not.toBe(base);
  });

  it("returns a copy for out-of-bound indices", () => {
    expect(moveRow(base, -1, 0).map((r) => r.id)).toEqual(
      base.map((r) => r.id),
    );
    expect(moveRow(base, 0, 99).map((r) => r.id)).toEqual(
      base.map((r) => r.id),
    );
  });
});

describe("computeNewRowSortOrder — fresh-row create path (codex audit P1)", () => {
  it("empty section (null) → INITIAL_TOP_SORT_ORDER, no rebalance", () => {
    const { sortOrder, needsRebalance } = computeNewRowSortOrder(null);
    expect(sortOrder).toBe(INITIAL_TOP_SORT_ORDER);
    expect(needsRebalance).toBe(false);
  });

  it("non-empty section steps above the current max", () => {
    const { sortOrder, needsRebalance } = computeNewRowSortOrder(123_456);
    expect(sortOrder).toBe(123_456 + REBALANCE_STEP);
    expect(needsRebalance).toBe(false);
  });

  it("backfilled epoch-seconds (~1.7e9) still fits with one STEP of headroom", () => {
    const epoch = 1_750_000_000;
    const { sortOrder, needsRebalance } = computeNewRowSortOrder(epoch);
    expect(sortOrder).toBe(epoch + REBALANCE_STEP);
    expect(sortOrder).toBeLessThan(MAX_SORT_ORDER);
    expect(needsRebalance).toBe(false);
  });

  it("at the MAX ceiling → clamps and trips needsRebalance", () => {
    const { sortOrder, needsRebalance } = computeNewRowSortOrder(
      MAX_SORT_ORDER - 1,
    );
    expect(sortOrder).toBe(MAX_SORT_ORDER);
    expect(needsRebalance).toBe(true);
  });

  it("non-finite input (NaN, Infinity) falls back to INITIAL_TOP", () => {
    expect(computeNewRowSortOrder(Number.NaN).sortOrder).toBe(
      INITIAL_TOP_SORT_ORDER,
    );
    expect(computeNewRowSortOrder(Number.POSITIVE_INFINITY).sortOrder).toBe(
      INITIAL_TOP_SORT_ORDER,
    );
  });

  it("currentMax below MIN_SORT_ORDER is clamped before stepping", () => {
    // Defends against a corrupt/0 legacy row sneaking past the migration.
    const { sortOrder } = computeNewRowSortOrder(-5);
    expect(sortOrder).toBe(MIN_SORT_ORDER + REBALANCE_STEP);
  });

  it("fractional input is floored", () => {
    expect(computeNewRowSortOrder(100.9).sortOrder).toBe(100 + REBALANCE_STEP);
  });
});

