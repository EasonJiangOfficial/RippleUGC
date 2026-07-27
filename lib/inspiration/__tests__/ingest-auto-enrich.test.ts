/**
 * Niche ingest (TrendVideo producer): phase-1 fast fields at create time, and
 * an automatic phase-2 nudge to the trend enrich queue.
 *
 * ORDERING PROOF: revert the `nudgeTrendEnrich(...)` call at the end of
 * `ingestNiche` and every "nudges" test below fails (0 calls); revert the
 * `fastFields(...)` spread in the create branch and the fast-path tests fail
 * (hook/format undefined). Confirmed red before the implementation landed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    niche: { findUnique: vi.fn() },
    trendVideo: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    trendVideoMetric: { create: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const trendAddMock = vi.hoisted(() => vi.fn(async () => ({ id: "job" })));
vi.mock("@/lib/queue", () => ({ trendEnrichQueue: { add: trendAddMock } }));

const { discoverTikTokMock } = vi.hoisted(() => ({
  discoverTikTokMock: vi.fn(),
}));
vi.mock("@/lib/scrape/hashtag-discovery", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/scrape/hashtag-discovery")
  >("@/lib/scrape/hashtag-discovery");
  return { ...actual, discoverTikTokByHashtag: discoverTikTokMock };
});

const { mirrorThumbnailMock } = vi.hoisted(() => ({
  mirrorThumbnailMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailMock };
});

import { ingestNiche } from "@/lib/inspiration/ingest";

const video = (id: string, caption: string | null = "grwm before my shift") => ({
  platformVideoId: id,
  creatorHandle: "creator",
  caption,
  thumbnailUrl: "https://t/thumb.jpg",
  mediaUrl: "https://t/clip.mp4",
  postUrl: `https://tiktok.com/${id}`,
  viewCount: 1000,
  likeCount: 50,
  commentCount: 5,
  postedAt: new Date("2026-07-01T00:00:00.000Z"),
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.niche.findUnique.mockResolvedValue({
    id: "n1",
    name: "Fitness",
    slug: "fitness",
  });
  prismaMock.trendVideo.findUnique.mockResolvedValue(null);
  prismaMock.trendVideo.create.mockResolvedValue({ id: "tv-new" });
  mirrorThumbnailMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? { url: `https://media.rippleugc.com/x/${it.key}.jpg`, durable: true }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
  trendAddMock.mockResolvedValue({ id: "job" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ingestNiche — automatic phase-2 nudge", () => {
  it("nudges the trend enrich queue exactly once when new rows landed", async () => {
    discoverTikTokMock.mockResolvedValue([video("t1"), video("t2")]);

    const res = await ingestNiche("n1");

    expect(res.created).toBe(2);
    // ONE nudge for the whole run, not one per video — the trend queue's
    // payload has no videoIds branch, so N nudges would be N identical no-ops.
    expect(trendAddMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT nudge when the pass only refreshed existing rows", async () => {
    discoverTikTokMock.mockResolvedValue([video("t1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      id: "tv-old",
      caption: "old",
      thumbnailUrl: "https://t/thumb.jpg",
      mediaUrl: "https://t/clip.mp4",
    });

    const res = await ingestNiche("n1");

    expect(res.created).toBe(0);
    expect(trendAddMock).not.toHaveBeenCalled();
  });

  it("does NOT nudge when discovery returned nothing", async () => {
    discoverTikTokMock.mockResolvedValue([]);
    await ingestNiche("n1");
    expect(trendAddMock).not.toHaveBeenCalled();
  });

  it("still completes the ingest when the nudge fails — enrichment being unavailable can't break ingest", async () => {
    discoverTikTokMock.mockResolvedValue([video("t1")]);
    trendAddMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await ingestNiche("n1");

    expect(res.created).toBe(1);
    expect(res.errors).toEqual([]);
  });
});

describe("ingestNiche — phase-1 fast fields", () => {
  it("writes hook + format in the same statement as the TrendVideo row", async () => {
    discoverTikTokMock.mockResolvedValue([
      video("t1", "day in my life training for a marathon"),
    ]);

    await ingestNiche("n1");

    const data = prismaMock.trendVideo.create.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data.hook).toBe("day in my life training for a marathon");
    expect(data.format).toBe("Day in the life");
  });

  it("does NOT stamp enrichedAt — the row must stay claimable by the trend enrich worker", async () => {
    discoverTikTokMock.mockResolvedValue([video("t1")]);
    await ingestNiche("n1");
    const data = prismaMock.trendVideo.create.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data).not.toHaveProperty("enrichedAt");
  });

  it("does NOT write hook/format on the re-discovery UPDATE branch", async () => {
    discoverTikTokMock.mockResolvedValue([video("t1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      id: "tv-old",
      caption: "old",
      thumbnailUrl: "https://t/thumb.jpg",
      mediaUrl: "https://t/clip.mp4",
    });

    await ingestNiche("n1");

    const data = prismaMock.trendVideo.update.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data).not.toHaveProperty("hook");
    expect(data).not.toHaveProperty("format");
  });

  it("degrades to nulls with no caption", async () => {
    discoverTikTokMock.mockResolvedValue([video("t1", null)]);
    await ingestNiche("n1");
    const data = prismaMock.trendVideo.create.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data.hook).toBeNull();
    expect(data.format).toBeNull();
  });
});
