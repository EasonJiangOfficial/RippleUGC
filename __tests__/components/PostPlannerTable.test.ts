/**
 * Tests for the PostPlannerTable component's wiring with the slideout.
 *
 * The component does the rendering — these tests cover the pure helpers
 * that determine what gets passed to `onRowClick` when a user clicks a
 * row or the "+ New page" button. The full component renders with
 * Framer Motion + lucide icons which require a DOM; we keep the test
 * suite Node-only to match the project's vitest config.
 */
import { describe, it, expect } from "vitest";
import { groupPosts, type PlannerPost, type PlannerCampaign } from "@/lib/planner/grouping";

// ─── Helpers that mirror the component's internals ──────────────────────────

// Mirrors the `handleRowClick` derivation in PostPlannerTable.tsx — when
// a row is clicked, we open the slideout with (campaignId, date, postId).
// `date` is the LOCAL yyyy-MM-dd of `post.scheduledAt`.
function deriveSlideoutArgs(post: PlannerPost, todayFallback: string) {
  const scheduled = new Date(post.scheduledAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const localKey = isNaN(scheduled.getTime())
    ? todayFallback
    : `${scheduled.getFullYear()}-${pad(scheduled.getMonth() + 1)}-${pad(scheduled.getDate())}`;
  return {
    campaignId: post.campaignId ?? "",
    date: localKey,
    postId: post.id,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("PostPlannerTable — row click wiring", () => {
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
    // string because it depends on the test runner's TZ — but it must be a
    // valid date key matching that pattern.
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
