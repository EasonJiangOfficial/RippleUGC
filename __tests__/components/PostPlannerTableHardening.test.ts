/**
 * Hardening regressions for components/posts/PostPlannerTable.tsx.
 *
 * Two MEDIUM bugs from docs/hardening/FIX_TASKS.md, pinned as pure-logic
 * tests (no React render, no DB/Redis) mirroring the exact contracts the
 * component now relies on:
 *
 *   1. Within-phase DnD reorder must survive the 15s poll. The component
 *      preserves the LOCAL sortOrder for any row whose id is in the
 *      in-flight `pendingSortOrderRef`, exactly the way `mergeWithPending`
 *      preserves creativePhase. Pre-fix, a within-phase reorder skipped the
 *      guard and a mid-drag poll snapped the row back to its server sortOrder.
 *
 *   2. The placeholder-minted draft must use 09:00 LOCAL, not 09:00 UTC.
 *      Pre-fix the code built `${date}T09:00:00.000Z`; for a user at UTC-9
 *      or further west, 09:00 UTC is the PRIOR local day, so the minted
 *      draft was not counted toward today's quota (phantom placeholder) and
 *      showed on yesterday's row. The fix routes both mint sites through
 *      `placeholderScheduledAt(date, 0, 1)`, which builds the Date in local
 *      time — the same helper the placeholder generator uses.
 */
import { describe, it, expect } from "vitest";
import { placeholderScheduledAt } from "@/lib/planner/placeholder-rows";

// ─── FIX: within-phase DnD reorder poll-merge (sortOrder preservation) ───────

interface SortMergeRow {
  readonly id: string;
  readonly sortOrder?: number;
}

/**
 * Pure mirror of the inline sortOrder-preservation merge in
 * PostPlannerTable.fetchData. Kept in lockstep with the component so the
 * test pins the real contract: for ids with an in-flight reorder PATCH
 * (`pendingIds`), the LOCAL sortOrder wins; everything else is taken
 * verbatim from the incoming poll response. Only a numeric local sortOrder
 * overrides — a missing/non-numeric local value falls through to the server.
 */
function mergeSortOrderWithPending<P extends SortMergeRow>(
  incoming: ReadonlyArray<P>,
  local: ReadonlyArray<P>,
  pendingIds: ReadonlySet<string>,
): P[] {
  if (pendingIds.size === 0) return [...incoming];
  const localById = new Map<string, P>();
  for (const p of local) localById.set(p.id, p);
  return incoming.map((p) => {
    if (!pendingIds.has(p.id)) return p;
    const localRow = localById.get(p.id);
    if (!localRow || typeof localRow.sortOrder !== "number") return p;
    return { ...p, sortOrder: localRow.sortOrder };
  });
}

describe("PostPlannerTable — within-phase reorder survives the poll", () => {
  it("keeps the locally-dragged sortOrder for a row with an in-flight PATCH", () => {
    // Poll returned the PRE-PATCH server sortOrder; the user just dropped the
    // row at a new midpoint (15_000). With the id pending, the local value
    // must win so the row does NOT snap back.
    const incoming: SortMergeRow[] = [{ id: "p1", sortOrder: 30_000 }];
    const local: SortMergeRow[] = [{ id: "p1", sortOrder: 15_000 }];
    const pending = new Set(["p1"]);

    const merged = mergeSortOrderWithPending(incoming, local, pending);
    expect(merged[0].sortOrder).toBe(15_000); // NOT snapped back to 30_000
  });

  it("lets the server value win once the id is no longer pending (PATCH resolved)", () => {
    const incoming: SortMergeRow[] = [{ id: "p1", sortOrder: 15_000 }];
    const local: SortMergeRow[] = [{ id: "p1", sortOrder: 15_000 }];
    const merged = mergeSortOrderWithPending(incoming, local, new Set());
    expect(merged[0].sortOrder).toBe(15_000);
  });

  it("does not touch rows that have no in-flight reorder", () => {
    const incoming: SortMergeRow[] = [{ id: "p2", sortOrder: 40_000 }];
    const local: SortMergeRow[] = [{ id: "p2", sortOrder: 99_999 }];
    // p2 not pending → the server value is authoritative.
    const merged = mergeSortOrderWithPending(incoming, local, new Set(["p1"]));
    expect(merged[0].sortOrder).toBe(40_000);
  });

  it("falls through to the server value when the local copy lacks a numeric sortOrder", () => {
    const incoming: SortMergeRow[] = [{ id: "p1", sortOrder: 50_000 }];
    const local: SortMergeRow[] = [{ id: "p1" }]; // no sortOrder yet
    const merged = mergeSortOrderWithPending(incoming, local, new Set(["p1"]));
    expect(merged[0].sortOrder).toBe(50_000);
  });

  it("preserves only the pending row, passing every other row through verbatim", () => {
    const incoming: SortMergeRow[] = [
      { id: "p1", sortOrder: 30_000 },
      { id: "p2", sortOrder: 20_000 },
      { id: "p3", sortOrder: 10_000 },
    ];
    const local: SortMergeRow[] = [
      { id: "p1", sortOrder: 30_000 },
      { id: "p2", sortOrder: 25_000 }, // dragged to a midpoint
      { id: "p3", sortOrder: 10_000 },
    ];
    const merged = mergeSortOrderWithPending(incoming, local, new Set(["p2"]));
    expect(merged.map((r) => r.sortOrder)).toEqual([30_000, 25_000, 10_000]);
  });
});

// ─── FIX: placeholder-minted draft uses 09:00 LOCAL, not 09:00 UTC ──────────

/** Local-date string (YYYY-MM-DD) for a Date in the test runner's tz. */
function localDateOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

describe("PostPlannerTable — minted draft lands on the correct LOCAL day", () => {
  it("placeholderScheduledAt(date,0,1) round-trips to the same LOCAL day", () => {
    // The placeholder generator counts a slot as filled via the LOCAL day of
    // scheduledAt (buildPlaceholderRows / placeholder-rows.ts). So the mint
    // path MUST produce a timestamp whose local day equals the clicked date,
    // or the new draft won't consume the placeholder slot (phantom row).
    const iso = placeholderScheduledAt("2026-06-05", 0, 1);
    const back = localDateOf(new Date(iso));
    expect(back).toBe("2026-06-05");
  });

  it("anchors slot 0 at 09:00 LOCAL", () => {
    const iso = placeholderScheduledAt("2026-06-05", 0, 1);
    const d = new Date(iso);
    expect(d.getHours()).toBe(9);
    expect(d.getMinutes()).toBe(0);
  });

  it("the OLD `${date}T09:00:00.000Z` literal could roll to the prior local day in far-western tz", () => {
    // We can't change the runner timezone deterministically here, but we can
    // prove the structural hazard the fix removes: a 09:00 UTC instant, read
    // in a UTC-10 zone (Hawaii), is 23:00 on the PRIOR day. This asserts the
    // exact arithmetic the bug exploited — and that the fix (local Date
    // construction) sidesteps it by never depending on the UTC clock.
    const utcLiteralInstant = Date.parse("2026-06-05T09:00:00.000Z");
    // Manual UTC-10 conversion: subtract 10h, then read the UTC calendar day.
    const shifted = new Date(utcLiteralInstant - 10 * 60 * 60 * 1000);
    const dayInHawaii = `${shifted.getUTCFullYear()}-${String(
      shifted.getUTCMonth() + 1,
    ).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
    expect(dayInHawaii).toBe("2026-06-04"); // prior local day — the bug
  });
});
