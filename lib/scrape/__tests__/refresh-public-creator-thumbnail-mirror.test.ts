/**
 * Tests that `refreshPublicCreator` mirrors scraped thumbnails to durable
 * storage BEFORE upserting PublicCreatorVideo rows (Bug A — a parallel writer
 * to the same table that popular-creator-sync.ts mirrors).
 *
 * Uses the TikTok path (no IG auth chain) so the test focuses purely on the
 * mirror-then-upsert behaviour. refresh-public-creator cross-module imports
 * `mirrorThumbnails`, so that's what we mock; `isDurableThumbnailUrl` keeps its
 * real implementation so the batch helper's idempotency guard (skip already-
 * durable URLs, no network) is exercised end-to-end.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() => vi.fn<() => Promise<unknown[]>>(async () => []));
const upsertVideo = vi.hoisted(() => vi.fn(async () => ({ id: "row" })));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      // Auto-popularity recompute (2026-07-24): refreshPublicCreator now
      // folds recomputeAutoPopularity's MAX(viewCount) aggregate into its
      // success write, so a rotation-scraped stray's maxVideoViews stops
      // going stale. Default to "no videos" — these tests assert scrape
      // behavior, not the popularity derivation (see
      // refresh-public-creator-auto-popularity.test.ts for that).
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
    },
    connectedAccount: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      findFirst: vi.fn(async () => null),
    },
    // PR-B: refreshPublicCreator now probes for a PFM-connected account
    // before scraping. Default to "no PFM data" so this pre-existing test
    // keeps exercising the scrape path unchanged.
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: vi.fn(),
  scrapeInstagramViaRapidApi: vi.fn(),
  fetchInstagramCreatorPostsViaRapidApi: vi.fn(),
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: vi.fn(),
}));

const tiktokMock = vi.hoisted(() =>
  vi.fn<() => Promise<unknown[]>>(async () => []),
);
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokMock,
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is video thumbnail mirroring, not profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));

// ─── Thumbnail-mirror mock ──────────────────────────────────────────────────
// refresh-public-creator imports the BATCH helper `mirrorThumbnails`; mock it.
// `isDurableThumbnailUrl` stays real.
const { mirrorThumbnailsMock } = vi.hoisted(() => ({
  mirrorThumbnailsMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailsMock };
});


vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

// PR-A item 6 — refresh-public-creator now enqueues enrichment for
// newly-scraped videos via these two modules; mock so a successful scrape
// in these tests doesn't reach for a real BullMQ/Redis connection.
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

beforeEach(async () => {
  vi.clearAllMocks();
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
  findUniqueMock.mockResolvedValue({
    id: "c1",
    platform: "TIKTOK",
    username: "creator",
    graphApiUnavailable: false,
  });
  mirrorThumbnailsMock.mockImplementation(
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


/** Read the first publicCreatorVideo.upsert call's create/update branches. */
function firstUpsertArg(): {
  create: { thumbnailUrl: string | null };
  update: { thumbnailUrl: string | null };
} {
  const calls = upsertVideo.mock.calls as unknown as Array<
    [{ create: { thumbnailUrl: string | null }; update: { thumbnailUrl: string | null } }]
  >;
  return calls[0][0];
}

const tiktokVideo = (id: string, thumb: string | null) => ({
  platformVideoId: id,
  caption: "caption",
  thumbnailUrl: thumb,
  mediaUrl: "https://t/clip.mp4",
  postUrl: `https://tiktok.com/${id}`,
  viewCount: 1000,
  likeCount: 50,
  commentCount: 5,
  postedAt: new Date("2024-01-02T00:00:00.000Z"),
});


describe("refreshPublicCreator — thumbnail mirroring (Bug A)", () => {
  it("stores the DURABLE mirrored thumbnail url on create + update", async () => {
    tiktokMock.mockResolvedValueOnce([tiktokVideo("t1", "https://t/thumb.jpg")]);

    await refreshPublicCreator("c1");

    // Mirrored before the upsert, keyed `creator-<id>-<platformVideoId>`.
    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    const items = mirrorThumbnailsMock.mock.calls[0][0];
    expect(items).toEqual([
      { key: "creator-c1-t1", url: "https://t/thumb.jpg" },
    ]);

    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/creator-c1-t1.jpg";
    const upsertArg = firstUpsertArg();
    // Durable url written into BOTH branches.
    expect(upsertArg.create.thumbnailUrl).toBe(durable);
    expect(upsertArg.update.thumbnailUrl).toBe(durable);
  });

  it("SKIPS mirroring (no network) when the scraped thumbnail is already durable", async () => {
    // Drive the REAL mirrorThumbnails through the mock so the idempotency guard
    // (isDurableThumbnailUrl) actually runs, and spy on global fetch to prove
    // an already-durable URL is short-circuited with ZERO network round-trips.
    const actual = await vi.importActual<
      typeof import("@/lib/inspiration/thumbnail-mirror")
    >("@/lib/inspiration/thumbnail-mirror");
    mirrorThumbnailsMock.mockImplementation(actual.mirrorThumbnails);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));

    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/creator-c1-t1.jpg";
    tiktokMock.mockResolvedValueOnce([tiktokVideo("t1", durable)]);

    await refreshPublicCreator("c1");

    // Already-durable → the mirror never performed a download.
    expect(fetchSpy).not.toHaveBeenCalled();
    const upsertArg = firstUpsertArg();
    expect(upsertArg.create.thumbnailUrl).toBe(durable);
    expect(upsertArg.update.thumbnailUrl).toBe(durable);
    fetchSpy.mockRestore();
  });

  it("does NOT throw and falls back to the original url when mirroring fails", async () => {
    // mirrorThumbnails is best-effort: it returns the ORIGINAL url on failure
    // (never throws). Simulate that contract.
    mirrorThumbnailsMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    tiktokMock.mockResolvedValueOnce([tiktokVideo("t1", "https://t/thumb.jpg")]);

    const result = await refreshPublicCreator("c1");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(1);
    const upsertArg = firstUpsertArg();
    // Falls back to the original (still-ephemeral) url rather than aborting.
    expect(upsertArg.create.thumbnailUrl).toBe("https://t/thumb.jpg");
    expect(upsertArg.update.thumbnailUrl).toBe("https://t/thumb.jpg");
  });
});
