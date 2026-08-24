import { describe, it, expect, afterEach } from "vitest";
import {
  sortPostsForMode,
  readPlannerSortMode,
  writePlannerSortMode,
  isPlannerSortMode,
  PLANNER_SORT_LABELS,
  DEFAULT_PLANNER_SORT_MODE,
} from "@/lib/planner/post-sort";

const a = { id: "a", scheduledAt: "2026-06-01T10:00:00Z", sortOrder: 10 };
const b = { id: "b", scheduledAt: "2026-06-03T10:00:00Z", sortOrder: 30 };
const c = { id: "c", scheduledAt: "2026-06-02T10:00:00Z", sortOrder: 20 };
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe("sortPostsForMode", () => {
  it("recent → newest scheduledAt first", () => {
    expect(ids(sortPostsForMode([a, b, c], "recent"))).toEqual(["b", "c", "a"]);
  });

  it("earliest → oldest scheduledAt first", () => {
    expect(ids(sortPostsForMode([a, b, c], "earliest"))).toEqual(["a", "c", "b"]);
  });

  it("custom → sortOrder DESC", () => {
    // shuffled input — sortOrder DESC is b(30) c(20) a(10) regardless of input order
    expect(ids(sortPostsForMode([a, c, b], "custom"))).toEqual(["b", "c", "a"]);
  });

  it("custom tiebreaks equal sortOrder by scheduledAt ASC", () => {
    const x = { id: "x", scheduledAt: "2026-06-05T00:00:00Z", sortOrder: 5 };
    const y = { id: "y", scheduledAt: "2026-06-04T00:00:00Z", sortOrder: 5 };
    expect(ids(sortPostsForMode([x, y], "custom"))).toEqual(["y", "x"]);
  });

  it("does NOT mutate the input array", () => {
    const input = [a, b, c];
    const snapshot = ids(input);
    sortPostsForMode(input, "recent");
    expect(ids(input)).toEqual(snapshot);
  });

  it("pushes rows with missing/invalid scheduledAt to the END in BOTH date directions", () => {
    const missing = { id: "m", scheduledAt: null, sortOrder: 0 };
    const bad = { id: "z", scheduledAt: "not-a-date", sortOrder: 0 };
    // null/invalid never jump to the front when the direction flips
    expect(ids(sortPostsForMode([missing, a, bad], "recent"))).toEqual(["a", "m", "z"]);
    expect(ids(sortPostsForMode([missing, a, bad], "earliest"))).toEqual(["a", "m", "z"]);
  });

  it("keeps equal scheduledAt stable (preserves incoming order)", () => {
    const a1 = { id: "a1", scheduledAt: "2026-06-01T10:00:00Z" };
    const a2 = { id: "a2", scheduledAt: "2026-06-01T10:00:00Z" };
    expect(ids(sortPostsForMode([a1, a2], "recent"))).toEqual(["a1", "a2"]);
    expect(ids(sortPostsForMode([a2, a1], "earliest"))).toEqual(["a2", "a1"]);
  });

  it("handles an empty array", () => {
    expect(sortPostsForMode([], "recent")).toEqual([]);
    expect(sortPostsForMode([], "custom")).toEqual([]);
  });

  it("treats a missing sortOrder as 0 in custom mode", () => {
    const noOrder = { id: "n", scheduledAt: "2026-06-10T00:00:00Z" };
    expect(ids(sortPostsForMode([noOrder, a], "custom"))).toEqual(["a", "n"]);
  });

  // Hardening #9 — duplicate sortOrders are an accepted transient
  // (computeSortOrder can hand out the same value to two neighbours, and
  // the draft route's Date.now()-based seed can collide outright), and
  // scheduledAt can tie too. Without an id tiebreak, custom mode's order
  // on a full tie depends on whatever order the rows ARRIVE in — which
  // is exactly the bug: the server's own order wasn't deterministic
  // either, so it varied between polls. Prove the id tiebreak makes it
  // stable regardless of input order or how many times it's re-sorted.
  it("full sortOrder+scheduledAt tie → stable id-ascending order, across repeats and input orders", () => {
    const p1 = { id: "post-1", scheduledAt: "2026-06-05T00:00:00Z", sortOrder: 5 };
    const p2 = { id: "post-2", scheduledAt: "2026-06-05T00:00:00Z", sortOrder: 5 };
    const p3 = { id: "post-3", scheduledAt: "2026-06-05T00:00:00Z", sortOrder: 5 };

    const expected = ["post-1", "post-2", "post-3"];

    // Shuffled input orders — the fix must not depend on incoming order.
    expect(ids(sortPostsForMode([p1, p2, p3], "custom"))).toEqual(expected);
    expect(ids(sortPostsForMode([p3, p2, p1], "custom"))).toEqual(expected);
    expect(ids(sortPostsForMode([p2, p3, p1], "custom"))).toEqual(expected);

    // Repeated sorts of the SAME array must keep landing on the same order
    // (this is the "varies between polls" symptom from the bug report).
    for (let i = 0; i < 5; i++) {
      expect(ids(sortPostsForMode([p3, p1, p2], "custom"))).toEqual(expected);
    }
  });
});

describe("isPlannerSortMode + labels", () => {
  it("validates known modes", () => {
    expect(isPlannerSortMode("recent")).toBe(true);
    expect(isPlannerSortMode("earliest")).toBe(true);
    expect(isPlannerSortMode("custom")).toBe(true);
    expect(isPlannerSortMode("bogus")).toBe(false);
    expect(isPlannerSortMode(null)).toBe(false);
  });
  it("labels the oldest option 'Earliest first' (not 'Oldest')", () => {
    expect(PLANNER_SORT_LABELS.earliest).toBe("Earliest first");
    expect(PLANNER_SORT_LABELS.recent).toBe("Most recent");
    expect(PLANNER_SORT_LABELS.custom).toBe("Custom order");
  });
});

describe("read/write planner sort mode (localStorage)", () => {
  const realWindow = (globalThis as { window?: unknown }).window;
  afterEach(() => {
    (globalThis as { window?: unknown }).window = realWindow;
  });

  function fakeWindow() {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
  }

  it("defaults to the DEFAULT constant with no window (SSR)", () => {
    (globalThis as { window?: unknown }).window = undefined;
    expect(readPlannerSortMode()).toBe(DEFAULT_PLANNER_SORT_MODE);
  });

  /**
   * A STANDING RULING, not an implementation detail. "Add row" sits at the
   * bottom of its section and dates the new row at the next free hour from
   * today forward, so on a newest-first list it can only land at the TOP —
   * the exact defect the owner reported on 2026-08-20. Soonest-first is what
   * makes the bottom button tell the truth. Flipping this constant back
   * re-opens that bug; see DEFAULT_PLANNER_SORT_MODE's own docblock.
   */
  it("defaults to soonest-first so a new bottom row stays at the bottom", () => {
    expect(DEFAULT_PLANNER_SORT_MODE).toBe("earliest");
  });

  it("round-trips a written mode", () => {
    fakeWindow();
    writePlannerSortMode("earliest");
    expect(readPlannerSortMode()).toBe("earliest");
    writePlannerSortMode("custom");
    expect(readPlannerSortMode()).toBe("custom");
  });

  it("falls back to default on a corrupt stored value", () => {
    fakeWindow();
    window.localStorage.setItem("planner:sortMode", "garbage");
    expect(readPlannerSortMode()).toBe(DEFAULT_PLANNER_SORT_MODE);
  });
});
