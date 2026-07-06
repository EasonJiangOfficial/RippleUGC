/**
 * Tests for lib/planner/view-state.ts.
 *
 * The legacy Active/All view toggle was removed (2026-05-26) — every
 * planner phase, including POSTED, is now always rendered. These tests
 * lock in that regression: phasesForView() must always return all 5
 * phases, and visiblePostsForView() must never drop any post.
 */
import { describe, it, expect } from "vitest";
import {
  phasesForView,
  visiblePostsForView,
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

describe("phasesForView", () => {
  it("always returns all phases in canonical order", () => {
    expect(phasesForView()).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
    ]);
  });

  it("returns a fresh array each call (no shared mutable state)", () => {
    const a = phasesForView();
    const b = phasesForView();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe("visiblePostsForView", () => {
  it("returns every post regardless of phase", () => {
    const posts: PlannerPost[] = [
      makePost({ id: "a", creativePhase: "NOT_STARTED" }),
      makePost({ id: "b", creativePhase: "FILMING" }),
      makePost({ id: "c", creativePhase: "EDITING" }),
      makePost({ id: "d", creativePhase: "FEEDBACK" }),
      makePost({ id: "e", creativePhase: "POSTED" }),
    ];
    const visible = visiblePostsForView(posts);
    expect(visible.map((p) => p.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("keeps POSTED-phase posts (regression: Active view used to hide them)", () => {
    const posts: PlannerPost[] = [
      makePost({ id: "posted-published", status: "PUBLISHED", creativePhase: "POSTED" }),
      makePost({ id: "posted-failed", status: "FAILED", creativePhase: "POSTED" }),
      makePost({ id: "posted-cancelled", status: "CANCELLED", creativePhase: "POSTED" }),
    ];
    expect(visiblePostsForView(posts)).toHaveLength(3);
  });

  it("returns a fresh array (does not mutate input)", () => {
    const posts: PlannerPost[] = [makePost({ id: "a" })];
    const visible = visiblePostsForView(posts);
    expect(visible).not.toBe(posts);
    expect(visible).toEqual(posts);
  });

  it("empty input -> empty output", () => {
    expect(visiblePostsForView([])).toEqual([]);
  });
});
