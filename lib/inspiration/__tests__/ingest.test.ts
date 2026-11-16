import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
    // Popular-creator lane (default discovery source) + the popularity gate.
    publicCreatorVideo: { findMany: vi.fn() },
    publicCreator: { findMany: vi.fn() },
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
  // The metered hashtag/keyword lane is OFF by default now (owner ruling —
  // it has never once ingested a popular creator's video). The pre-existing
  // suite below exercises that lane, so it is opted in here explicitly rather
  // than any of its assertions being weakened.
  process.env.TREND_INGEST_HASHTAG_DISCOVERY = "true";
  // The popular-creator lane returns nothing unless a test says otherwise, so
  // hashtag-lane tests see exactly the pool they staged.
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  // …and the popularity gate admits `sampleVideo`'s creator, so those tests
  // measure discovery/upsert behaviour and not the gate.
  prismaMock.publicCreator.findMany.mockResolvedValue([
    { platform: "TIKTOK", username: "creator" },
  ]);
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

afterEach(() => {
  delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
  delete process.env.TREND_INGEST_POPULAR_MAX_AGE_DAYS;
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

// ─── Popular creators only (owner ruling, 2026-07-26) ───────────────────────
describe("ingestNiche — popular creators only", () => {
  const popularCreatorVideo = (id: string, over: Record<string, unknown> = {}) => ({
    platformVideoId: id,
    caption: "c",
    thumbnailUrl: "https://t/thumb.jpg",
    mediaUrl: "https://t/clip.mp4",
    postUrl: `https://tiktok.com/${id}`,
    viewCount: 5000,
    likeCount: 10,
    commentCount: 2,
    postedAt: new Date(),
    creator: { platform: "TIKTOK", username: "rence" },
    ...over,
  });

  // These tests are about the popular-creator lane, whose fixture creator is
  // `rence` — the outer default admits `creator` (the hashtag fixture).
  beforeEach(() => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "rence" },
    ]);
  });

  it("does NOT write a TrendVideo for a creator who is not popular", async () => {
    // The reported bug, at the source: hashtag/keyword search returns whatever
    // account is winning the tag, so F1 / Sky News / Bleacher Report / BBNaija
    // land in the corpus. None of them are popular creators.
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "rence" },
    ]);
    discoverTikTokMock.mockResolvedValue([
      { ...sampleVideo("f1"), creatorHandle: "f1" },
      { ...sampleVideo("sky"), creatorHandle: "skynews" },
    ]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.discovered).toBe(2);
    expect(result.skippedNonPopular).toBe(2);
    expect(result.created).toBe(0);
    expect(prismaMock.trendVideo.create).not.toHaveBeenCalled();
  });

  it("matches the gate across case and trailing whitespace", async () => {
    // PublicCreator holds 74 case-collision pairs plus untrimmed rows, so an
    // exact-equality gate would reject a genuinely popular creator.
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "Rence " },
    ]);
    discoverTikTokMock.mockResolvedValue([
      { ...sampleVideo("v1"), creatorHandle: "rence" },
    ]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.skippedNonPopular).toBe(0);
    expect(result.created).toBe(1);
  });

  it("does not treat a popular handle on ANOTHER platform as popular", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { platform: "INSTAGRAM", username: "f1" },
    ]);
    discoverTikTokMock.mockResolvedValue([
      { ...sampleVideo("v1"), creatorHandle: "f1" },
    ]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.skippedNonPopular).toBe(1);
    expect(prismaMock.trendVideo.create).not.toHaveBeenCalled();
  });

  it("FAILS CLOSED — writes nothing when the creator corpus can't be read", async () => {
    // Degrading to "ingest everything" is the exact state the ruling forbids,
    // and those rows can't be removed later by a read filter without deletion.
    prismaMock.publicCreator.findMany.mockRejectedValue(new Error("db down"));
    discoverTikTokMock.mockResolvedValue([sampleVideo("v1")]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(prismaMock.trendVideo.create).not.toHaveBeenCalled();
    expect(result.created).toBe(0);
    expect(result.errors.some((e) => e.startsWith("popular-creator-gate:"))).toBe(true);
  });

  it("ingests popular creators' OWN videos with no provider call at all", async () => {
    delete process.env.TREND_INGEST_HASHTAG_DISCOVERY; // the real default
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      popularCreatorVideo("p1"),
      popularCreatorVideo("p2"),
    ]);
    prismaMock.trendVideo.findUnique.mockResolvedValue(null);
    prismaMock.trendVideo.create.mockResolvedValue({ id: "new" });

    const result = await ingestNiche("n1");
    expect(result.discovered).toBe(2);
    expect(result.created).toBe(2);
    expect(result.skippedNonPopular).toBe(0);
    // The whole point: zero metered tiktok-api23 `/api/search/video` calls.
    expect(discoverTikTokMock).not.toHaveBeenCalled();
    expect(prismaMock.trendVideo.create.mock.calls[0][0].data.creatorHandle).toBe("rence");
  });

  it("keeps the metered hashtag lane OFF unless explicitly opted in", async () => {
    delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
    discoverTikTokMock.mockResolvedValue([sampleVideo("t1")]);

    await ingestNiche("n1");
    expect(discoverTikTokMock).not.toHaveBeenCalled();
  });

  it("scopes the popular-creator lane to popular creators in THIS niche, recent and renderable", async () => {
    delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
    await ingestNiche("n1", { maxVideos: 7 });

    const arg = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(arg.where.creator).toEqual({ isPopular: true, popularNicheId: "n1" });
    expect(arg.where.thumbnailDeadAt).toBeNull();
    expect(arg.where.postedAt.gte).toBeInstanceOf(Date);
    expect(arg.take).toBe(7);
  });

  it("records an error and ingests nothing when the popular-creator lane throws", async () => {
    delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
    prismaMock.publicCreatorVideo.findMany.mockRejectedValue(new Error("boom"));

    const result = await ingestNiche("n1");
    expect(result.created).toBe(0);
    expect(result.errors.some((e) => e.startsWith("popular-creators:"))).toBe(true);
  });

  it("does NOT append a duplicate metric sample when the counts have not moved", async () => {
    // The popular-creator lane returns a full pool every hourly tick, so
    // appending unconditionally would write ~14,400 near-identical rows/day
    // into a table that currently holds 1,144 in total.
    delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      popularCreatorVideo("p1"),
    ]);
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      id: "existing",
      caption: "c",
      thumbnailUrl: "https://t/thumb.jpg",
      mediaUrl: "https://t/clip.mp4",
      viewCount: 5000,
      likeCount: 10,
      commentCount: 2,
    });
    prismaMock.trendVideo.update.mockResolvedValue({ id: "existing" });

    const result = await ingestNiche("n1");
    expect(result.updated).toBe(1);
    expect(result.metricsAppended).toBe(0);
    expect(prismaMock.trendVideoMetric.create).not.toHaveBeenCalled();
  });

  /**
   * 2026-11-16 audit, finding W5. The lane returns its whole pool every hour and
   * most videos have not moved; production ran 844,313 updates for 33,442 real
   * count changes. A row that would be rewritten with the values it already
   * holds is not written at all.
   */
  describe("no write when nothing changed", () => {
    // What the default mirror mock stores for platformVideoId "p1".
    const MIRRORED = "https://media.rippleugc.com/inspiration/example-videos/trend-TIKTOK-p1.jpg";
    const stored = (over: Record<string, unknown> = {}) => ({
      id: "existing",
      caption: "c",
      thumbnailUrl: MIRRORED,
      thumbnailMirroredAt: new Date("2026-11-01T00:00:00Z"),
      mediaUrl: "https://t/clip.mp4",
      viewCount: 5000,
      likeCount: 10,
      commentCount: 2,
      ...over,
    });
    const run = async (existing: Record<string, unknown>, incoming: Record<string, unknown> = {}) => {
      delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
      prismaMock.publicCreatorVideo.findMany.mockResolvedValue([popularCreatorVideo("p1", incoming)]);
      prismaMock.trendVideo.findUnique.mockResolvedValue(existing);
      prismaMock.trendVideo.update.mockResolvedValue({ id: "existing" });
      prismaMock.trendVideoMetric.create.mockResolvedValue({ id: "m1" });
      return ingestNiche("n1");
    };

    it("an unchanged video issues no UPDATE and no metric sample, and still counts as seen", async () => {
      const result = await run(stored());

      expect(prismaMock.trendVideo.update).not.toHaveBeenCalled();
      expect(prismaMock.trendVideoMetric.create).not.toHaveBeenCalled();
      expect(result.updated).toBe(1);
      expect(result.metricsAppended).toBe(0);
      // The row is read with the stamp the comparison needs.
      expect(prismaMock.trendVideo.findUnique.mock.calls[0][0].select.thumbnailMirroredAt).toBe(true);
    });

    it.each([
      ["a count moved", {}, { likeCount: 11 }],
      ["the caption changed", {}, { caption: "new words" }],
      ["the media url changed", {}, { mediaUrl: "https://t/other.mp4" }],
      ["the stored thumbnail is not the mirrored one", { thumbnailUrl: "https://t/thumb.jpg" }, {}],
      ["the stored thumbnail was never stamped durable", { thumbnailMirroredAt: null }, {}],
    ])("still writes when %s", async (_label, existingOver, incomingOver) => {
      await run(stored(existingOver), incomingOver);

      expect(prismaMock.trendVideo.update).toHaveBeenCalledTimes(1);
      const arg = prismaMock.trendVideo.update.mock.calls[0][0];
      expect(arg.where).toEqual({ id: "existing" });
      expect(arg.data.thumbnailUrl).toBe(MIRRORED);
      expect(arg.data.thumbnailMirroredAt).toBeInstanceOf(Date);
      // The result is unused: Prisma must not send the whole row back.
      expect(arg.select).toEqual({ id: true });
    });

    it("a pass with no thumbnail leaves the stored thumbnail alone and does not count as a change", async () => {
      const result = await run(stored(), { thumbnailUrl: null });

      expect(prismaMock.trendVideo.update).not.toHaveBeenCalled();
      expect(result.updated).toBe(1);
    });

    it("a durable thumbnail that stops being durable is written, with the stamp cleared", async () => {
      mirrorThumbnailMock.mockImplementation(async (items: ReadonlyArray<{ url: string | null }>) =>
        items.map((it) => ({ url: it.url, durable: false, reason: "upload-failed" as const })),
      );
      await run(stored({ thumbnailUrl: "https://t/thumb.jpg" }));

      const arg = prismaMock.trendVideo.update.mock.calls[0][0];
      expect(arg.data.thumbnailUrl).toBe("https://t/thumb.jpg");
      expect(arg.data.thumbnailMirroredAt).toBeNull();
    });
  });

  it("DOES append a metric sample the moment any count moves", async () => {
    delete process.env.TREND_INGEST_HASHTAG_DISCOVERY;
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      popularCreatorVideo("p1", { viewCount: 5001 }),
    ]);
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      id: "existing",
      caption: "c",
      thumbnailUrl: "https://t/thumb.jpg",
      mediaUrl: "https://t/clip.mp4",
      viewCount: 5000,
      likeCount: 10,
      commentCount: 2,
    });
    prismaMock.trendVideo.update.mockResolvedValue({ id: "existing" });
    prismaMock.trendVideoMetric.create.mockResolvedValue({ id: "m1" });

    const result = await ingestNiche("n1");
    expect(result.metricsAppended).toBe(1);
    expect(prismaMock.trendVideoMetric.create).toHaveBeenCalledTimes(1);
  });
});
