/**
 * Tests for `getCreatorFeedback` — the "Feedback Received" read path
 * (redesign Phase 1).
 *
 * The prisma mocks below are DELIBERATELY "smart" (they actually filter by
 * the `where` clause the code passes in, like a mini in-memory DB) rather
 * than dumb `mockResolvedValue` stubs — a dumb stub can't fail when the
 * creator-scoping predicate is dropped, so it would never catch the exact
 * cross-tenant regression this module exists to prevent. This is also the
 * mutation-smoke target: dropping `where.userId` (rejections) or
 * `where.scheduledPost.userId` (revisions) turns the cross-tenant test RED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
  postRevisionEvent: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getCreatorFeedback } from "@/lib/creator/feedback";

interface FakeRejectedPost {
  id: string;
  userId: string;
  status: string;
  description: string | null;
  rejectionReason: string | null;
  updatedAt: Date;
  campaign: {
    id: string;
    name: string;
    brandId: string | null;
    brand: { orgType: string } | null;
  } | null;
  approvalRecords: { status: string; decidedByName: string | null; decidedAt: Date | null }[];
}

interface FakeRevisionEvent {
  id: string;
  source: string;
  note: string | null;
  createdAt: Date;
  scheduledPost: {
    id: string;
    userId: string;
    description: string | null;
    campaign: FakeRejectedPost["campaign"];
  };
}

const ALL_REJECTED_POSTS: FakeRejectedPost[] = [
  {
    id: "post-a1",
    userId: "creator-a",
    status: "REJECTED",
    description: "Creator A's rejected post",
    rejectionReason: "Lighting is too dark",
    updatedAt: new Date("2026-07-01T10:00:00Z"),
    campaign: { id: "camp-1", name: "Summer Drop", brandId: "brand-1", brand: { orgType: "BRAND" } },
    approvalRecords: [
      { status: "REJECTED", decidedByName: "Jane (Brand)", decidedAt: new Date("2026-07-01T10:05:00Z") },
    ],
  },
  {
    id: "post-a2",
    userId: "creator-a",
    status: "REJECTED",
    description: "Creator A's community post",
    rejectionReason: null,
    updatedAt: new Date("2026-06-20T10:00:00Z"),
    campaign: { id: "camp-2", name: "Community Cohort", brandId: "brand-2", brand: { orgType: "COMMUNITY" } },
    approvalRecords: [],
  },
  {
    id: "post-b1",
    userId: "creator-b",
    status: "REJECTED",
    description: "Creator B's rejected post — must NEVER appear for creator-a",
    rejectionReason: "Off-brand",
    updatedAt: new Date("2026-07-05T10:00:00Z"),
    campaign: { id: "camp-3", name: "B's Campaign", brandId: "brand-3", brand: { orgType: "BRAND" } },
    approvalRecords: [
      { status: "REJECTED", decidedByName: "B's Reviewer", decidedAt: new Date("2026-07-05T10:00:00Z") },
    ],
  },
];

const ALL_REVISION_EVENTS: FakeRevisionEvent[] = [
  {
    id: "ev-a1",
    source: "VA_BRAND",
    note: "Please retake with better lighting",
    createdAt: new Date("2026-07-03T09:00:00Z"),
    scheduledPost: { id: "post-a3", userId: "creator-a", description: "A's editing post", campaign: null },
  },
  {
    id: "ev-a2-self",
    source: "CREATOR",
    note: null,
    createdAt: new Date("2026-07-04T09:00:00Z"),
    scheduledPost: { id: "post-a4", userId: "creator-a", description: "A's self-revision", campaign: null },
  },
  {
    id: "ev-b1",
    source: "VA_BRAND",
    note: "Fix the caption typo — must NEVER appear for creator-a",
    createdAt: new Date("2026-07-06T09:00:00Z"),
    scheduledPost: { id: "post-b2", userId: "creator-b", description: "B's editing post", campaign: null },
  },
];

beforeEach(() => {
  vi.clearAllMocks();

  mockPrisma.scheduledPost.findMany.mockImplementation(
    async (args: { where: { userId: string; status: string } }) => {
      const { userId, status } = args.where;
      return ALL_REJECTED_POSTS.filter((p) => p.userId === userId && p.status === status);
    },
  );

  mockPrisma.postRevisionEvent.findMany.mockImplementation(
    async (args: {
      where: { source: string; note: { not: null }; scheduledPost: { userId: string } };
    }) => {
      const { source, scheduledPost } = args.where;
      return ALL_REVISION_EVENTS.filter(
        (e) => e.source === source && e.note !== null && e.scheduledPost.userId === scheduledPost.userId,
      );
    },
  );
});

describe("getCreatorFeedback", () => {
  it("returns an empty array when the creator has no rejections and no revision events", async () => {
    const items = await getCreatorFeedback("creator-nobody");
    expect(items).toEqual([]);
  });

  it("CROSS-TENANT: creator A never sees creator B's rejection or revision feedback", async () => {
    const items = await getCreatorFeedback("creator-a");
    expect(items.some((i) => i.postId === "post-b1")).toBe(false);
    expect(items.some((i) => i.postId === "post-b2")).toBe(false);
    expect(items.some((i) => i.message?.includes("must NEVER appear"))).toBe(false);
  });

  it("scopes the rejection query to the caller's own userId + status REJECTED", async () => {
    await getCreatorFeedback("creator-a");
    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "creator-a", status: "REJECTED" } }),
    );
  });

  it("scopes the revision-event query via the scheduledPost relation + VA_BRAND + non-null note", async () => {
    await getCreatorFeedback("creator-a");
    expect(mockPrisma.postRevisionEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          source: "VA_BRAND",
          note: { not: null },
          scheduledPost: { userId: "creator-a" },
        },
      }),
    );
  });

  it("excludes a CREATOR-sourced self-revision even though it belongs to the same creator", async () => {
    const items = await getCreatorFeedback("creator-a");
    expect(items.some((i) => i.postId === "post-a4")).toBe(false);
  });

  it("maps a rejection with a decided ApprovalRecord to REJECTION with author/campaign/brand-sponsor fields", async () => {
    const items = await getCreatorFeedback("creator-a");
    const item = items.find((i) => i.postId === "post-a1");
    expect(item).toEqual({
      id: "rejection:post-a1",
      postId: "post-a1",
      type: "REJECTION",
      postDescription: "Creator A's rejected post",
      campaignId: "camp-1",
      campaignName: "Summer Drop",
      isBrandSponsored: true,
      message: "Lighting is too dark",
      authorName: "Jane (Brand)",
      createdAt: "2026-07-01T10:05:00.000Z",
    });
  });

  it("a COMMUNITY-org campaign maps isBrandSponsored=false (Ripple team feedback copy)", async () => {
    const items = await getCreatorFeedback("creator-a");
    const item = items.find((i) => i.postId === "post-a2");
    expect(item?.isBrandSponsored).toBe(false);
    expect(item?.message).toBeNull();
    // No decided ApprovalRecord → falls back to the post's updatedAt, no author.
    expect(item?.authorName).toBeNull();
    expect(item?.createdAt).toBe("2026-06-20T10:00:00.000Z");
  });

  it("a stale APPROVED record is never attributed to the rejection (falls back to updatedAt/null author)", async () => {
    const staleApproved: FakeRejectedPost = {
      id: "post-a5",
      userId: "creator-a",
      status: "REJECTED",
      description: "Resubmitted then rejected again",
      rejectionReason: "Still off-brand",
      updatedAt: new Date("2026-07-10T00:00:00Z"),
      campaign: null,
      approvalRecords: [{ status: "APPROVED", decidedByName: "Stale Approver", decidedAt: new Date("2026-06-01T00:00:00Z") }],
    };
    mockPrisma.scheduledPost.findMany.mockImplementation(async () => [staleApproved]);

    const items = await getCreatorFeedback("creator-a");
    expect(items[0].authorName).toBeNull();
    expect(items[0].createdAt).toBe("2026-07-10T00:00:00.000Z");
  });

  it("maps a VA_BRAND revision event to REVISION_REQUEST with a null author (mirrors editor planner's note field)", async () => {
    const items = await getCreatorFeedback("creator-a");
    const item = items.find((i) => i.postId === "post-a3");
    expect(item).toEqual({
      id: "revision:ev-a1",
      postId: "post-a3",
      type: "REVISION_REQUEST",
      postDescription: "A's editing post",
      campaignId: null,
      campaignName: null,
      isBrandSponsored: false,
      message: "Please retake with better lighting",
      authorName: null,
      createdAt: "2026-07-03T09:00:00.000Z",
    });
  });

  it("sorts every item across BOTH sources newest-first", async () => {
    const items = await getCreatorFeedback("creator-a");
    const dates = items.map((i) => new Date(i.createdAt).getTime());
    const sorted = [...dates].sort((a, b) => b - a);
    expect(dates).toEqual(sorted);
    // post-a1 (2026-07-01) is older than ev-a1 (2026-07-03) — the revision
    // item must sort ABOVE the rejection despite coming from a second query.
    expect(items[0].postId).toBe("post-a3");
  });
});
