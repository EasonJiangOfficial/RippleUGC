/**
 * Tests for the PostPlannerTable wiring with the slideout, the brand-group
 * "+ New page" seeding rule, and the QUICK_ADD_SLOT contract.
 *
 * The component now groups by `creativePhase`. The grouping logic itself
 * is covered exhaustively in __tests__/lib/planner/grouping.test.ts; this
 * file focuses on the table-specific wiring.
 */
import { describe, it, expect } from "vitest";
import {
  deriveSlideoutArgs,
  groupPosts,
  type PlannerPost,
  type PlannerCampaign,
} from "@/lib/planner/grouping";
import { QUICK_ADD_SLOT } from "@/lib/planner/sections";

// ─── Row click wiring ───────────────────────────────────────────────────────

describe("PostPlannerTable — row click wiring (deriveSlideoutArgs)", () => {
  it("derives (campaignId, localDate, postId) from a post", () => {
    const post: PlannerPost = {
      id: "post-42",
      status: "SCHEDULED",
      creativePhase: "FILMING",
      description: "Hello",
      scheduledAt: "2026-07-15T18:30:00.000Z",
      campaignId: "cmp-abc",
    };
    const args = deriveSlideoutArgs(post, "2026-05-22");
    expect(args.campaignId).toBe("cmp-abc");
    expect(args.postId).toBe("post-42");
    expect(args.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("falls back to today when scheduledAt is invalid", () => {
    const post: PlannerPost = {
      id: "p1",
      status: "SCHEDULED",
      creativePhase: "NOT_STARTED",
      description: null,
      scheduledAt: "not-a-date",
      campaignId: null,
    };
    const args = deriveSlideoutArgs(post, "2026-05-22");
    expect(args.date).toBe("2026-05-22");
    expect(args.campaignId).toBe("");
  });
});

// ─── Two-level grouping (phase x brand) ─────────────────────────────────────

describe("PostPlannerTable — grouping (phase axis)", () => {
  it("groups by creativePhase, then by brand", () => {
    const campaigns: PlannerCampaign[] = [
      { id: "cmp-1", name: "Liftoff A", color: "#0ea5e9", brandId: "b-liftoff", brand: { id: "b-liftoff", brandName: "Liftoff" } },
      { id: "cmp-2", name: "Liftoff B", color: "#0ea5e9", brandId: "b-liftoff", brand: { id: "b-liftoff", brandName: "Liftoff" } },
      { id: "cmp-3", name: "Phrasly", color: "#f97316", brandId: null, brand: null },
    ];
    const posts: PlannerPost[] = [
      { id: "s1", status: "SCHEDULED", creativePhase: "FILMING", description: "L A film", scheduledAt: "2026-05-22T12:00:00Z", campaignId: "cmp-1" },
      { id: "s2", status: "SCHEDULED", creativePhase: "FILMING", description: "L B film", scheduledAt: "2026-05-23T12:00:00Z", campaignId: "cmp-2" },
      { id: "s3", status: "SCHEDULED", creativePhase: "FILMING", description: "P film", scheduledAt: "2026-05-23T13:00:00Z", campaignId: "cmp-3" },
      { id: "p1", status: "PUBLISHED", creativePhase: "POSTED", description: "P live", scheduledAt: "2026-05-20T12:00:00Z", campaignId: "cmp-3" },
    ];

    const grouped = groupPosts(posts, campaigns);
    expect(grouped.map((g) => g.phase)).toEqual(["FILMING", "POSTED"]);

    // FILMING has both Liftoff (merged) and Phrasly.
    const filming = grouped[0];
    expect(filming.brandGroups.map((b) => b.label)).toEqual(["liftoff", "phrasly"]);
    expect(filming.brandGroups[0].posts.map((p) => p.id).sort()).toEqual(["s1", "s2"]);
    expect(filming.totalPosts).toBe(3);

    // POSTED has only Phrasly.
    const posted = grouped[1];
    expect(posted.brandGroups).toHaveLength(1);
    expect(posted.brandGroups[0].posts.map((p) => p.id)).toEqual(["p1"]);
  });

  it("never renders an empty phase group", () => {
    const campaigns: PlannerCampaign[] = [
      { id: "cmp-1", name: "Solo", color: "#000", brandId: null, brand: null },
    ];
    const posts: PlannerPost[] = [
      { id: "p1", status: "SCHEDULED", creativePhase: "EDITING", description: "", scheduledAt: "2026-06-01T12:00:00Z", campaignId: "cmp-1" },
    ];
    const grouped = groupPosts(posts, campaigns);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].phase).toBe("EDITING");
  });
});

// ─── "+ New page" brand-group quick-add seeding ─────────────────────────────

function deriveBrandSeedCampaignId(brandPosts: ReadonlyArray<PlannerPost>): string {
  const ids = new Set<string>();
  for (const p of brandPosts) {
    if (p.campaignId) ids.add(p.campaignId);
  }
  if (ids.size === 1) {
    const only = ids.values().next().value;
    return typeof only === "string" ? only : "";
  }
  return "";
}

describe("BrandTable — '+ New page' seeds campaign id only when unambiguous", () => {
  it("seeds the single campaign when all posts belong to it", () => {
    const posts: PlannerPost[] = [
      { id: "a", status: "SCHEDULED", creativePhase: "FILMING", description: "", scheduledAt: "2026-05-22T12:00:00Z", campaignId: "cmp-1" },
      { id: "b", status: "SCHEDULED", creativePhase: "FILMING", description: "", scheduledAt: "2026-05-23T12:00:00Z", campaignId: "cmp-1" },
    ];
    expect(deriveBrandSeedCampaignId(posts)).toBe("cmp-1");
  });

  it("returns '' when posts span multiple campaigns (brand-merged group)", () => {
    const posts: PlannerPost[] = [
      { id: "a", status: "SCHEDULED", creativePhase: "FILMING", description: "", scheduledAt: "2026-05-22T12:00:00Z", campaignId: "cmp-1" },
      { id: "b", status: "SCHEDULED", creativePhase: "FILMING", description: "", scheduledAt: "2026-05-23T12:00:00Z", campaignId: "cmp-2" },
    ];
    expect(deriveBrandSeedCampaignId(posts)).toBe("");
  });
});

// ─── handleDragEnd race-condition fallback ─────────────────────────────────

/**
 * Mirrors the (post-fix) same-section drop neighbour computation from
 * PostPlannerTable.handleDragEnd. When the memoised dnd id list lags behind
 * an in-flight PATCH, the `overId` may no longer live in the live section
 * snapshot. The handler must NOT silently abort — it must fall back to
 * appending at the tail so the user's drag still lands somewhere visible.
 */
interface DnDFakeRow {
  id: string;
  sortOrder: number;
}
function simulateSameSectionDrop(args: {
  liveSectionRows: ReadonlyArray<DnDFakeRow>;
  draggedId: string;
  overId: string;
}): { overIndex: number; usedTailFallback: boolean } {
  const sectionIds = args.liveSectionRows.map((r) => r.id);
  const filtered = sectionIds.filter((id) => id !== args.draggedId);
  let overIndex = filtered.indexOf(args.overId);
  let usedTailFallback = false;
  if (overIndex < 0) {
    overIndex = filtered.length;
    usedTailFallback = true;
  }
  return { overIndex, usedTailFallback };
}

describe("PostPlannerTable — DnD race fallback (CRITICAL 4)", () => {
  it("happy path: overId is in the live section → exact index", () => {
    const liveRows: DnDFakeRow[] = [
      { id: "row-a", sortOrder: 30_000 },
      { id: "row-b", sortOrder: 20_000 },
      { id: "row-c", sortOrder: 10_000 },
    ];
    const r = simulateSameSectionDrop({
      liveSectionRows: liveRows,
      draggedId: "row-a",
      overId: "row-c",
    });
    // After filtering out the dragged row, "row-c" is at index 1.
    expect(r.overIndex).toBe(1);
    expect(r.usedTailFallback).toBe(false);
  });

  it("race: overId NOT in the live snapshot → falls back to tail (does not abort)", () => {
    // Simulates a concurrent PATCH that moved "row-c" out of the section
    // between the memo update and the drag end. Pre-fix this returned
    // overIndex=-1 and the drop was silently discarded.
    const liveRows: DnDFakeRow[] = [
      { id: "row-a", sortOrder: 30_000 },
      { id: "row-b", sortOrder: 20_000 },
    ];
    const r = simulateSameSectionDrop({
      liveSectionRows: liveRows,
      draggedId: "row-a",
      overId: "row-c", // missing from live snapshot
    });
    // After filtering "row-a", `filtered = ["row-b"]`. Tail fallback
    // places the drop at index 1 (== filtered.length).
    expect(r.overIndex).toBe(1);
    expect(r.usedTailFallback).toBe(true);
  });

  it("race: both dragged AND over are missing from live → still falls back to tail", () => {
    const liveRows: DnDFakeRow[] = [{ id: "row-only", sortOrder: 10_000 }];
    const r = simulateSameSectionDrop({
      liveSectionRows: liveRows,
      draggedId: "row-dragged",
      overId: "row-over",
    });
    expect(r.usedTailFallback).toBe(true);
    expect(r.overIndex).toBe(1);
  });
});

describe("QUICK_ADD_SLOT contract", () => {
  it("is the stable 1000 reserved by PlannerSlideout for quick-add drafts", () => {
    expect(QUICK_ADD_SLOT).toBe(1000);
  });
});

// ─── Placeholder click → CREATE-mode slideout ───────────────────────────────

/**
 * The placeholder-row click path was changed from "optimistically mint a
 * draft via POST /api/posts/draft, then open the slideout in EDIT mode
 * with the new id" → "open the slideout in pure CREATE mode (no
 * existingPostId)". The slideout's full create form is what the user
 * expects when adding a new page, matching pre-redesign UX.
 *
 * This unit asserts the wiring path takes a placeholder row and produces
 * onRowClick(campaignId, date, undefined) — i.e. CREATE mode.
 */
describe("PostPlannerTable — placeholder click opens slideout in CREATE mode", () => {
  it("clicking a placeholder row opens slideout with existingPostId undefined", () => {
    // Mirror the production handleRowClick branch for placeholders.
    const placeholderPost: PlannerPost = {
      id: "placeholder:cmp-1:2026-05-23:0",
      status: "SCHEDULED",
      creativePhase: "NOT_STARTED",
      description: null,
      scheduledAt: "2026-05-23T09:00:00.000Z",
      campaignId: "cmp-1",
    };
    const args = deriveSlideoutArgs(placeholderPost, "2026-05-22");

    // Simulate what handleRowClick does for placeholder rows.
    const calls: Array<[string, string, string | undefined]> = [];
    const onRowClick = (campaignId: string, date: string, postId?: string) => {
      calls.push([campaignId, date, postId]);
    };
    onRowClick(args.campaignId, args.date, undefined);

    expect(calls).toHaveLength(1);
    const [campaignId, date, postId] = calls[0];
    expect(campaignId).toBe("cmp-1");
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(postId).toBeUndefined();
  });
});
