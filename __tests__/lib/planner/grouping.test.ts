/**
 * Tests for lib/planner/grouping.ts — the pure two-level grouping
 * logic that powers the Notion-style planner table.
 *
 * The planner now groups by `creativePhase` (NOT_STARTED -> FILMING ->
 * EDITING -> FEEDBACK -> POSTED), independent of the publishing
 * `status` enum. Tests below exercise the new axis.
 */
import { describe, it, expect } from "vitest";
import {
  groupPosts,
  coerceStatus,
  brandLabelForCampaign,
  brandGroupKey,
  deriveSlideoutArgs,
  totalViewsForPost,
  platformsForPost,
  PHASE_ORDER,
  ACTIVE_PHASES,
  type PlannerCampaign,
  type PlannerPost,
} from "@/lib/planner/grouping";

function makeCampaign(overrides: Partial<PlannerCampaign> = {}): PlannerCampaign {
  return {
    id: "cmp-1",
    name: "Personal Campaign",
    color: "#3b82f6",
    brandId: null,
    brand: null,
    ...overrides,
  };
}

function makePost(overrides: Partial<PlannerPost> = {}): PlannerPost {
  return {
    id: "post-1",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "A post",
    scheduledAt: "2026-05-23T12:00:00Z",
    campaignId: "cmp-1",
    ...overrides,
  };
}

describe("PHASE_ORDER", () => {
  it("renders left-to-right as the workflow gradient", () => {
    expect(PHASE_ORDER).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
    ]);
  });
});

describe("ACTIVE_PHASES", () => {
  it("contains every phase except POSTED", () => {
    expect(ACTIVE_PHASES.has("NOT_STARTED")).toBe(true);
    expect(ACTIVE_PHASES.has("FILMING")).toBe(true);
    expect(ACTIVE_PHASES.has("EDITING")).toBe(true);
    expect(ACTIVE_PHASES.has("FEEDBACK")).toBe(true);
    expect(ACTIVE_PHASES.has("POSTED")).toBe(false);
  });
});

describe("coerceStatus", () => {
  it("returns known PostStatus values verbatim", () => {
    expect(coerceStatus("SCHEDULED")).toBe("SCHEDULED");
    expect(coerceStatus("PUBLISHED")).toBe("PUBLISHED");
  });
  it("falls back to SCHEDULED for unknown values", () => {
    expect(coerceStatus("BOGUS")).toBe("SCHEDULED");
  });
});

describe("brandLabelForCampaign", () => {
  it("uses brand.brandName when set", () => {
    const c = makeCampaign({ brand: { id: "b-1", brandName: "Liftoff" } });
    expect(brandLabelForCampaign(c)).toBe("liftoff");
  });
  it("falls back to campaign.name", () => {
    const c = makeCampaign({ name: "MyProject" });
    expect(brandLabelForCampaign(c)).toBe("myproject");
  });
  it("returns 'uncategorized' for null", () => {
    expect(brandLabelForCampaign(null)).toBe("uncategorized");
  });
});

describe("brandGroupKey", () => {
  it("uses brandId when set", () => {
    const c = makeCampaign({ brandId: "b-1" });
    expect(brandGroupKey(c)).toBe("b-1");
  });
  it("falls back to campaign.id", () => {
    expect(brandGroupKey(makeCampaign({ id: "cmp-x" }))).toBe("cmp-x");
  });
  it("returns 'uncategorized' for null", () => {
    expect(brandGroupKey(null)).toBe("uncategorized");
  });
});

