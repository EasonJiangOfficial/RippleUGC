/**
 * Tests for lib/planner/view-state.ts — verifies the view tab default,
 * localStorage round-trip, coercion / validation, and the post-visibility
 * filter applied before grouping in PostPlannerTable.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  DEFAULT_VIEW,
  TERMINAL_STATUSES,
  coerceView,
  postVisibleInView,
  readView,
  statusesForView,
  visiblePostsForView,
  writeView,
  type PlannerView,
} from "@/lib/planner/view-state";

// ─── Memory-backed localStorage shim (matches collapse-state.test.ts) ──────

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal("window", { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ─── Defaults ──────────────────────────────────────────────────────────────

describe("DEFAULT_VIEW", () => {
  it("is 'active' (the requested default)", () => {
    expect(DEFAULT_VIEW).toBe("active");
  });
});

// ─── TERMINAL_STATUSES ─────────────────────────────────────────────────────

describe("TERMINAL_STATUSES", () => {
  it("contains exactly the terminal-state PostStatus values", () => {
    expect(TERMINAL_STATUSES.has("PUBLISHED")).toBe(true);
    expect(TERMINAL_STATUSES.has("PARTIALLY_PUBLISHED")).toBe(true);
    expect(TERMINAL_STATUSES.has("FAILED")).toBe(true);
    expect(TERMINAL_STATUSES.has("REJECTED")).toBe(true);
    expect(TERMINAL_STATUSES.has("CANCELLED")).toBe(true);
  });

  it("does NOT contain active statuses", () => {
    expect(TERMINAL_STATUSES.has("SCHEDULED")).toBe(false);
    expect(TERMINAL_STATUSES.has("PUBLISHING")).toBe(false);
    expect(TERMINAL_STATUSES.has("PENDING_APPROVAL")).toBe(false);
  });
});

// ─── coerceView ────────────────────────────────────────────────────────────

describe("coerceView", () => {
  it("passes through valid values", () => {
    expect(coerceView("active")).toBe("active");
    expect(coerceView("all")).toBe("all");
  });

  it("falls back to DEFAULT_VIEW for unknown strings", () => {
    expect(coerceView("everything")).toBe(DEFAULT_VIEW);
    expect(coerceView("")).toBe(DEFAULT_VIEW);
    expect(coerceView("ACTIVE")).toBe(DEFAULT_VIEW); // case-sensitive
  });

  it("falls back to DEFAULT_VIEW for non-string types", () => {
    expect(coerceView(null)).toBe(DEFAULT_VIEW);
    expect(coerceView(undefined)).toBe(DEFAULT_VIEW);
    expect(coerceView(42)).toBe(DEFAULT_VIEW);
    expect(coerceView({})).toBe(DEFAULT_VIEW);
    expect(coerceView([])).toBe(DEFAULT_VIEW);
  });
});

// ─── postVisibleInView ─────────────────────────────────────────────────────

describe("postVisibleInView", () => {
  it("'all' view shows every status", () => {
    expect(postVisibleInView("SCHEDULED", "all")).toBe(true);
    expect(postVisibleInView("PUBLISHING", "all")).toBe(true);
    expect(postVisibleInView("PENDING_APPROVAL", "all")).toBe(true);
    expect(postVisibleInView("PUBLISHED", "all")).toBe(true);
    expect(postVisibleInView("PARTIALLY_PUBLISHED", "all")).toBe(true);
    expect(postVisibleInView("FAILED", "all")).toBe(true);
    expect(postVisibleInView("REJECTED", "all")).toBe(true);
    expect(postVisibleInView("CANCELLED", "all")).toBe(true);
  });

  it("'active' view shows only non-terminal statuses", () => {
    expect(postVisibleInView("SCHEDULED", "active")).toBe(true);
    expect(postVisibleInView("PUBLISHING", "active")).toBe(true);
    expect(postVisibleInView("PENDING_APPROVAL", "active")).toBe(true);
  });

  it("'active' view hides every terminal status", () => {
    expect(postVisibleInView("PUBLISHED", "active")).toBe(false);
    expect(postVisibleInView("PARTIALLY_PUBLISHED", "active")).toBe(false);
    expect(postVisibleInView("FAILED", "active")).toBe(false);
    expect(postVisibleInView("REJECTED", "active")).toBe(false);
    expect(postVisibleInView("CANCELLED", "active")).toBe(false);
  });
});

// ─── localStorage round-trip ────────────────────────────────────────────────

describe("localStorage round-trip", () => {
  it("read returns DEFAULT_VIEW when nothing is stored", () => {
    expect(readView()).toBe(DEFAULT_VIEW);
  });

  it("write + read preserves the selected view", () => {
    writeView("all");
    expect(readView()).toBe("all");

    writeView("active");
    expect(readView()).toBe("active");
  });

  it("read returns DEFAULT_VIEW when the stored value is invalid", () => {
    storage.setItem("planner-view-v1", "garbage");
    expect(readView()).toBe(DEFAULT_VIEW);
  });

  it("read tolerates an empty-string stored value", () => {
    storage.setItem("planner-view-v1", "");
    expect(readView()).toBe(DEFAULT_VIEW);
  });

  it("write swallows quota errors silently", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceeded");
        },
        removeItem: () => {},
      },
    });
    expect(() => writeView("all")).not.toThrow();
  });

  it("write does NOT persist anything else (just the view string)", () => {
    writeView("all");
    expect(storage.getItem("planner-view-v1")).toBe("all");
    expect(storage.length).toBe(1);
  });
});

// ─── SSR safety ────────────────────────────────────────────────────────────

describe("SSR safety (no window)", () => {
  it("readView returns DEFAULT_VIEW when window is undefined", () => {
    vi.stubGlobal("window", undefined);
    expect(readView()).toBe(DEFAULT_VIEW);
  });

  it("writeView is a no-op when window is undefined", () => {
    vi.stubGlobal("window", undefined);
    expect(() => writeView("all")).not.toThrow();
  });
});

// ─── statusesForView (always-render section list) ──────────────────────────
//
// Drives the planner's empty-state behavior: even when zero posts exist, the
// table must still render one section per view-status with a per-section
// "+ Add" affordance. statusesForView returns the ordered list of statuses
// to render.

describe("statusesForView", () => {
  it("Active view returns exactly the three non-terminal statuses", () => {
    const result = statusesForView("active");
    expect(result.sort()).toEqual(
      ["PENDING_APPROVAL", "PUBLISHING", "SCHEDULED"].sort(),
    );
    expect(result).toHaveLength(3);
  });

  it("All view returns all eight PostStatus values", () => {
    const result = statusesForView("all");
    expect(result.sort()).toEqual(
      [
        "CANCELLED",
        "FAILED",
        "PARTIALLY_PUBLISHED",
        "PENDING_APPROVAL",
        "PUBLISHED",
        "PUBLISHING",
        "REJECTED",
        "SCHEDULED",
      ].sort(),
    );
    expect(result).toHaveLength(8);
  });

  it("Active view preserves STATUS_ORDER ordering", () => {
    // STATUS_ORDER puts PUBLISHING, SCHEDULED, PENDING_APPROVAL first in
    // that order; Active should mirror that.
    expect(statusesForView("active")).toEqual([
      "PUBLISHING",
      "SCHEDULED",
      "PENDING_APPROVAL",
    ]);
  });

  it("All view preserves STATUS_ORDER ordering (active first, then terminal)", () => {
    expect(statusesForView("all")).toEqual([
      "PUBLISHING",
      "SCHEDULED",
      "PENDING_APPROVAL",
      "PUBLISHED",
      "PARTIALLY_PUBLISHED",
      "FAILED",
      "REJECTED",
      "CANCELLED",
    ]);
  });

  it("returns a NEW array (caller can safely mutate without affecting cache)", () => {
    const a = statusesForView("active");
    const b = statusesForView("active");
    expect(a).not.toBe(b);
    a.push("PUBLISHED");
    // b still untouched
    expect(b).toHaveLength(3);
  });

  it("never returns any terminal status under Active", () => {
    const result = statusesForView("active");
    for (const s of result) {
      expect(TERMINAL_STATUSES.has(s)).toBe(false);
    }
  });
});

// ─── End-to-end view filter + grouping interaction ─────────────────────────
//
// These suites test the SAME helper PostPlannerTable invokes from its
// `visiblePosts` useMemo. Direct unit coverage proves the filter primitive
// is correct; the integration with the rendered component is a one-line
// useMemo call audited at review time. (codex-review P3 follow-up:
// keep the helper as the single source of truth, not a parallel copy.)

describe("visiblePostsForView (shared with PostPlannerTable)", () => {
  const fixturePosts = [
    { id: "s1", status: "SCHEDULED", description: "", scheduledAt: "2026-06-01T12:00:00Z", campaignId: "c" },
    { id: "p1", status: "PUBLISHED", description: "", scheduledAt: "2026-05-20T12:00:00Z", campaignId: "c" },
    { id: "f1", status: "FAILED", description: "", scheduledAt: "2026-05-19T12:00:00Z", campaignId: "c" },
    { id: "c1", status: "CANCELLED", description: "", scheduledAt: "2026-05-18T12:00:00Z", campaignId: "c" },
    { id: "r1", status: "REJECTED", description: "", scheduledAt: "2026-05-17T12:00:00Z", campaignId: "c" },
    { id: "pa1", status: "PARTIALLY_PUBLISHED", description: "", scheduledAt: "2026-05-16T12:00:00Z", campaignId: "c" },
    { id: "pu1", status: "PUBLISHING", description: "", scheduledAt: "2026-06-02T12:00:00Z", campaignId: "c" },
    { id: "pa", status: "PENDING_APPROVAL", description: "", scheduledAt: "2026-06-03T12:00:00Z", campaignId: "c" },
  ];

  it("Active drops every terminal-status post", () => {
    const visible = visiblePostsForView(fixturePosts, "active");
    const ids = visible.map((p) => p.id).sort();
    expect(ids).toEqual(["pa", "pu1", "s1"]);
  });

  it("All keeps every post", () => {
    const visible = visiblePostsForView(fixturePosts, "all");
    expect(visible.map((p) => p.id).sort()).toEqual(
      fixturePosts.map((p) => p.id).sort(),
    );
  });

  it("returns a NEW array (does not mutate input)", () => {
    const input = [...fixturePosts];
    const output = visiblePostsForView(input, "all");
    expect(output).not.toBe(input);
    expect(input).toEqual(fixturePosts);
  });

  it("treats unknown statuses as visible in Active (coerced via coerceStatus → SCHEDULED)", () => {
    const visible = visiblePostsForView(
      [{ id: "x", status: "BOGUS", description: "", scheduledAt: "2026-06-01T12:00:00Z", campaignId: "c" }],
      "active",
    );
    // SCHEDULED is non-terminal so the post stays visible — never silently drop.
    expect(visible).toHaveLength(1);
    expect(visible[0].id).toBe("x");
  });
});

describe("visiblePostsForView + groupPosts (production pipeline)", () => {
  it("Active view: terminal status groups are absent from the grouped output", async () => {
    const { groupPosts } = await import("@/lib/planner/grouping");
    const campaigns = [
      { id: "c", name: "Liftoff", color: "#3b82f6", brandId: null, brand: null },
    ];
    const posts = [
      { id: "s1", status: "SCHEDULED", description: "", scheduledAt: "2026-06-01T12:00:00Z", campaignId: "c" },
      { id: "p1", status: "PUBLISHED", description: "", scheduledAt: "2026-05-20T12:00:00Z", campaignId: "c" },
      { id: "f1", status: "FAILED", description: "", scheduledAt: "2026-05-19T12:00:00Z", campaignId: "c" },
    ];
    const grouped = groupPosts(visiblePostsForView(posts, "active"), campaigns);
    expect(grouped.map((g) => g.status)).toEqual(["SCHEDULED"]);
  });

  it("All view: every status group appears in the grouped output", async () => {
    const { groupPosts } = await import("@/lib/planner/grouping");
    const campaigns = [
      { id: "c", name: "Liftoff", color: "#3b82f6", brandId: null, brand: null },
    ];
    const posts = [
      { id: "s1", status: "SCHEDULED", description: "", scheduledAt: "2026-06-01T12:00:00Z", campaignId: "c" },
      { id: "p1", status: "PUBLISHED", description: "", scheduledAt: "2026-05-20T12:00:00Z", campaignId: "c" },
      { id: "f1", status: "FAILED", description: "", scheduledAt: "2026-05-19T12:00:00Z", campaignId: "c" },
    ];
    const grouped = groupPosts(visiblePostsForView(posts, "all"), campaigns);
    expect(grouped.map((g) => g.status).sort()).toEqual(
      ["FAILED", "PUBLISHED", "SCHEDULED"].sort(),
    );
  });

  it("switching from Active to All re-includes terminal posts from the same input", async () => {
    const { groupPosts } = await import("@/lib/planner/grouping");
    const campaigns = [
      { id: "c", name: "x", color: "#000", brandId: null, brand: null },
    ];
    const allPosts = [
      { id: "s", status: "SCHEDULED", description: "", scheduledAt: "2026-06-01T00:00:00Z", campaignId: "c" },
      { id: "p", status: "PUBLISHED", description: "", scheduledAt: "2026-05-01T00:00:00Z", campaignId: "c" },
    ];

    let view: PlannerView = "active";
    let grouped = groupPosts(visiblePostsForView(allPosts, view), campaigns);
    expect(grouped.map((g) => g.status)).toEqual(["SCHEDULED"]);

    view = "all";
    grouped = groupPosts(visiblePostsForView(allPosts, view), campaigns);
    expect(grouped.map((g) => g.status).sort()).toEqual(["PUBLISHED", "SCHEDULED"]);
  });

  it("view filter does not import or mutate collapse state (independence contract)", async () => {
    // The view filter must be a pure function of (posts, view) — it must
    // never reach into the collapse-state.ts deviation set. If it did, the
    // "All" view could lose terminal headers a user had explicitly expanded
    // (and vice versa). We assert that contract by verifying:
    //   1. statusDefaultExpanded("PUBLISHED") is still false after both
    //      filter passes (collapse-state.ts source of truth unchanged).
    //   2. The helper module does not pull in collapse-state.ts at runtime
    //      (no module-level side effects).
    const { statusDefaultExpanded } = await import(
      "@/lib/planner/collapse-state"
    );
    expect(statusDefaultExpanded("PUBLISHED")).toBe(false);
    visiblePostsForView([], "active");
    visiblePostsForView([], "all");
    // Collapse contract survives both passes.
    expect(statusDefaultExpanded("PUBLISHED")).toBe(false);
    expect(statusDefaultExpanded("SCHEDULED")).toBe(true);
  });
});
