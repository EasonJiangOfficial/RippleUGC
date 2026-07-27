import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    niche: { findUnique: vi.fn() },
    trendVideo: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    trendVideoMetric: { create: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── Queue mock ─────────────────────────────────────────────────────────────
// ingestNiche now nudges trendEnrichQueue when new rows land
// (lib/inspiration/auto-enrich-trend.ts). Stubbed so this suite never opens a
// real Redis connection; the nudge BEHAVIOUR is asserted in
// lib/inspiration/__tests__/ingest-auto-enrich.test.ts.
vi.mock("@/lib/queue", () => ({
  trendEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));

// ─── Hashtag discovery mock ─────────────────────────────────────────────────
// Instagram hashtag discovery (discoverInstagramByHashtag) was removed along
// with the IPRoyal proxy it depended on — see lib/scrape/hashtag-discovery.ts's
// module doc. ingestNiche is TikTok-only now.
const { discoverTikTokMock } = vi.hoisted(() => ({
  discoverTikTokMock: vi.fn(),
}));
vi.mock("@/lib/scrape/hashtag-discovery", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/scrape/hashtag-discovery")
  >("@/lib/scrape/hashtag-discovery");
  return {
    ...actual,
    discoverTikTokByHashtag: discoverTikTokMock,
  };
});

// ─── Thumbnail-mirror mock ──────────────────────────────────────────────────
// Default: mirror succeeds, returning a durable media.rippleugc.com URL keyed
// by the second arg. `isDurableThumbnailUrl` keeps its real implementation so
// the ingest path's idempotency guard (skip already-durable) is exercised.
const { mirrorThumbnailMock } = vi.hoisted(() => ({
  mirrorThumbnailMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    // Production now calls the BATCH helper, so that is what must be stubbed —
    // stubbing mirrorThumbnailToStorage would not intercept, because
    // mirrorThumbnails resolves it via the module-internal binding.
    mirrorThumbnails: mirrorThumbnailMock,
  };
});

import { ingestNiche } from "@/lib/inspiration/ingest";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.niche.findUnique.mockResolvedValue({
    id: "n1",
    name: "Fitness",
    slug: "fitness",
  });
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

const sampleVideo = (id: string) => ({
  platformVideoId: id,
  creatorHandle: "creator",
  caption: "caption",
  thumbnailUrl: "https://t/thumb.jpg",
  mediaUrl: "https://t/clip.mp4",
  postUrl: `https://tiktok.com/${id}`,
  viewCount: 1000,
  likeCount: 50,
  commentCount: 5,
  postedAt: new Date(),
});

describe("ingestNiche", () => {
  it("creates new TrendVideos and appends metric samples", async () => {
    discoverTikTokMock.mockResolvedValue([sampleVideo("t1"), sampleVideo("t2")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.created).toBe(2);
    expect(result.updated).toBe(0);
    expect(result.metricsAppended).toBe(2);
    // New videos create their metric row inline via the nested write.
    expect(prismaMock.trendVideo.create).toHaveBeenCalledTimes(2);
  });

  it("updates an existing TrendVideo and appends a fresh metric row", async () => {
    discoverTikTokMock.mockResolvedValue([sampleVideo("t1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      id: "existing",
      caption: "old",
      thumbnailUrl: "old",
      mediaUrl: "old",
    });
    prismaMock.trendVideo.update.mockResolvedValue({ id: "existing" });
    prismaMock.trendVideoMetric.create.mockResolvedValue({ id: "m1" });

    const result = await ingestNiche("n1");
    expect(result.created).toBe(0);
    expect(result.updated).toBe(1);
    expect(result.metricsAppended).toBe(1);
    expect(prismaMock.trendVideoMetric.create).toHaveBeenCalledTimes(1);
  });

  it("dedupes the same platform video discovered under multiple hashtags", async () => {
    // Same id returned every call → only ingested once.
    discoverTikTokMock.mockResolvedValue([sampleVideo("dup")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.discovered).toBe(1);
    expect(result.created).toBe(1);
  });

  it("records an error and ingests nothing when TikTok discovery fails (TikTok is the only platform left)", async () => {
    // Instagram hashtag discovery was removed along with the IPRoyal proxy
    // it depended on, so TikTok is the sole discovery source — a TikTok
    // failure now means the whole hashtag has nothing to ingest.
    discoverTikTokMock.mockRejectedValue(new Error("tiktok blocked"));
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.created).toBe(0);
    expect(result.errors.some((e) => e.includes("TIKTOK"))).toBe(true);
  });

  it("returns a not-found error when the niche does not exist", async () => {
    prismaMock.niche.findUnique.mockResolvedValue(null);
    const result = await ingestNiche("missing");
    expect(result.errors).toContain("niche-not-found");
    expect(result.discovered).toBe(0);
  });

  it("respects the maxVideos cap", async () => {
    const many = Array.from({ length: 30 }, (_, i) => sampleVideo(`t${i}`));
    discoverTikTokMock.mockResolvedValue(many);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1", { maxVideos: 5 });
    expect(result.discovered).toBeLessThanOrEqual(5);
  });

  // ─── Thumbnail mirroring (Bug A) ──────────────────────────────────────────
  it("stores the DURABLE mirrored thumbnail url on a newly-created TrendVideo", async () => {
    discoverTikTokMock.mockResolvedValue([sampleVideo("t1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    await ingestNiche("n1");

    expect(mirrorThumbnailMock).toHaveBeenCalledWith([
      { key: "trend-TIKTOK-t1", url: "https://t/thumb.jpg" },
    ]);
    const createArg = prismaMock.trendVideo.create.mock.calls[0][0];
    expect(createArg.data.thumbnailUrl).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/trend-TIKTOK-t1.jpg",
    );
  });

  it("stores the durable mirrored thumbnail url when updating an existing TrendVideo", async () => {
    discoverTikTokMock.mockResolvedValue([sampleVideo("t1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      id: "existing",
      caption: "old",
      thumbnailUrl: "https://old/thumb.jpg",
      mediaUrl: "old",
    });
    prismaMock.trendVideo.update.mockResolvedValue({ id: "existing" });
    prismaMock.trendVideoMetric.create.mockResolvedValue({ id: "m1" });

    await ingestNiche("n1");

    const updateArg = prismaMock.trendVideo.update.mock.calls[0][0];
    expect(updateArg.data.thumbnailUrl).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/trend-TIKTOK-t1.jpg",
    );
  });

  it("SKIPS mirroring (zero network) when the scraped thumbnail is already durable", async () => {
    const durable = {
      ...sampleVideo("t1"),
      thumbnailUrl:
        "https://media.rippleugc.com/inspiration/example-videos/trend-TIKTOK-t1.jpg",
    };
    discoverTikTokMock.mockResolvedValue([durable]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    // Drive the REAL mirrorThumbnails through the mock so the production
    // isDurableThumbnailUrl short-circuit is what is actually under test — a
    // test that stubs the whole batch helper could never catch its removal.
    const actual = await vi.importActual<
      typeof import("@/lib/inspiration/thumbnail-mirror")
    >("@/lib/inspiration/thumbnail-mirror");
    mirrorThumbnailMock.mockImplementation(actual.mirrorThumbnails);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await ingestNiche("n1");

    // Already-durable → ZERO network calls.
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    const createArg = prismaMock.trendVideo.create.mock.calls[0][0];
    // Already-durable URL is stored as-is, untouched.
    expect(createArg.data.thumbnailUrl).toBe(durable.thumbnailUrl);
    expect(result.created).toBe(1);
  });

  it("does NOT throw and still ingests when mirroring fails (returns original url)", async () => {
    // The mirror is best-effort: on failure it reports durable:false and
    // carries the ORIGINAL url (never throws). Simulate that contract here.
    mirrorThumbnailMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    discoverTikTokMock.mockResolvedValue([sampleVideo("t1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");

    expect(result.created).toBe(1);
    expect(result.errors).toEqual([]);
    const createArg = prismaMock.trendVideo.create.mock.calls[0][0];
    // Falls back to the original (still-ephemeral) url rather than aborting.
    expect(createArg.data.thumbnailUrl).toBe("https://t/thumb.jpg");
  });
});
