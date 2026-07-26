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

// ─── Thumbnail-mirror mock ──────────────────────────────────────────────────
// reference-from-url cross-module imports the BATCH helper mirrorThumbnails.
// `isDurableThumbnailUrl` keeps its real implementation so the module's
// idempotency guard (skip already-durable URLs — no mirror call) is exercised.
const { mirrorThumbnailMock } = vi.hoisted(() => ({
  mirrorThumbnailMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailMock };
});

import {
  resolvePublicCreatorVideoFromUrl,
  deriveCreatorUsername,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} from "@/lib/posts/reference-from-url";
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";
import { deriveAutoIsPopular } from "@/lib/inspiration/popular-view-threshold";

const TIKTOK_URL = "https://www.tiktok.com/@chefjohn/video/7300000000000000001";
const YT_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
  prismaMock.trendVideo.findUnique.mockResolvedValue(null);
  // Default: mirror succeeds with a durable URL derived from the key.
  mirrorThumbnailMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? {
              url: `https://media.rippleugc.com/inspiration/example-videos/${it.key}.jpg`,
              durable: true,
            }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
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
  it("scrapes, find-or-creates a SYNTHETIC creator, and upserts a PublicCreatorVideo", async () => {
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

    // codex HIGH-1: even though the TikTok permalink carries the real
    // "chefjohn" handle, the CREATE path isolates the video under a synthetic
    // creator keyed on the platform video id — NEVER the real handle — so a
    // pasted clip from a (possibly popular) real creator can't insert a
    // PublicCreatorVideo under that creator's row. And it's never marked
    // popular / given a niche.
    const creatorArg = prismaMock.publicCreator.upsert.mock.calls[0][0];
    expect(creatorArg.where.platform_username).toEqual({
      platform: "TIKTOK",
      username: "ref:tiktok:7300000000000000001",
    });
    expect(creatorArg.create).toEqual({
      platform: "TIKTOK",
      username: "ref:tiktok:7300000000000000001",
    });
    expect(creatorArg.create.username).not.toBe("chefjohn");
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
      // The raw signed CDN thumbnail is mirrored to durable storage before the
      // upsert (Bug A) — the stored value is the durable URL, not the original.
      thumbnailUrl:
        "https://media.rippleugc.com/inspiration/example-videos/reference-7300000000000000001.jpg",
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

describe("resolvePublicCreatorVideoFromUrl — thumbnail mirroring (Bug A)", () => {
  it("stores the DURABLE mirrored thumbnail url on create + update", async () => {
    fetchSingleVideoMock.mockResolvedValue({
      platform: "TIKTOK",
      platformVideoId: "7300000000000000001",
      caption: "great recipe",
      thumbnailUrl: "https://t/thumb.jpg",
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
      postedAt: new Date("2024-01-02T03:04:05.000Z"),
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-1" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-new" });

    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    // Mirrored under a reference-scoped key before the upsert.
    expect(mirrorThumbnailMock).toHaveBeenCalledWith([
      { key: "reference-7300000000000000001", url: "https://t/thumb.jpg" },
    ]);
    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/reference-7300000000000000001.jpg";
    const videoArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    // Durable url written into BOTH the create and update branches.
    expect(videoArg.create.thumbnailUrl).toBe(durable);
    expect(videoArg.update.thumbnailUrl).toBe(durable);
  });

  it("SKIPS mirroring (zero network) when the scraped thumbnail is already durable", async () => {
    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/reference-7300000000000000001.jpg";
    fetchSingleVideoMock.mockResolvedValue({
      platform: "TIKTOK",
      platformVideoId: "7300000000000000001",
      caption: "great recipe",
      thumbnailUrl: durable,
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
      postedAt: new Date("2024-01-02T03:04:05.000Z"),
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-1" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-new" });

    // Drive the REAL mirrorThumbnails through the mock so the production
    // isDurableThumbnailUrl short-circuit is what is actually under test — a
    // test that stubs the whole batch helper could never catch its removal.
    const actual = await vi.importActual<
      typeof import("@/lib/inspiration/thumbnail-mirror")
    >("@/lib/inspiration/thumbnail-mirror");
    mirrorThumbnailMock.mockImplementation(actual.mirrorThumbnails);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    // Already-durable → ZERO network calls, stored as-is in both branches.
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    const videoArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    expect(videoArg.create.thumbnailUrl).toBe(durable);
    expect(videoArg.update.thumbnailUrl).toBe(durable);
  });

  it("does NOT throw and falls back to the original url when mirroring fails", async () => {
    // The mirror is best-effort: it reports durable:false and carries the ORIGINAL url on
    // failure (never throws). Simulate that contract here.
    mirrorThumbnailMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    fetchSingleVideoMock.mockResolvedValue({
      platform: "TIKTOK",
      platformVideoId: "7300000000000000001",
      caption: "great recipe",
      thumbnailUrl: "https://t/thumb.jpg",
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
      postedAt: new Date("2024-01-02T03:04:05.000Z"),
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-1" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-new" });

    const res = await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(res.created).toBe(true);
    const videoArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    // Falls back to the original (still-ephemeral) url rather than aborting.
    expect(videoArg.create.thumbnailUrl).toBe("https://t/thumb.jpg");
    expect(videoArg.update.thumbnailUrl).toBe("https://t/thumb.jpg");
  });
});

describe("deriveCreatorUsername", () => {
  // codex HIGH-1: the CREATE path always isolates a pasted ref under a
  // synthetic creator — including TikTok, whose permalink carries the real
  // handle — so manual refs never insert under a real (possibly popular)
  // creator row. The username is keyed on the platform video id so it's
  // stable across re-pastes (idempotent find-or-create).
  it("uses a synthetic handle for TikTok (NOT the @handle in the URL)", () => {
    const parsed = parseVideoUrl(TIKTOK_URL)!;
    expect(deriveCreatorUsername(parsed, "7300000000000000001")).toBe(
      "ref:tiktok:7300000000000000001",
    );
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

  it("is identical for a short-link and a canonical paste of the same video (LOW-5)", () => {
    // Both inputs resolve (via scrape) to the same platformVideoId, so the
    // synthetic username collapses onto one creator row — the (platform,
    // username) + (creatorId, platformVideoId) upserts then dedupe the race
    // between a short-link and a canonical paste of the same TikTok video.
    const canonical = parseVideoUrl(TIKTOK_URL)!;
    const shortLink = parseVideoUrl("https://vm.tiktok.com/ZMabc123/")!;
    const id = "7300000000000000001";
    expect(deriveCreatorUsername(canonical, id)).toBe(
      deriveCreatorUsername(shortLink, id),
    );
  });
});

describe("resolvePublicCreatorVideoFromUrl — popular-creator isolation (HIGH-1)", () => {
  it("never sets isPopular/popular* on the created creator for a TikTok paste from a real handle", async () => {
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    fetchSingleVideoMock.mockResolvedValue({
      platform: "TIKTOK",
      platformVideoId: "7300000000000000099",
      caption: "viral clip",
      thumbnailUrl: null,
      viewCount: 9_000_000,
      likeCount: 1_000_000,
      commentCount: 50_000,
      postedAt: new Date("2024-03-03T00:00:00.000Z"),
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-syn" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-syn" });

    await resolvePublicCreatorVideoFromUrl(
      "https://www.tiktok.com/@famouscreator/video/7300000000000000099",
    );

    const creatorArg = prismaMock.publicCreator.upsert.mock.calls[0][0];
    // Synthetic creator — not the famous real handle, never popular, no niche.
    expect(creatorArg.create.username).toBe("ref:tiktok:7300000000000000099");
    expect(creatorArg.create.username).not.toContain("famouscreator");
    expect(creatorArg.create).not.toHaveProperty("isPopular");
    expect(creatorArg.create).not.toHaveProperty("popularNicheId");
    expect(creatorArg.create).not.toHaveProperty("popularRank");
    // The `update` clause must also never flip popularity on an existing row.
    expect(creatorArg.update).not.toHaveProperty("isPopular");
    expect(creatorArg.update).not.toHaveProperty("popularNicheId");
  });

  // 2026-07-26: omitting isPopular here (asserted above) stopped being
  // sufficient once isPopular became a DERIVED column applied to every
  // PublicCreator regardless of provenance — see the module docstring's
  // "that guarantee used to rest entirely on this module's own restraint"
  // paragraph. This is the producer-side half of that fix: the username this
  // module actually mints must independently come back un-promotable from
  // the shared derivation, at an extreme view count that would otherwise
  // clear the bar by a wide margin.
  it("the username this module mints is structurally un-promotable — deriveAutoIsPopular returns false even at 9,000,000 views", async () => {
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    fetchSingleVideoMock.mockResolvedValue({
      platform: "TIKTOK",
      platformVideoId: "7300000000000000099",
      caption: "viral clip",
      thumbnailUrl: null,
      viewCount: 9_000_000,
      likeCount: 1_000_000,
      commentCount: 50_000,
      postedAt: new Date("2024-03-03T00:00:00.000Z"),
    });
    prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-syn" });
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({ id: "pcv-syn" });

    await resolvePublicCreatorVideoFromUrl(
      "https://www.tiktok.com/@famouscreator/video/7300000000000000099",
    );

    const mintedUsername =
      prismaMock.publicCreator.upsert.mock.calls[0][0].create.username;
    expect(mintedUsername).toBe("ref:tiktok:7300000000000000099");

    // PublicCreator rows default to source: ADMIN (prisma/schema.prisma) —
    // exactly the shape of the 44 production ref: stubs this fix targets.
    expect(
      deriveAutoIsPopular({
        source: "ADMIN",
        username: mintedUsername,
        promotedByAdmin: false,
        excludedByAdmin: false,
        autoActive: true,
        maxVideoViews: 9_000_000,
      }),
    ).toBe(false);
  });
});