describe("groupPosts (creative-phase axis)", () => {
  it("buckets posts by creativePhase, not by status", () => {
    const c = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p1", status: "SCHEDULED", creativePhase: "FILMING" }),
      makePost({ id: "p2", status: "FAILED", creativePhase: "FILMING" }),
      makePost({ id: "p3", status: "PUBLISHED", creativePhase: "POSTED" }),
    ];
    const result = groupPosts(posts, [c]);
    expect(result).toHaveLength(2);
    expect(result[0].phase).toBe("FILMING");
    expect(result[0].totalPosts).toBe(2);
    expect(result[1].phase).toBe("POSTED");
    expect(result[1].totalPosts).toBe(1);
  });

  it("orders phase groups by PHASE_ORDER (NOT_STARTED first, POSTED last)", () => {
    const c = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p-posted", creativePhase: "POSTED" }),
      makePost({ id: "p-not-started", creativePhase: "NOT_STARTED" }),
      makePost({ id: "p-editing", creativePhase: "EDITING" }),
    ];
    const result = groupPosts(posts, [c]);
    expect(result.map((g) => g.phase)).toEqual([
      "NOT_STARTED",
      "EDITING",
      "POSTED",
    ]);
  });

  it("skips empty phase groups", () => {
    const c = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p1", creativePhase: "FILMING" }),
    ];
    const result = groupPosts(posts, [c]);
    expect(result).toHaveLength(1);
    expect(result[0].phase).toBe("FILMING");
  });

  it("treats null/missing creativePhase as NOT_STARTED", () => {
    const c = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p1", creativePhase: null }),
      makePost({ id: "p2", creativePhase: undefined }),
    ];
    const result = groupPosts(posts, [c]);
    expect(result).toHaveLength(1);
    expect(result[0].phase).toBe("NOT_STARTED");
    expect(result[0].totalPosts).toBe(2);
  });

  it("sub-groups posts by brand label inside a phase", () => {
    const c1 = makeCampaign({ id: "c1", brand: { id: "b1", brandName: "Liftoff" }, brandId: "b1" });
    const c2 = makeCampaign({ id: "c2", brand: { id: "b2", brandName: "Phrasly" }, brandId: "b2" });
    const posts: PlannerPost[] = [
      makePost({ id: "p1", campaignId: "c1", creativePhase: "FILMING" }),
      makePost({ id: "p2", campaignId: "c2", creativePhase: "FILMING" }),
    ];
    const result = groupPosts(posts, [c1, c2]);
    expect(result[0].brandGroups).toHaveLength(2);
    expect(result[0].brandGroups.map((b) => b.label).sort()).toEqual([
      "liftoff",
      "phrasly",
    ]);
  });

  it("sorts posts within a brand by scheduledAt DESC (newest first)", () => {
    const c = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "old", scheduledAt: "2026-05-01T12:00:00Z" }),
      makePost({ id: "new", scheduledAt: "2026-05-23T12:00:00Z" }),
      makePost({ id: "mid", scheduledAt: "2026-05-10T12:00:00Z" }),
    ];
    const result = groupPosts(posts, [c]);
    expect(result[0].brandGroups[0].posts.map((p) => p.id)).toEqual([
      "new",
      "mid",
      "old",
    ]);
  });

  // Hardening #9 — duplicate sortOrders are an accepted transient
  // (computeSortOrder can hand out the same value to two neighbours, and
  // the draft route's Date.now()-based seed can collide outright), and
  // scheduledAt can tie too (same scheduled slot). Before the fix, a full
  // tie fell through to whatever order Postgres/the input array happened
  // to be in — not guaranteed stable between polls. Prove the id
  // tiebreak makes the within-brand order deterministic regardless of
  // input order and stable across repeated calls.
  it("full sortOrder+scheduledAt tie within a brand → stable id-ascending order", () => {
    const c = makeCampaign();
    const tiedAt = "2026-05-15T00:00:00Z";
    const p1 = makePost({ id: "post-1", scheduledAt: tiedAt, sortOrder: 5 });
    const p2 = makePost({ id: "post-2", scheduledAt: tiedAt, sortOrder: 5 });
    const p3 = makePost({ id: "post-3", scheduledAt: tiedAt, sortOrder: 5 });

    const expected = ["post-1", "post-2", "post-3"];

    // Shuffled input orders — the fix must not depend on incoming order.
    expect(
      groupPosts([p1, p2, p3], [c])[0].brandGroups[0].posts.map((p) => p.id),
    ).toEqual(expected);
    expect(
      groupPosts([p3, p2, p1], [c])[0].brandGroups[0].posts.map((p) => p.id),
    ).toEqual(expected);
    expect(
      groupPosts([p2, p3, p1], [c])[0].brandGroups[0].posts.map((p) => p.id),
    ).toEqual(expected);

    // Repeated calls with the same input must keep landing on the same
    // order (this is the "varies between polls" symptom from the bug).
    for (let i = 0; i < 5; i++) {
      expect(
        groupPosts([p3, p1, p2], [c])[0].brandGroups[0].posts.map((p) => p.id),
      ).toEqual(expected);
    }
  });
});

describe("deriveSlideoutArgs", () => {
  it("formats scheduledAt as local yyyy-MM-dd", () => {
    const p = makePost({ scheduledAt: "2026-05-23T12:00:00Z", campaignId: "c1" });
    const args = deriveSlideoutArgs(p, "2026-01-01");
    expect(args.campaignId).toBe("c1");
    expect(args.postId).toBe("post-1");
    // We don't assert the literal date because it depends on the test
    // runner's timezone — just check the shape.
    expect(args.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("falls back to todayFallback for unparsable dates", () => {
    const p = makePost({ scheduledAt: "not-a-date" });
    expect(deriveSlideoutArgs(p, "2026-01-01").date).toBe("2026-01-01");
  });

  it("uses empty string for missing campaignId", () => {
    const p = makePost({ campaignId: null });
    expect(deriveSlideoutArgs(p, "2026-01-01").campaignId).toBe("");
  });
});

describe("totalViewsForPost", () => {
  it("takes the best platform's views, never the sum (owner 2026-11-03)", () => {
    const p = makePost({
      targets: [
        { viewCount: 100, connectedAccount: { platform: "instagram" } },
        { viewCount: 250, connectedAccount: { platform: "tiktok" } },
        { viewCount: null, connectedAccount: { platform: "youtube" } },
      ],
    });
    expect(totalViewsForPost(p)).toBe(250);
  });
  it("a 505 / 662 cross-post shows 662; a single platform is unchanged", () => {
    const two = makePost({
      targets: [
        { viewCount: 505, connectedAccount: { platform: "tiktok" } },
        { viewCount: 662, connectedAccount: { platform: "youtube" } },
      ],
    });
    expect(totalViewsForPost(two)).toBe(662);
    const one = makePost({ targets: [{ viewCount: 505, connectedAccount: { platform: "tiktok" } }] });
    expect(totalViewsForPost(one)).toBe(505);
  });
  it("returns 0 for empty targets", () => {
    expect(totalViewsForPost(makePost())).toBe(0);
  });
});

describe("platformsForPost", () => {
  it("returns sorted unique platform names", () => {
    const p = makePost({
      targets: [
        { viewCount: 0, connectedAccount: { platform: "tiktok" } },
        { viewCount: 0, connectedAccount: { platform: "instagram" } },
        { viewCount: 0, connectedAccount: { platform: "instagram" } },
      ],
    });
    expect(platformsForPost(p)).toEqual(["instagram", "tiktok"]);
  });
});
