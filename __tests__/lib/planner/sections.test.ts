/**
 * Tests for lib/planner/sections.ts — verifies the always-render
 * empty-section behavior in browse mode, and the no-placeholder behavior
 * in search mode. These cases drive the planner's improved empty state:
 * even with zero posts the table renders one section per view-status with
 * a per-section "Add a post" affordance.
 */
import { describe, it, expect } from "vitest";
import {
  QUICK_ADD_SLOT,
  buildSections,
  deriveAddPostArgs,
} from "@/lib/planner/sections";
import type { StatusGroup, PostStatus } from "@/lib/planner/grouping";

function makeStatusGroup(
  status: PostStatus,
  brandPosts: number,
): StatusGroup {
  return {
    status,
    totalPosts: brandPosts,
    brandGroups: [
      {
        key: `b-${status.toLowerCase()}`,
        label: `brand-${status.toLowerCase()}`,
        color: "#3b82f6",
        posts: Array.from({ length: brandPosts }, (_, i) => ({
          id: `${status}-${i}`,
          status,
          description: null,
          scheduledAt: "2026-06-01T00:00:00.000Z",
          campaignId: "c1",
        })),
      },
    ],
  };
}

// ─── Browse mode (empty query) — always render per-status sections ─────────

describe("buildSections — browse mode, ZERO posts", () => {
  it("Active view renders exactly 3 sections, all marked isEmpty", () => {
    const sections = buildSections([], "active", "");
    expect(sections).toHaveLength(3);
    expect(sections.map((s) => s.status).sort()).toEqual(
      ["PENDING_APPROVAL", "PUBLISHING", "SCHEDULED"].sort(),
    );
    for (const s of sections) {
      expect(s.isEmpty).toBe(true);
      expect(s.totalPosts).toBe(0);
      expect(s.brandGroups).toHaveLength(0);
    }
  });

  it("All view renders exactly 8 sections, all marked isEmpty", () => {
    const sections = buildSections([], "all", "");
    expect(sections).toHaveLength(8);
    expect(sections.map((s) => s.status).sort()).toEqual(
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
    for (const s of sections) {
      expect(s.isEmpty).toBe(true);
      expect(s.totalPosts).toBe(0);
    }
  });

  it("treats whitespace-only query as browse mode (still injects empties)", () => {
    const sections = buildSections([], "active", "   ");
    expect(sections).toHaveLength(3);
    expect(sections.every((s) => s.isEmpty)).toBe(true);
  });

  it("preserves STATUS_ORDER ordering even when all empty", () => {
    expect(buildSections([], "active", "").map((s) => s.status)).toEqual([
      "PUBLISHING",
      "SCHEDULED",
      "PENDING_APPROVAL",
    ]);
  });
});

// ─── Browse mode — MIXED (some populated, some empty) ──────────────────────

describe("buildSections — browse mode, MIXED posts", () => {
  it("populated sections carry isEmpty=false and their brand groups", () => {
    const populated = makeStatusGroup("SCHEDULED", 2);
    const sections = buildSections([populated], "active", "");

    expect(sections).toHaveLength(3);
    const scheduled = sections.find((s) => s.status === "SCHEDULED");
    expect(scheduled?.isEmpty).toBe(false);
    expect(scheduled?.totalPosts).toBe(2);
    expect(scheduled?.brandGroups).toHaveLength(1);

    const pending = sections.find((s) => s.status === "PENDING_APPROVAL");
    expect(pending?.isEmpty).toBe(true);
    expect(pending?.totalPosts).toBe(0);
    const publishing = sections.find((s) => s.status === "PUBLISHING");
    expect(publishing?.isEmpty).toBe(true);
  });

  it("Active view never injects terminal statuses (even if input had them)", () => {
    // buildSections should respect the view tab strictly — a stale
    // PUBLISHED group in `filtered` (which can happen mid-mutation) must
    // not appear in Active output.
    const stalePublished = makeStatusGroup("PUBLISHED", 1);
    const sections = buildSections([stalePublished], "active", "");
    expect(sections.find((s) => s.status === "PUBLISHED")).toBeUndefined();
    expect(sections).toHaveLength(3);
  });

  it("All view shows both populated and empty sections together", () => {
    const populated = makeStatusGroup("PUBLISHED", 3);
    const sections = buildSections([populated], "all", "");
    expect(sections).toHaveLength(8);
    expect(sections.find((s) => s.status === "PUBLISHED")?.isEmpty).toBe(false);
    expect(sections.find((s) => s.status === "PUBLISHED")?.totalPosts).toBe(3);
    expect(sections.find((s) => s.status === "FAILED")?.isEmpty).toBe(true);
    expect(sections.find((s) => s.status === "FAILED")?.totalPosts).toBe(0);
  });
});

// ─── Search mode — no empty placeholders ───────────────────────────────────

describe("buildSections — search mode", () => {
  it("renders only sections that matched (no empty placeholders)", () => {
    const populated = makeStatusGroup("SCHEDULED", 1);
    const sections = buildSections([populated], "active", "liftoff");
    expect(sections).toHaveLength(1);
    expect(sections[0].status).toBe("SCHEDULED");
    expect(sections[0].isEmpty).toBe(false);
  });

  it("returns an empty array when no posts matched the search", () => {
    const sections = buildSections([], "active", "no-match");
    expect(sections).toEqual([]);
  });

  it("ignores the view tab in search mode (filtered is the source of truth)", () => {
    // If filtered already excluded terminal statuses (because the view was
    // Active before search), search mode must just show what's there.
    const populated = makeStatusGroup("PUBLISHED", 1);
    const sections = buildSections([populated], "all", "anything");
    expect(sections).toHaveLength(1);
    expect(sections[0].status).toBe("PUBLISHED");
  });
});

// ─── Non-empty section always has a footer-spot available ──────────────────
//
// Sanity check that the renderer can rely on the brandGroups array being
// present and iterable for every non-empty section — guards against a
// future regression that returns null/undefined brandGroups.

describe("buildSections — invariants", () => {
  it("every section has a real brandGroups array (never null/undefined)", () => {
    const populated = makeStatusGroup("SCHEDULED", 1);
    const sections = buildSections([populated], "all", "");
    for (const s of sections) {
      expect(Array.isArray(s.brandGroups)).toBe(true);
    }
  });

  it("returns a NEW array (caller can mutate without affecting helpers)", () => {
    const a = buildSections([], "active", "");
    const b = buildSections([], "active", "");
    expect(a).not.toBe(b);
  });
});

// ─── deriveAddPostArgs — used by PostPlannerTable's handleAddToStatus ──────
//
// PostPlannerTable imports this helper and feeds its output directly into
// `onRowClick`. A regression in either side fails these tests, so there is
// no parallel re-implementation in the table's own test file
// (codex-review-empty-state P3 finding).

describe("QUICK_ADD_SLOT", () => {
  it("is exactly 1000 (matches PlannerSlideout's reserved draft range)", () => {
    // Slideout-side contract: slotIndex >= 1000 → quick-add draft auto-save
    // key; < 1000 → template slot. Changing this constant requires auditing
    // PlannerSlideout's key-parsing logic.
    expect(QUICK_ADD_SLOT).toBe(1000);
    expect(QUICK_ADD_SLOT).toBeGreaterThanOrEqual(1000);
  });
});

describe("deriveAddPostArgs", () => {
  it("opens the slideout with NO campaign pre-seeded (user must pick)", () => {
    expect(deriveAddPostArgs("2026-05-23").campaignId).toBe("");
  });

  it("passes today's date so the slideout opens on the right day", () => {
    expect(deriveAddPostArgs("2026-05-23").date).toBe("2026-05-23");
  });

  it("omits a postId so the slideout opens in 'new post' mode", () => {
    expect(deriveAddPostArgs("2026-05-23").postId).toBeUndefined();
  });

  it("uses the shared QUICK_ADD_SLOT", () => {
    expect(deriveAddPostArgs("2026-05-23").slotIndex).toBe(QUICK_ADD_SLOT);
  });

  it("passes through any 'today' string without parsing it", () => {
    // We deliberately don't validate the format — the caller (PlannerTable)
    // already produces a yyyy-MM-dd string and passing through keeps this
    // helper free of date-library dependencies.
    expect(deriveAddPostArgs("not-a-date").date).toBe("not-a-date");
  });

  it("returns a fresh object on every call (no shared mutable state)", () => {
    const a = deriveAddPostArgs("2026-05-23");
    const b = deriveAddPostArgs("2026-05-23");
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});
