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
import { compareGroupedPosts } from "@/lib/planner/grouping";
import {
  buildFlatDropRebalancePlan,
  computeSortOrder,
  dropPlacement,
  rebalanceSortOrders,
  moveRow,
  REBALANCE_STEP,
  REBALANCE_THRESHOLD,
  INITIAL_TOP_SORT_ORDER,
  MAX_SORT_ORDER,
  MIN_SORT_ORDER,
  type SortOrderRow,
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

  it("midpoint at gap=2 flags rebalance and never produces a collision with the lower neighbour", () => {
    // Regression: at gap=2 the previous logic returned needsRebalance:false
    // even though the section had compressed to the edge of the collision
    // regime. The midpoint (101 here) is still unique vs both neighbours,
    // but the section MUST schedule a cleanup before the next drop arrives.
    const prev = { id: "p", sortOrder: 102 };
    const next = { id: "n", sortOrder: 100 };
    const { sortOrder, needsRebalance } = computeSortOrder(prev, next);
    expect(sortOrder).not.toBe(next.sortOrder);
    expect(sortOrder).not.toBe(prev.sortOrder);
    expect(sortOrder).toBeGreaterThan(next.sortOrder);
    expect(sortOrder).toBeLessThan(prev.sortOrder);
    expect(needsRebalance).toBe(true);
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

describe("cross-section drop with sentinel sortOrder=0 head row", () => {
  // Mirrors the section-rows + computeSortOrder chain that
  // PostPlannerTable.handleDragEnd uses for cross-section drops. The
  // sentinel row (sortOrder=0) must be filtered out at source so it
  // never anchors the neighbour math.
  interface FakePost {
    id: string;
    sortOrder: number;
  }
  function sectionRowsFor(rows: ReadonlyArray<FakePost>): SortOrderRow[] {
    const out: SortOrderRow[] = [];
    for (const p of rows) {
      if (typeof p.sortOrder !== "number") continue;
      if (p.sortOrder <= 0) continue; // sentinel filter
      out.push({ id: p.id, sortOrder: p.sortOrder });
    }
    out.sort((a, b) => b.sortOrder - a.sortOrder);
    return out;
  }

  it("drop into a section whose only row has sortOrder=0 places the dropped row above it (not below)", () => {
    // Destination section has one un-migrated head row at sortOrder=0.
    // Without the sentinel filter, the dropped row would get
    // 0 + REBALANCE_STEP = 10_000, which is BELOW realistic
    // epoch-seeded sortOrders. With the filter, the head is treated as
    // missing and the dropped row lands at INITIAL_TOP_SORT_ORDER, which
    // is the canonical "top of empty section" anchor.
    const destRows = sectionRowsFor([{ id: "head", sortOrder: 0 }]);
    const top = destRows[0]?.sortOrder ?? 0;
    const { sortOrder } = computeSortOrder(
      null,
      top > 0 ? { id: "__head__", sortOrder: top } : null,
    );
    expect(sortOrder).toBe(INITIAL_TOP_SORT_ORDER);
    // The dropped row's sortOrder must NOT be the sentinel's value or
    // below it — the user expects "top" to mean visually above the
    // existing row.
    expect(sortOrder).toBeGreaterThan(0);
  });

  it("section with a sentinel row AND a real row anchors on the real row only", () => {
    const destRows = sectionRowsFor([
      { id: "sentinel", sortOrder: 0 },
      { id: "real", sortOrder: 1_700_000_000 }, // epoch-second seed
    ]);
    expect(destRows.map((r) => r.id)).toEqual(["real"]);
    const top = destRows[0]?.sortOrder ?? 0;
    const { sortOrder } = computeSortOrder(
      null,
      top > 0 ? { id: "__head__", sortOrder: top } : null,
    );
    // Drop lands ABOVE the epoch-seeded real row, not anchored on the
    // sentinel.
    expect(sortOrder).toBeGreaterThan(1_700_000_000);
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

describe("dropPlacement — the row lands where dnd-kit showed it", () => {
  const ids = ["a", "b", "c", "d"];
  it("drag DOWN by one lands AFTER the row it was dropped on (was a no-op)", () => {
    const r = dropPlacement(ids, "a", "b");
    expect(r.intent).toEqual(["b", "a", "c", "d"]);
    expect(r).toMatchObject({ prevId: "b", nextId: "c", after: true });
  });
  it("drag DOWN to the bottom lands last", () => {
    expect(dropPlacement(ids, "a", "d")).toMatchObject({
      intent: ["b", "c", "d", "a"],
      prevId: "d",
      nextId: null,
    });
  });
  it("drag UP lands BEFORE the row it was dropped on", () => {
    expect(dropPlacement(ids, "d", "b")).toMatchObject({
      intent: ["a", "d", "b", "c"],
      prevId: "a",
      nextId: "b",
      after: false,
    });
    expect(dropPlacement(ids, "c", "a")).toMatchObject({ prevId: null, nextId: "a" });
  });
  it("a row from another section lands before the row it was dropped on", () => {
    expect(dropPlacement(ids, "x", "c")).toMatchObject({
      intent: ["a", "b", "x", "c", "d"],
      prevId: "b",
      nextId: "c",
    });
  });
  it("an overId that raced out of the section falls back to the tail", () => {
    expect(dropPlacement(ids, "a", "gone")).toMatchObject({
      intent: ["b", "c", "d", "a"],
      prevId: "d",
      nextId: null,
    });
  });
});

describe("buildFlatDropRebalancePlan — agrees with dropPlacement", () => {
  const row = (id: string, sortOrder: number, scheduledAt: string) => ({
    id,
    phase: "NOT_STARTED" as const,
    campaignId: "c-1",
    scheduledAt,
    sortOrder,
  });
  const order = (byId: Map<string, number>) =>
    [...byId.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);

  it("an overId that raced out lands at the TAIL, like dropPlacement (was the top)", () => {
    const live = [row("a", 3, "2026-01-01"), row("b", 2, "2026-01-01"), row("c", 1, "2026-01-01")];
    const { byId } = buildFlatDropRebalancePlan(live, "a", "gone");
    expect(order(byId)).toEqual(["b", "c", "a"]);
    expect(order(byId)).toEqual(dropPlacement(["a", "b", "c"], "a", "gone").intent);
  });

  it("re-codes the order the view shows: a deal group's order when given", () => {
    // a and b tie on rank; the deal group shows the LATER date first (b, a),
    // the flat list the earlier (a, b).
    const live = [row("a", 5, "2026-01-01"), row("b", 5, "2026-01-02"), row("c", 1, "2026-01-03")];
    const grouped = buildFlatDropRebalancePlan(live, "c", "a", false, (rows) =>
      [...rows].sort(compareGroupedPosts),
    );
    expect(order(grouped.byId)).toEqual(["b", "c", "a"]);
    const flat = buildFlatDropRebalancePlan(live, "c", "a");
    expect(order(flat.byId)).toEqual(["c", "a", "b"]);
  });
});
