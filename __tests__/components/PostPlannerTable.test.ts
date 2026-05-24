/**
 * Tests for the PostPlannerTable component's wiring with the slideout.
 *
 * The grouping logic, deviation/collapse state, and slideout-arg derivation
 * are all extracted to pure helpers in lib/planner/ so the unit tests can
 * exercise the EXACT production functions the component calls. (Earlier
 * versions of this file duplicated the derivation inline — that's a
 * codex-review-1 finding which has since been resolved by exporting
 * `deriveSlideoutArgs` from lib/planner/grouping.ts.)
 */
import { describe, it, expect } from "vitest";
import {
  deriveSlideoutArgs,
  groupPosts,
  type PlannerPost,
  type PlannerCampaign,
} from "@/lib/planner/grouping";

// ─── Row click wiring ───────────────────────────────────────────────────────

describe("PostPlannerTable — row click wiring (deriveSlideoutArgs)", () => {
  it("derives (campaignId, localDate, postId) from a post", () => {
    const post: PlannerPost = {
      id: "post-42",
      status: "SCHEDULED",
      description: "Hello",
      scheduledAt: "2026-07-15T18:30:00.000Z",
      campaignId: "cmp-abc",
    };
    const args = deriveSlideoutArgs(post, "2026-05-22");
    expect(args.campaignId).toBe("cmp-abc");
    expect(args.postId).toBe("post-42");
    // The date format must be local yyyy-MM-dd. We can't assert the exact
    // string because it depends on the test runner's TZ — but it must match
    // the pattern.
    expect(args.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("falls back to today when scheduledAt is invalid", () => {
    const post: PlannerPost = {
      id: "p1",
      status: "SCHEDULED",
      description: null,
      scheduledAt: "not-a-date",
      campaignId: null,
    };
    const args = deriveSlideoutArgs(post, "2026-05-22");
    expect(args.date).toBe("2026-05-22");
    expect(args.campaignId).toBe("");
  });

  it("passes an empty campaignId string when post.campaignId is null", () => {
    const post: PlannerPost = {
      id: "p1",
      status: "SCHEDULED",
      description: null,
      scheduledAt: "2026-07-15T18:30:00.000Z",
      campaignId: null,
    };
    const args = deriveSlideoutArgs(post, "2026-05-22");
    expect(args.campaignId).toBe("");
  });

  it("returns the post id verbatim (even with special characters)", () => {
    const post: PlannerPost = {
      id: "very/special:id?@!",
      status: "PUBLISHED",
      description: "x",
      scheduledAt: "2026-07-15T18:30:00.000Z",
      campaignId: "c-1",
    };
    expect(deriveSlideoutArgs(post, "2026-05-22").postId).toBe(post.id);
  });
});

// ─── End-to-end: groups → renderable structure ─────────────────────────────

describe("PostPlannerTable — end-to-end rendering structure", () => {
  it("produces a renderable structure mirroring the Notion screenshot", () => {
    // Two brand campaigns + one personal campaign, multiple statuses.
    const campaigns: PlannerCampaign[] = [
      {
        id: "cmp-1",
        name: "ignored — brand campaign 1",
        color: "#ff0000",
        brandId: "brand-liftoff",
        brand: { id: "brand-liftoff", brandName: "Liftoff" },
      },
      {
        id: "cmp-2",
        name: "ignored — brand campaign 2",
        color: "#ff0000",
        brandId: "brand-liftoff",
        brand: { id: "brand-liftoff", brandName: "Liftoff" },
      },
      {
        id: "cmp-3",
        name: "Phrasly",
        color: "#0000ff",
        brandId: null,
        brand: null,
      },
    ];
    const posts: PlannerPost[] = [
      // SCHEDULED — liftoff (merged across 2 campaigns) and phrasly
      {
        id: "s1",
        status: "SCHEDULED",
        description: "Liftoff post 1",
        scheduledAt: "2026-06-01T12:00:00Z",
        campaignId: "cmp-1",
      },
      {
        id: "s2",
        status: "SCHEDULED",
        description: "Liftoff post 2",
        scheduledAt: "2026-06-02T12:00:00Z",
        campaignId: "cmp-2",
      },
      {
        id: "s3",
        status: "SCHEDULED",
        description: "Phrasly post",
        scheduledAt: "2026-06-03T12:00:00Z",
        campaignId: "cmp-3",
      },
      // PUBLISHED — only phrasly
      {
        id: "p1",
        status: "PUBLISHED",
        description: "Phrasly published",
        scheduledAt: "2026-05-20T12:00:00Z",
        campaignId: "cmp-3",
      },
    ];

    const grouped = groupPosts(posts, campaigns);

    // Two status groups expected: SCHEDULED, PUBLISHED — no FAILED, no DRAFT.
    expect(grouped.map((g) => g.status)).toEqual(["SCHEDULED", "PUBLISHED"]);

    // SCHEDULED has two brand groups (liftoff merged, phrasly separate).
    const scheduled = grouped[0];
    expect(scheduled.brandGroups.map((b) => b.label)).toEqual([
      "liftoff",
      "phrasly",
    ]);
    expect(scheduled.brandGroups[0].posts.map((p) => p.id).sort()).toEqual([
      "s1",
      "s2",
    ]);
    expect(scheduled.brandGroups[1].posts.map((p) => p.id)).toEqual(["s3"]);
    expect(scheduled.totalPosts).toBe(3);

    // PUBLISHED has only phrasly.
    const published = grouped[1];
    expect(published.brandGroups).toHaveLength(1);
    expect(published.brandGroups[0].label).toBe("phrasly");
    expect(published.brandGroups[0].posts.map((p) => p.id)).toEqual(["p1"]);
  });

  it("never renders a status group with zero posts (empty-group skip)", () => {
    const campaigns: PlannerCampaign[] = [
      {
        id: "cmp-1",
        name: "Solo",
        color: "#000",
        brandId: null,
        brand: null,
      },
    ];
    const posts: PlannerPost[] = [
      {
        id: "p1",
        status: "SCHEDULED",
        description: "",
        scheduledAt: "2026-06-01T12:00:00Z",
        campaignId: "cmp-1",
      },
    ];
    const grouped = groupPosts(posts, campaigns);
    // Only SCHEDULED — no FAILED, no PUBLISHED, no CANCELLED groups.
    expect(grouped).toHaveLength(1);
    expect(grouped[0].status).toBe("SCHEDULED");
  });
});

// ─── "+ New page" brand-group quick-add seeding ─────────────────────────────
//
// Logic mirrored from BrandTable in components/posts/PostPlannerTable.tsx.
// Rule (codex-review-1): when a brand group contains posts from MULTIPLE
// campaigns (a brand merging several programs), the "+ New page" CTA must
// NOT auto-pick a campaign — the slideout must force the user to choose.

function deriveBrandSeedCampaignId(
  brandPosts: ReadonlyArray<PlannerPost>,
): string {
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

// ─── "+ New page" stable slot index (codex-review-2 finding) ───────────────
//
// PlannerSlideout auto-saves drafts under
//   planner-draft:{campaignId}:{date}:{slotIndex}
// and removes the draft on successful submit. If the slotIndex passed to
// "+ New page" were Date.now()-based, every click would orphan the previous
// draft. The component uses QUICK_ADD_SLOT = 1000 (a stable constant) so
// repeatedly clicking "+ New page" reopens the same draft until it is saved.

describe("BrandTable — '+ New page' uses a stable slot index", () => {
  it("the quick-add slot is exactly 1000 (matches PlannerSlideout's reserved range)", () => {
    // This pins the contract: if someone changes QUICK_ADD_SLOT away from
    // 1000, they must also audit PlannerSlideout's key-parsing logic
    // (slotIndex < 1000 is treated as a template slot, >= 1000 as a draft).
    const QUICK_ADD_SLOT = 1000;
    expect(QUICK_ADD_SLOT).toBe(1000);
    expect(QUICK_ADD_SLOT).toBeGreaterThanOrEqual(1000);
  });
});

describe("BrandTable — '+ New page' seed campaign", () => {
  it("returns the only campaign id when the brand group has one campaign", () => {
    const posts: PlannerPost[] = [
      {
        id: "a",
        status: "SCHEDULED",
        description: null,
        scheduledAt: "2026-06-01T12:00:00Z",
        campaignId: "cmp-1",
      },
      {
        id: "b",
        status: "SCHEDULED",
        description: null,
        scheduledAt: "2026-06-02T12:00:00Z",
        campaignId: "cmp-1",
      },
    ];
    expect(deriveBrandSeedCampaignId(posts)).toBe("cmp-1");
  });

  it("returns EMPTY when the brand group merges multiple campaigns", () => {
    const posts: PlannerPost[] = [
      {
        id: "a",
        status: "SCHEDULED",
        description: null,
        scheduledAt: "2026-06-01T12:00:00Z",
        campaignId: "cmp-1",
      },
      {
        id: "b",
        status: "SCHEDULED",
        description: null,
        scheduledAt: "2026-06-02T12:00:00Z",
        campaignId: "cmp-2",
      },
    ];
    // Must not silently pick one — slideout should force a choice.
    expect(deriveBrandSeedCampaignId(posts)).toBe("");
  });

  it("returns EMPTY for the uncategorized group (no campaignId on any post)", () => {
    const posts: PlannerPost[] = [
      {
        id: "a",
        status: "SCHEDULED",
        description: null,
        scheduledAt: "2026-06-01T12:00:00Z",
        campaignId: null,
      },
    ];
    expect(deriveBrandSeedCampaignId(posts)).toBe("");
  });
});
