/**
 * Tests for resolvePublicCreatorVideoFromUrl — the library-hit (reuse) path,
 * the scrape-and-create path (fetchSingleVideo mocked), creator handle
 * derivation, and the no-isPopular guarantee (manual refs must not pollute
 * the popular-creators / trending surfaces).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findFirst: vi.fn(), upsert: vi.fn() },
    trendVideo: { findUnique: vi.fn() },
    publicCreator: { upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── fetch-single-video mock ────────────────────────────────────────────────
// parseVideoUrl is the real implementation (pure URL parsing) so the tests
// exercise the actual platform / id extraction; fetchSingleVideo is stubbed.
const { fetchSingleVideoMock } = vi.hoisted(() => ({
  fetchSingleVideoMock: vi.fn(),
}));
vi.mock("@/lib/scrape/fetch-single-video", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/scrape/fetch-single-video")
  >("@/lib/scrape/fetch-single-video");
  return { ...actual, fetchSingleVideo: fetchSingleVideoMock };
});

import {
  resolvePublicCreatorVideoFromUrl,
  deriveCreatorUsername,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} from "@/lib/posts/reference-from-url";
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";

const TIKTOK_URL = "https://www.tiktok.com/@chefjohn/video/7300000000000000001";
const YT_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
  prismaMock.trendVideo.findUnique.mockResolvedValue(null);
});

describe("resolvePublicCreatorVideoFromUrl — validation", () => {
  it("throws InvalidReferenceUrlError for an unparseable URL", async () => {
    await expect(
      resolvePublicCreatorVideoFromUrl("not a url"),
    ).rejects.toBeInstanceOf(InvalidReferenceUrlError);
    expect(fetchSingleVideoMock).not.toHaveBeenCalled();
  });

  it("throws InvalidReferenceUrlError for a non-video host", async () => {
    await expect(
      resolvePublicCreatorVideoFromUrl("https://example.com/foo"),
    ).rejects.toBeInstanceOf(InvalidReferenceUrlError);
  });
});

describe("resolvePublicCreatorVideoFromUrl — library hit (reuse)", () => {
  it("reuses an existing PublicCreatorVideo without scraping", async () => {
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue({ id: "pcv-existing" });

    const res = await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(res).toEqual({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-existing",
      created: false,
    });
    // No scrape, no creator/video creation on a hit.
    expect(fetchSingleVideoMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreator.upsert).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
  });

  it("falls back to an existing TrendVideo when no PublicCreatorVideo matches", async () => {
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
    prismaMock.trendVideo.findUnique.mockResolvedValue({ id: "trend-existing" });

    const res = await resolvePublicCreatorVideoFromUrl(YT_URL);

    expect(res).toEqual({
      type: "TREND_VIDEO",
      referenceVideoId: "trend-existing",
      created: false,
    });
    expect(fetchSingleVideoMock).not.toHaveBeenCalled();
  });
});

describe("resolvePublicCreatorVideoFromUrl — scrape and create", () => {
  it("scrapes, find-or-creates a creator, and upserts a PublicCreatorVideo", async () => {
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    const postedAt = new Date("2024-01-02T03:04:05.000Z");
    fetchSingleVideoMock.mockResolvedValue({
      platform: "TIKTOK",
      platformVideoId: "7300000000000000001",
      caption: "great recipe",
      thumbnailUrl: "https://t/thumb.jpg",
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
      postedAt,
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-1" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-new" });

    const res = await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(res).toEqual({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-new",
      created: true,
    });

    // Creator find-or-create keyed on (platform, username) — handle derived
    // from the TikTok URL — and crucially NOT marked popular.
    const creatorArg = prismaMock.publicCreator.upsert.mock.calls[0][0];
    expect(creatorArg.where.platform_username).toEqual({
      platform: "TIKTOK",
      username: "chefjohn",
    });
    expect(creatorArg.create).toEqual({
      platform: "TIKTOK",
      username: "chefjohn",
    });
    expect(creatorArg.create).not.toHaveProperty("isPopular");
    expect(creatorArg.create).not.toHaveProperty("popularNicheId");

    // Video upsert is idempotent on (creatorId, platformVideoId) and fills
    // all required fields from the scraped metadata.
    const videoArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    expect(videoArg.where.creatorId_platformVideoId).toEqual({
      creatorId: "creator-1",
      platformVideoId: "7300000000000000001",
    });
    expect(videoArg.create).toMatchObject({
      creatorId: "creator-1",
      platformVideoId: "7300000000000000001",
      caption: "great recipe",
      thumbnailUrl: "https://t/thumb.jpg",
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
      postedAt,
    });
    expect(videoArg.create.postUrl).toContain("tiktok.com");
  });

  it("falls back to new Date() when scraped postedAt is null", async () => {
    fetchSingleVideoMock.mockResolvedValue({
      platform: "YOUTUBE",
      platformVideoId: "dQw4w9WgXcQ",
      caption: null,
      thumbnailUrl: null,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      postedAt: null,
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-2" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-2" });

    const before = Date.now();
    await resolvePublicCreatorVideoFromUrl(YT_URL);
    const after = Date.now();

    const videoArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    const postedAtMs = (videoArg.create.postedAt as Date).getTime();
    expect(postedAtMs).toBeGreaterThanOrEqual(before);
    expect(postedAtMs).toBeLessThanOrEqual(after);

    // YouTube has no handle in the URL → synthetic, deterministic username.
    const creatorArg = prismaMock.publicCreator.upsert.mock.calls[0][0];
    expect(creatorArg.create.username).toBe("ref:youtube:dQw4w9WgXcQ");
    expect(creatorArg.create).not.toHaveProperty("isPopular");
  });

  it("wraps a scrape failure in ReferenceScrapeError", async () => {
    fetchSingleVideoMock.mockRejectedValue(new Error("yt-dlp error: boom"));
    await expect(
      resolvePublicCreatorVideoFromUrl(YT_URL),
    ).rejects.toBeInstanceOf(ReferenceScrapeError);
  });
});

describe("deriveCreatorUsername", () => {
  it("extracts the @handle from a TikTok permalink", () => {
    const parsed = parseVideoUrl(TIKTOK_URL)!;
    expect(deriveCreatorUsername(parsed, "7300000000000000001")).toBe("chefjohn");
  });

  it("uses a synthetic handle for Instagram (no handle in URL)", () => {
    const parsed = parseVideoUrl("https://www.instagram.com/reel/ABC123/")!;
    expect(deriveCreatorUsername(parsed, "ABC123")).toBe("ref:instagram:ABC123");
  });

  it("uses a synthetic handle for YouTube", () => {
    const parsed = parseVideoUrl(YT_URL)!;
    expect(deriveCreatorUsername(parsed, "dQw4w9WgXcQ")).toBe(
      "ref:youtube:dQw4w9WgXcQ",
    );
  });
});
