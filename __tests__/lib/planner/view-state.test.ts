/**
 * Tests for lib/planner/view-state.ts — phase-based view filtering.
 *
 * The planner switched its Active/All filter to use creativePhase (POSTED
 * is the only terminal phase). FAILED / CANCELLED / REJECTED publishing
 * statuses no longer hide rows from the Active view — they stay visible
 * unless the user has manually moved them to POSTED.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import {
  DEFAULT_VIEW,
  TERMINAL_PHASES,
  coerceView,
  readView,
  writeView,
  postVisibleInView,
  visiblePostsForView,
  phasesForView,
  type PlannerView,
} from "@/lib/planner/view-state";
import type { PlannerPost } from "@/lib/planner/grouping";

function makePost(overrides: Partial<PlannerPost> = {}): PlannerPost {
  return {
    id: "p",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "x",
    scheduledAt: "2026-05-23T12:00:00Z",
    campaignId: null,
    ...overrides,
  };
}

describe("DEFAULT_VIEW", () => {
  it("is 'active'", () => {
    expect(DEFAULT_VIEW).toBe("active");
  });
});

describe("TERMINAL_PHASES", () => {
  it("contains only POSTED", () => {
    expect(TERMINAL_PHASES.has("POSTED")).toBe(true);
    expect(TERMINAL_PHASES.has("NOT_STARTED")).toBe(false);
    expect(TERMINAL_PHASES.has("FILMING")).toBe(false);
    expect(TERMINAL_PHASES.has("EDITING")).toBe(false);
    expect(TERMINAL_PHASES.has("FEEDBACK")).toBe(false);
  });
});

describe("coerceView", () => {
  it("accepts known values verbatim", () => {
    expect(coerceView("active")).toBe("active");
    expect(coerceView("all")).toBe("all");
  });
  it("falls back to DEFAULT_VIEW for anything else", () => {
    expect(coerceView("bogus")).toBe(DEFAULT_VIEW);
    expect(coerceView(null)).toBe(DEFAULT_VIEW);
    expect(coerceView(undefined)).toBe(DEFAULT_VIEW);
    expect(coerceView(42)).toBe(DEFAULT_VIEW);
  });
});

describe("postVisibleInView", () => {
  it("all view: every phase visible", () => {
    expect(postVisibleInView("NOT_STARTED", "all")).toBe(true);
    expect(postVisibleInView("FILMING", "all")).toBe(true);
    expect(postVisibleInView("EDITING", "all")).toBe(true);
    expect(postVisibleInView("FEEDBACK", "all")).toBe(true);
    expect(postVisibleInView("POSTED", "all")).toBe(true);
  });

  it("active view: hides only POSTED", () => {
    expect(postVisibleInView("NOT_STARTED", "active")).toBe(true);
    expect(postVisibleInView("FILMING", "active")).toBe(true);
    expect(postVisibleInView("EDITING", "active")).toBe(true);
    expect(postVisibleInView("FEEDBACK", "active")).toBe(true);
    expect(postVisibleInView("POSTED", "active")).toBe(false);
  });
});

describe("visiblePostsForView", () => {
  it("filters out POSTED phase in active view, even with FAILED status", () => {
    const posts: PlannerPost[] = [
      makePost({ id: "a", status: "FAILED", creativePhase: "FILMING" }),
      makePost({ id: "b", status: "PUBLISHED", creativePhase: "POSTED" }),
      makePost({ id: "c", status: "SCHEDULED", creativePhase: "EDITING" }),
    ];
    const visible = visiblePostsForView(posts, "active");
    expect(visible.map((p) => p.id).sort()).toEqual(["a", "c"]);
  });

  it("all view shows everything", () => {
    const posts: PlannerPost[] = [
      makePost({ id: "a", creativePhase: "FILMING" }),
      makePost({ id: "b", creativePhase: "POSTED" }),
    ];
    expect(visiblePostsForView(posts, "all")).toHaveLength(2);
  });

  it("treats missing creativePhase as NOT_STARTED (visible in both views)", () => {
    const posts: PlannerPost[] = [
      makePost({ id: "a", creativePhase: null }),
      makePost({ id: "b", creativePhase: undefined }),
    ];
    expect(visiblePostsForView(posts, "active")).toHaveLength(2);
    expect(visiblePostsForView(posts, "all")).toHaveLength(2);
  });

  it("POSTED phase stays visible in Active when publishing is still pending (codex P1)", () => {
    // A creator may pre-mark a SCHEDULED post as POSTED (e.g. they
    // posted natively before the worker ran). We don't want the row to
    // disappear from Active while it's still queued to publish.
    const posts: PlannerPost[] = [
      makePost({ id: "scheduled-posted", status: "SCHEDULED", creativePhase: "POSTED" }),
      makePost({ id: "pending-posted", status: "PENDING_APPROVAL", creativePhase: "POSTED" }),
      makePost({ id: "fully-posted", status: "PUBLISHED", creativePhase: "POSTED" }),
    ];
    const visible = visiblePostsForView(posts, "active");
    expect(visible.map((p) => p.id).sort()).toEqual([
      "pending-posted",
      "scheduled-posted",
    ]);
  });

  it("POSTED + terminal publish status (FAILED/CANCELLED/REJECTED) hidden in Active", () => {
    const posts: PlannerPost[] = [
      makePost({ id: "failed-posted", status: "FAILED", creativePhase: "POSTED" }),
      makePost({ id: "cancelled-posted", status: "CANCELLED", creativePhase: "POSTED" }),
      makePost({ id: "rejected-posted", status: "REJECTED", creativePhase: "POSTED" }),
    ];
    expect(visiblePostsForView(posts, "active")).toHaveLength(0);
  });
});

describe("phasesForView", () => {
  it("active view: NOT_STARTED -> FILMING -> EDITING -> FEEDBACK (no POSTED)", () => {
    expect(phasesForView("active")).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
    ]);
  });
  it("all view: every phase in PHASE_ORDER", () => {
    expect(phasesForView("all")).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "POSTED",
    ]);
  });
});

describe("readView / writeView (SSR-safe)", () => {
  const original = (globalThis as unknown as { window?: unknown }).window;
  beforeEach(() => {
    // jsdom-less node env: simulate a fresh localStorage. Cast through
    // unknown so we don't need to implement the full Storage interface.
    const store = new Map<string, string>();
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        get length() { return store.size; },
      },
    };
  });
  afterAll(() => {
    (globalThis as unknown as { window?: unknown }).window = original;
  });

  it("returns DEFAULT_VIEW when no key exists", () => {
    expect(readView()).toBe(DEFAULT_VIEW);
  });
  it("round-trips a view", () => {
    writeView("all");
    expect(readView()).toBe("all");
  });
});

