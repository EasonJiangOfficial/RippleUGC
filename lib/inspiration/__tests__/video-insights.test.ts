/**
 * Tests for lib/inspiration/video-insights.ts — the field-availability rules
 * behind VideoInsightsPanel. Prisma is fully mocked; the pure helpers
 * (extractHashtags/computeEngagementRate) get direct unit coverage, and
 * getVideoInsights is exercised end-to-end per source with a mocked prisma
 * client standing in for both tables.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  publicCreatorVideoFindUniqueMock,
  publicCreatorVideoCountMock,
  trendingFormatExampleVideoFindUniqueMock,
} = vi.hoisted(() => ({
  publicCreatorVideoFindUniqueMock: vi.fn(),
  publicCreatorVideoCountMock: vi.fn(),
  trendingFormatExampleVideoFindUniqueMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      findUnique: publicCreatorVideoFindUniqueMock,
      count: publicCreatorVideoCountMock,
    },
    trendingFormatExampleVideo: {
      findUnique: trendingFormatExampleVideoFindUniqueMock,
    },
  },
}));

import {
  extractHashtags,
  computeEngagementRate,
  getVideoInsights,
} from "@/lib/inspiration/video-insights";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("extractHashtags", () => {
  it("returns [] for null/undefined/empty caption", () => {
    expect(extractHashtags(null)).toEqual([]);
    expect(extractHashtags(undefined)).toEqual([]);
    expect(extractHashtags("")).toEqual([]);
  });

  it("returns [] for a caption with no hashtags", () => {
    expect(extractHashtags("just a normal caption, no tags here")).toEqual([]);
  });

  it("extracts every #hashtag in first-seen order", () => {
    expect(extractHashtags("check this out #fyp #viral #smallbusiness")).toEqual([
      "#fyp",
      "#viral",
      "#smallbusiness",
    ]);
  });

  it("dedupes case-insensitively, keeping the first-seen casing", () => {
    expect(extractHashtags("#FYP great video #fyp #Fyp")).toEqual(["#FYP"]);
  });

  it("never invents a tag that isn't literally in the caption", () => {
    const tags = extractHashtags("no hashtags at all in this one");
    expect(tags).toEqual([]);
  });
});

describe("computeEngagementRate", () => {
  it("computes (likes+comments)/views when likes are present", () => {
    expect(computeEngagementRate(80, 20, 1000)).toBeCloseTo(0.1);
  });

  it("computes using only comments when likes are absent", () => {
    expect(computeEngagementRate(0, 50, 1000)).toBeCloseTo(0.05);
  });

  it("returns null when both likes and comments are zero (unknown, not a real zero)", () => {
    expect(computeEngagementRate(0, 0, 1000)).toBeNull();
  });

  it("returns null when views is zero (never divides by zero)", () => {
    expect(computeEngagementRate(10, 5, 0)).toBeNull();
  });
});

describe("getVideoInsights — PUBLIC_CREATOR_VIDEO", () => {
  it("returns null when the row doesn't exist", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue(null);
    const result = await getVideoInsights("missing", "PUBLIC_CREATOR_VIDEO");
    expect(result).toBeNull();
  });

  it("maps a fully-populated row, including rank and viewsPerHour", async () => {
    const now = new Date("2026-07-24T12:00:00.000Z");
    const postedAt = new Date("2026-07-24T02:00:00.000Z"); // 10h before `now`
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      viewCount: 100_000,
      likeCount: 5000,
      commentCount: 300,
      postedAt,
      caption: "big drop today #launch #newformat",
      transcript: "hello world this is the hook",
      creatorId: "creator-1",
      creator: { username: "bigcreator", followerCount: 250_000 },
    });
    // totalForCreator, then higherViewed
    publicCreatorVideoCountMock
      .mockResolvedValueOnce(50)
      .mockResolvedValueOnce(2);

    const result = await getVideoInsights(
      "v1",
      "PUBLIC_CREATOR_VIDEO",
      now,
    );

    expect(result).not.toBeNull();
    expect(result!.viewCount).toBe(100_000);
    expect(result!.likeCount).toBe(5000);
    expect(result!.commentCount).toBe(300);
    // 100,000 views / 10 hours = 10,000/h — the SAME engagementVelocity math
    // lib/inspiration/trends.ts already exports for the "Trending Now" flame
    // figure, reused (not reimplemented) here.
    expect(result!.viewsPerHour).toBeCloseTo(10_000);
    expect(result!.engagementRate).toBeCloseTo((5000 + 300) / 100_000);
    expect(result!.rank).toEqual({ position: 3, of: 50 });
    expect(result!.caption).toBe("big drop today #launch #newformat");
    expect(result!.hashtags).toEqual(["#launch", "#newformat"]);
    expect(result!.postedAt).toBe(postedAt.toISOString());
    expect(result!.creatorHandle).toBe("bigcreator");
    expect(result!.followerCount).toBe(250_000);
    expect(result!.transcript).toBe("hello world this is the hook");
  });

  it("nulls likeCount/commentCount when the stored value is exactly 0 (treated as 'not captured', never rendered as a real zero)", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      viewCount: 1000,
      likeCount: 0,
      commentCount: 0,
      postedAt: new Date(),
      caption: null,
      transcript: null,
      creatorId: "creator-1",
      creator: { username: "someone", followerCount: null },
    });
    publicCreatorVideoCountMock
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);

    const result = await getVideoInsights("v2", "PUBLIC_CREATOR_VIDEO");
    expect(result!.likeCount).toBeNull();
    expect(result!.commentCount).toBeNull();
    expect(result!.engagementRate).toBeNull();
  });

  it("omits rank when the creator has only this one video", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      viewCount: 1000,
      likeCount: 10,
      commentCount: 2,
      postedAt: new Date(),
      caption: null,
      transcript: null,
      creatorId: "creator-solo",
      creator: { username: "solo", followerCount: null },
    });
    publicCreatorVideoCountMock
      .mockResolvedValueOnce(1) // totalForCreator
      .mockResolvedValueOnce(0); // higherViewed

    const result = await getVideoInsights("v3", "PUBLIC_CREATOR_VIDEO");
    expect(result!.rank).toBeNull();
  });

  it("omits followerCount when the creator's is null (matches production: 0/628 PublicCreator rows have one today)", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      viewCount: 1000,
      likeCount: 10,
      commentCount: 2,
      postedAt: new Date(),
      caption: null,
      transcript: null,
      creatorId: "creator-1",
      creator: { username: "someone", followerCount: null },
    });
    publicCreatorVideoCountMock
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(1);

    const result = await getVideoInsights("v4", "PUBLIC_CREATOR_VIDEO");
    expect(result!.followerCount).toBeNull();
  });

  it("omits viewsPerHour when postedAt is unknown", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      viewCount: 1000,
      likeCount: 10,
      commentCount: 2,
      postedAt: null,
      caption: null,
      transcript: null,
      creatorId: "creator-1",
      creator: { username: "someone", followerCount: null },
    });
    publicCreatorVideoCountMock
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(1);

    const result = await getVideoInsights("v5", "PUBLIC_CREATOR_VIDEO");
    expect(result!.viewsPerHour).toBeNull();
    expect(result!.postedAt).toBeNull();
  });
});

describe("getVideoInsights — TRENDING_FORMAT_EXAMPLE", () => {
  it("returns null when the row doesn't exist", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue(null);
    const result = await getVideoInsights("missing", "TRENDING_FORMAT_EXAMPLE");
    expect(result).toBeNull();
  });

  it("always nulls creatorHandle/followerCount/transcript — this model has no such columns", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue({
      viewCount: 500_000,
      likeCount: 20_000,
      commentCount: 900,
      postedAt: new Date("2026-07-24T00:00:00.000Z"),
      caption: "example of the format #trend",
    });

    const result = await getVideoInsights(
      "fx1",
      "TRENDING_FORMAT_EXAMPLE",
      new Date("2026-07-24T05:00:00.000Z"),
    );

    expect(result!.creatorHandle).toBeNull();
    expect(result!.followerCount).toBeNull();
    expect(result!.transcript).toBeNull();
    // No creator identity on this model — never ranked.
    expect(result!.rank).toBeNull();
    // Everything derivable from the row itself IS still populated.
    expect(result!.viewCount).toBe(500_000);
    expect(result!.likeCount).toBe(20_000);
    expect(result!.commentCount).toBe(900);
    expect(result!.viewsPerHour).toBeCloseTo(100_000); // 500k views / 5h
    expect(result!.hashtags).toEqual(["#trend"]);
  });

  it("omits viewsPerHour when postedAt is null (nullable column on this model)", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue({
      viewCount: 500_000,
      likeCount: 20_000,
      commentCount: 900,
      postedAt: null,
      caption: null,
    });
    const result = await getVideoInsights("fx2", "TRENDING_FORMAT_EXAMPLE");
    expect(result!.viewsPerHour).toBeNull();
  });
});
