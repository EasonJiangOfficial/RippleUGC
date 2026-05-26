/**
 * Tests for lib/planner/brand-row-limit.ts — FIX 3 row-slicing for
 * the per-brand 10-row default + "Show all" expansion.
 *
 * Rules under test:
 *   - Sections at or under the row limit render every row and don't
 *     surface the Show-all link.
 *   - Sections over the limit slice to first ROW_LIMIT_PER_BRAND real
 *     rows + show the link. The link's count excludes placeholders.
 *   - Placeholders ALWAYS render — they're synthetic NOT_STARTED slots
 *     and aren't subject to the limit.
 *   - isShowAll=true bypasses the slice — every real row renders.
 */
import { describe, it, expect } from "vitest";
import {
  sliceBrandPosts,
  ROW_LIMIT_PER_BRAND,
} from "@/lib/planner/brand-row-limit";
import {
  makePlaceholderId,
} from "@/lib/planner/placeholder-rows";
import type { PlannerPost } from "@/lib/planner/grouping";

function real(id: string): PlannerPost {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: id,
    scheduledAt: new Date().toISOString(),
    campaignId: "cmp-1",
  };
}

function placeholder(slot: number): PlannerPost {
  return {
    id: makePlaceholderId("cmp-1", "2026-05-23", slot),
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: null,
    scheduledAt: new Date().toISOString(),
    campaignId: "cmp-1",
  };
}

describe("sliceBrandPosts — under the limit", () => {
  it("renders every row, no Show-all link", () => {
    const posts = ["a", "b", "c"].map(real);
    const out = sliceBrandPosts({ posts, isShowAll: false });
    expect(out.visible).toHaveLength(3);
    expect(out.realCount).toBe(3);
    expect(out.hiddenCount).toBe(0);
    expect(out.showLink).toBe(false);
  });

  it("exactly at the limit still renders without the link", () => {
    const posts = Array.from({ length: ROW_LIMIT_PER_BRAND }, (_, i) =>
      real(`r${i}`),
    );
    const out = sliceBrandPosts({ posts, isShowAll: false });
    expect(out.visible).toHaveLength(ROW_LIMIT_PER_BRAND);
    expect(out.realCount).toBe(ROW_LIMIT_PER_BRAND);
    expect(out.showLink).toBe(false);
  });
});

describe("sliceBrandPosts — over the limit", () => {
  it("slices to first ROW_LIMIT_PER_BRAND real rows + shows the link", () => {
    const n = ROW_LIMIT_PER_BRAND + 5;
    const posts = Array.from({ length: n }, (_, i) => real(`r${i}`));
    const out = sliceBrandPosts({ posts, isShowAll: false });
    expect(out.visible).toHaveLength(ROW_LIMIT_PER_BRAND);
    expect(out.realCount).toBe(n);
    expect(out.hiddenCount).toBe(5);
    expect(out.showLink).toBe(true);
  });

  it("isShowAll=true renders every real row", () => {
    const n = ROW_LIMIT_PER_BRAND + 5;
    const posts = Array.from({ length: n }, (_, i) => real(`r${i}`));
    const out = sliceBrandPosts({ posts, isShowAll: true });
    expect(out.visible).toHaveLength(n);
    expect(out.realCount).toBe(n);
    expect(out.hiddenCount).toBe(0);
    expect(out.showLink).toBe(true);
  });
});

describe("sliceBrandPosts — placeholders are exempt", () => {
  it("placeholders always render; excluded from realCount", () => {
    const posts: PlannerPost[] = [
      ...["a", "b", "c"].map(real),
      placeholder(0),
      placeholder(1),
    ];
    const out = sliceBrandPosts({ posts, isShowAll: false });
    expect(out.visible).toHaveLength(5);
    expect(out.realCount).toBe(3);
    expect(out.showLink).toBe(false);
  });

  it("placeholders don't inflate the link count when over the limit", () => {
    // 12 real + 3 placeholders. The Show-all link should read "Show all
    // (12)" — placeholders are excluded from the count.
    const reals = Array.from({ length: 12 }, (_, i) => real(`r${i}`));
    const placeholders = [placeholder(0), placeholder(1), placeholder(2)];
    const out = sliceBrandPosts({
      posts: [...reals, ...placeholders],
      isShowAll: false,
    });
    // 3 placeholders + 10 real reals visible
    expect(out.visible).toHaveLength(ROW_LIMIT_PER_BRAND + 3);
    expect(out.realCount).toBe(12);
    expect(out.hiddenCount).toBe(12 - ROW_LIMIT_PER_BRAND);
  });

  it("placeholders render FIRST in the visible list", () => {
    const posts: PlannerPost[] = [
      real("a"),
      placeholder(0),
      real("b"),
      placeholder(1),
    ];
    const out = sliceBrandPosts({ posts, isShowAll: false });
    expect(out.visible[0].id.startsWith("placeholder:")).toBe(true);
    expect(out.visible[1].id.startsWith("placeholder:")).toBe(true);
    // Real rows follow placeholders in their original order
    expect(out.visible[2].id).toBe("a");
    expect(out.visible[3].id).toBe("b");
  });
});
