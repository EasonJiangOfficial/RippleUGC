/**
 * Niche ingest (TrendVideo producer): phase-1 fast fields at create time, and
 * an automatic phase-2 nudge to the trend enrich queue.
 *
 * ORDERING PROOF: revert the `nudgeTrendEnrich(...)` call at the end of
 * `ingestNiche` and every "nudges" test below fails (0 calls); revert the
 * `fastFields(...)` spread in the create branch and the fast-path tests fail
 * (hook/format undefined). Confirmed red before the implementation landed.
 *
 * ─── Popular-creators-only gating (2026-07-26) ───────────────────────────────
 * This test drives `ingestNiche` through Lane B (the metered TikTok hashtag
 * lane, mocked via `discoverTikTokByHashtag`) to exercise the phase-1/phase-2
 * logic in isolation from Lane A. Since the popular-creators-only ruling,
 * Lane B is OFF unless `TREND_INGEST_HASHTAG_DISCOVERY=true`, and EVERY
 * admitted video — from either lane — must pass the live popularity gate
 * (`loadPopularCreatorKeys` / `isFromPopularCreator`, see
 * lib/inspiration/trending-creator-filter.ts). `beforeEach` below opts the
 * hashtag lane in and stubs `publicCreator.findMany` so `video()`'s fixed
 * `creatorHandle: "creator"` on `TIKTOK` reads as popular; `afterEach`
 * restores the env var so this file can't leak the lane on into any other
 * suite. `publicCreatorVideo.findMany` (Lane A's own source table) is also
 * stubbed to `[]` so Lane A contributes nothing and stays out of these
 * Lane-B-focused assertions.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    niche: { findUnique: vi.fn() },
    trendVideo: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    trendVideoMetric: { create: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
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
  // Opt the metered hashtag lane (Lane B) in — this file drives ingestNiche
  // through it deliberately, isolated from Lane A. See the module doc above.
  process.env.TREND_INGEST_HASHTAG_DISCOVERY = "true";
  prismaMock.niche.findUnique.mockResolvedValue({
    id: "n1",
    name: "Fitness",
    slug: "fitness",
  });
  prismaMock.trendVideo.findUnique.mockResolvedValue(null);
  prismaMock.trendVideo.create.mockResolvedValue({ id: "tv-new" });
  // The popularity gate: `video()`'s fixed creatorHandle "creator" on TIKTOK
  // (the only platform Lane B's hashtag discovery admits) reads as popular.
  prismaMock.publicCreator.findMany.mockResolvedValue([
    { platform: "TIKTOK", username: "creator" },
  ]);
  // Lane A's own source table — stubbed empty so it contributes nothing and
  // stays out of these Lane-B-focused assertions.
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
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
  delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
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
