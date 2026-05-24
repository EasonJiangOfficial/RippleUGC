/**
 * Tests for lib/planner/grouping.ts — the pure two-level grouping
 * logic that powers the Notion-style planner table.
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
  STATUS_ORDER,
  ACTIVE_STATUSES,
  type PlannerCampaign,
  type PlannerPost,
} from "@/lib/planner/grouping";

// ─── Fixtures ───────────────────────────────────────────────────────────────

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
    description: "Test post",
    scheduledAt: new Date("2026-06-01T12:00:00Z").toISOString(),
    campaignId: "cmp-1",
    ...overrides,
  };
}

// ─── coerceStatus ───────────────────────────────────────────────────────────

describe("coerceStatus", () => {
  it("returns the value when it matches a known PostStatus", () => {
    expect(coerceStatus("PUBLISHED")).toBe("PUBLISHED");
    expect(coerceStatus("SCHEDULED")).toBe("SCHEDULED");
    expect(coerceStatus("PENDING_APPROVAL")).toBe("PENDING_APPROVAL");
  });

  it("falls back to SCHEDULED for unknown values", () => {
    expect(coerceStatus("BOGUS")).toBe("SCHEDULED");
    expect(coerceStatus("")).toBe("SCHEDULED");
  });
});

// ─── brandLabelForCampaign ──────────────────────────────────────────────────

describe("brandLabelForCampaign", () => {
  it("uses brand.brandName when set, lowercased", () => {
    const campaign = makeCampaign({
      name: "ignored",
      brandId: "brand-1",
      brand: { id: "brand-1", brandName: "Liftoff" },
    });
    expect(brandLabelForCampaign(campaign)).toBe("liftoff");
  });

  it("falls back to campaign.name when brand is null", () => {
    const campaign = makeCampaign({ name: "Phrasly" });
    expect(brandLabelForCampaign(campaign)).toBe("phrasly");
  });

  it("ignores whitespace-only brand names", () => {
    const campaign = makeCampaign({
      name: "FallbackName",
      brand: { id: "b", brandName: "   " },
    });
    expect(brandLabelForCampaign(campaign)).toBe("fallbackname");
  });

  it("returns 'uncategorized' when the campaign is null/undefined", () => {
    expect(brandLabelForCampaign(null)).toBe("uncategorized");
    expect(brandLabelForCampaign(undefined)).toBe("uncategorized");
  });
});

// ─── brandGroupKey ──────────────────────────────────────────────────────────

describe("brandGroupKey", () => {
  it("uses brandId for brand campaigns (so multiple campaigns merge)", () => {
    const campaign = makeCampaign({ id: "cmp-1", brandId: "brand-XYZ" });
    expect(brandGroupKey(campaign)).toBe("brand-XYZ");
  });

  it("falls back to campaign.id when no brandId is set", () => {
    const campaign = makeCampaign({ id: "cmp-personal", brandId: null });
    expect(brandGroupKey(campaign)).toBe("cmp-personal");
  });

  it("returns 'uncategorized' for null campaign", () => {
    expect(brandGroupKey(null)).toBe("uncategorized");
  });
});

// ─── groupPosts ─────────────────────────────────────────────────────────────

describe("groupPosts — top-level status grouping", () => {
  it("returns an empty array for empty input", () => {
    expect(groupPosts([], [])).toEqual([]);
  });

  it("groups posts by status in STATUS_ORDER", () => {
    const campaign = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p1", status: "PUBLISHED" }),
      makePost({ id: "p2", status: "SCHEDULED" }),
      makePost({ id: "p3", status: "PUBLISHING" }),
    ];
    const result = groupPosts(posts, [campaign]);
    expect(result.map((g) => g.status)).toEqual([
      "PUBLISHING",
      "SCHEDULED",
      "PUBLISHED",
    ]);
  });

  it("skips status groups that have no posts (no empty buckets)", () => {
    const campaign = makeCampaign();
    const posts: PlannerPost[] = [makePost({ status: "SCHEDULED" })];
    const result = groupPosts(posts, [campaign]);
    expect(result.map((g) => g.status)).toEqual(["SCHEDULED"]);
    // No FAILED, PUBLISHED, etc. in the output.
    expect(result.length).toBe(1);
  });

  it("reports totalPosts correctly per status", () => {
    const campaign = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p1", status: "SCHEDULED" }),
      makePost({ id: "p2", status: "SCHEDULED" }),
      makePost({ id: "p3", status: "SCHEDULED" }),
      makePost({ id: "p4", status: "PUBLISHED" }),
    ];
    const result = groupPosts(posts, [campaign]);
    const scheduled = result.find((g) => g.status === "SCHEDULED");
    const published = result.find((g) => g.status === "PUBLISHED");
    expect(scheduled?.totalPosts).toBe(3);
    expect(published?.totalPosts).toBe(1);
  });

  it("coerces unknown statuses to SCHEDULED (no silent drop)", () => {
    const campaign = makeCampaign();
    const posts: PlannerPost[] = [makePost({ status: "GARBAGE" })];
    const result = groupPosts(posts, [campaign]);
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe("SCHEDULED");
    expect(result[0].totalPosts).toBe(1);
  });
});

describe("groupPosts — second-level brand grouping", () => {
  it("merges multiple campaigns sharing a brandId into ONE brand group", () => {
    const campA: PlannerCampaign = makeCampaign({
      id: "cmp-A",
      name: "Brand A · Campaign 1",
      brandId: "brand-X",
      brand: { id: "brand-X", brandName: "Liftoff" },
    });
    const campB: PlannerCampaign = makeCampaign({
      id: "cmp-B",
      name: "Brand A · Campaign 2",
      brandId: "brand-X",
      brand: { id: "brand-X", brandName: "Liftoff" },
    });
    const posts: PlannerPost[] = [
      makePost({ id: "p1", campaignId: "cmp-A", status: "SCHEDULED" }),
      makePost({ id: "p2", campaignId: "cmp-B", status: "SCHEDULED" }),
    ];
    const result = groupPosts(posts, [campA, campB]);
    expect(result).toHaveLength(1);
    expect(result[0].brandGroups).toHaveLength(1);
    expect(result[0].brandGroups[0].label).toBe("liftoff");
    expect(result[0].brandGroups[0].posts.map((p) => p.id).sort()).toEqual([
      "p1",
      "p2",
    ]);
  });

  it("creates SEPARATE brand groups for personal campaigns (no brandId)", () => {
    const campA = makeCampaign({ id: "cmp-A", name: "Liftoff", brandId: null });
    const campB = makeCampaign({ id: "cmp-B", name: "Phrasly", brandId: null });
    const posts: PlannerPost[] = [
      makePost({ id: "p1", campaignId: "cmp-A", status: "SCHEDULED" }),
      makePost({ id: "p2", campaignId: "cmp-B", status: "SCHEDULED" }),
    ];
    const result = groupPosts(posts, [campA, campB]);
    expect(result).toHaveLength(1);
    expect(result[0].brandGroups).toHaveLength(2);
    expect(result[0].brandGroups.map((g) => g.label)).toEqual([
      "liftoff",
      "phrasly",
    ]);
  });

  it("sorts brand groups alphabetically within a status", () => {
    const campA = makeCampaign({ id: "cmp-A", name: "zebra" });
    const campB = makeCampaign({ id: "cmp-B", name: "apple" });
    const campC = makeCampaign({ id: "cmp-C", name: "mango" });
    const posts: PlannerPost[] = [
      makePost({ id: "p1", campaignId: "cmp-A", status: "SCHEDULED" }),
      makePost({ id: "p2", campaignId: "cmp-B", status: "SCHEDULED" }),
      makePost({ id: "p3", campaignId: "cmp-C", status: "SCHEDULED" }),
    ];
    const result = groupPosts(posts, [campA, campB, campC]);
    expect(result[0].brandGroups.map((g) => g.label)).toEqual([
      "apple",
      "mango",
      "zebra",
    ]);
  });

  it("sorts posts within a brand by scheduledAt DESC", () => {
    const campaign = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "older", campaignId: "cmp-1", scheduledAt: new Date("2026-06-01").toISOString() }),
      makePost({ id: "newer", campaignId: "cmp-1", scheduledAt: new Date("2026-07-01").toISOString() }),
      makePost({ id: "mid", campaignId: "cmp-1", scheduledAt: new Date("2026-06-15").toISOString() }),
    ];
    const result = groupPosts(posts, [campaign]);
    expect(result[0].brandGroups[0].posts.map((p) => p.id)).toEqual([
      "newer",
      "mid",
      "older",
    ]);
  });

  it("puts posts with no campaign (campaignId=null) under an Uncategorized group", () => {
    const campaign = makeCampaign();
    const posts: PlannerPost[] = [
      makePost({ id: "p1", campaignId: null, status: "SCHEDULED" }),
      makePost({ id: "p2", campaignId: "cmp-1", status: "SCHEDULED" }),
    ];
    const result = groupPosts(posts, [campaign]);
    const labels = result[0].brandGroups.map((g) => g.label).sort();
    expect(labels).toContain("uncategorized");
    expect(labels).toContain("personal campaign");
  });

  it("uses campaign color for the brand-group dot", () => {
    const campaign = makeCampaign({ color: "#ff00aa" });
    const posts: PlannerPost[] = [makePost()];
    const result = groupPosts(posts, [campaign]);
    expect(result[0].brandGroups[0].color).toBe("#ff00aa");
  });
});

// ─── totalViewsForPost / platformsForPost ───────────────────────────────────

describe("totalViewsForPost", () => {
  it("returns 0 when there are no targets", () => {
    expect(totalViewsForPost(makePost())).toBe(0);
  });
  it("sums viewCount across all targets, treating null as 0", () => {
    const post = makePost({
      targets: [
        { viewCount: 100, connectedAccount: { platform: "INSTAGRAM" } },
        { viewCount: 250, connectedAccount: { platform: "TIKTOK" } },
        { viewCount: null, connectedAccount: { platform: "YOUTUBE" } },
      ],
    });
    expect(totalViewsForPost(post)).toBe(350);
  });
});

describe("platformsForPost", () => {
  it("returns a unique, sorted, lowercased list of platforms", () => {
    const post = makePost({
      targets: [
        { viewCount: 0, connectedAccount: { platform: "TIKTOK" } },
        { viewCount: 0, connectedAccount: { platform: "INSTAGRAM" } },
        { viewCount: 0, connectedAccount: { platform: "TIKTOK" } },
      ],
    });
    expect(platformsForPost(post)).toEqual(["instagram", "tiktok"]);
  });

  it("returns empty array when targets are missing or empty", () => {
    expect(platformsForPost(makePost())).toEqual([]);
    expect(platformsForPost(makePost({ targets: [] }))).toEqual([]);
  });

  it("skips targets with no connectedAccount", () => {
    const post = makePost({
      targets: [
        { viewCount: 0, connectedAccount: null },
        { viewCount: 0, connectedAccount: { platform: "TIKTOK" } },
      ],
    });
    expect(platformsForPost(post)).toEqual(["tiktok"]);
  });
});

// ─── STATUS_ORDER / ACTIVE_STATUSES exports ─────────────────────────────────

describe("STATUS_ORDER + ACTIVE_STATUSES", () => {
  it("STATUS_ORDER starts with active statuses", () => {
    expect(STATUS_ORDER[0]).toBe("PUBLISHING");
    expect(STATUS_ORDER[1]).toBe("SCHEDULED");
    expect(STATUS_ORDER[2]).toBe("PENDING_APPROVAL");
  });

  it("STATUS_ORDER ends with terminal statuses", () => {
    const tail = STATUS_ORDER.slice(-4);
    expect(tail).toContain("FAILED");
    expect(tail).toContain("CANCELLED");
    expect(tail).toContain("REJECTED");
  });

  it("ACTIVE_STATUSES contains exactly the actionable states", () => {
    expect(ACTIVE_STATUSES.has("SCHEDULED")).toBe(true);
    expect(ACTIVE_STATUSES.has("PUBLISHING")).toBe(true);
    expect(ACTIVE_STATUSES.has("PENDING_APPROVAL")).toBe(true);
    expect(ACTIVE_STATUSES.has("PUBLISHED")).toBe(false);
    expect(ACTIVE_STATUSES.has("FAILED")).toBe(false);
    expect(ACTIVE_STATUSES.has("CANCELLED")).toBe(false);
  });
});

// ─── deriveSlideoutArgs ─────────────────────────────────────────────────────

describe("deriveSlideoutArgs", () => {
  it("returns a yyyy-MM-dd date in local time", () => {
    const post: PlannerPost = makePost({
      scheduledAt: "2026-07-15T18:30:00.000Z",
    });
    const args = deriveSlideoutArgs(post, "2026-05-22");
    expect(args.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("uses the fallback when scheduledAt cannot be parsed", () => {
    const post: PlannerPost = makePost({ scheduledAt: "not-a-real-date" });
    expect(deriveSlideoutArgs(post, "2026-05-22").date).toBe("2026-05-22");
  });

  it("passes through campaignId or empty string", () => {
    expect(
      deriveSlideoutArgs(makePost({ campaignId: "cmp-1" }), "2026-05-22")
        .campaignId,
    ).toBe("cmp-1");
    expect(
      deriveSlideoutArgs(makePost({ campaignId: null }), "2026-05-22")
        .campaignId,
    ).toBe("");
  });

  it("passes the post id verbatim", () => {
    const args = deriveSlideoutArgs(
      makePost({ id: "weird/post:id?" }),
      "2026-05-22",
    );
    expect(args.postId).toBe("weird/post:id?");
  });
});
