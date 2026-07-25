/**
 * Tests the defense-in-depth empty-platformVideoId guard in the
 * refreshPublicCreator upsert loop (HIGH hardening bug).
 *
 * Even if a scraper produced a video with an empty platformVideoId (the
 * TikTok mappers now filter these at the source, but the shared
 * PublicCreatorVideo table must stay clean regardless of source), the upsert
 * loop must SKIP it — otherwise every empty-id row collides on the unique
 * `(creatorId, '')` constraint and N videos collapse into one garbage row.
 *
 * Modelled on refresh-public-creator-thumbnail-mirror.test.ts: prisma, the
 * TikTok scraper, and the batch thumbnail mirror are all mocked; no live
 * DB/Redis.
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
    // before scraping. Default to "no PFM data" so these pre-existing tests
    // keep exercising the scrape path unchanged.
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
// call (its own concern is the empty-platformVideoId guard, not profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));

// Mirror the BATCH helper (refresh-public-creator imports `mirrorThumbnails`).
// Identity-ish stub: return the original url per item so we can assert the
// thumbnail alignment stays correct after skips.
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
});


const tiktokVideo = (id: string, thumb: string | null) => ({
  platformVideoId: id,
  caption: "caption",
  thumbnailUrl: thumb,
  mediaUrl: "https://t/clip.mp4",
  postUrl: id ? `https://tiktok.com/@u/video/${id}` : "https://tiktok.com/@u/video/undefined",
  viewCount: 1000,
  likeCount: 50,
  commentCount: 5,
  postedAt: new Date("2024-01-02T00:00:00.000Z"),
});

/** All platformVideoIds passed to publicCreatorVideo.upsert, in call order. */
function upsertedIds(): string[] {
  const calls = upsertVideo.mock.calls as unknown as Array<
    [{ where: { creatorId_platformVideoId: { platformVideoId: string } } }]
  >;
  return calls.map((c) => c[0].where.creatorId_platformVideoId.platformVideoId);
}

beforeEach(() => {
  vi.clearAllMocks();
  findUniqueMock.mockResolvedValue({
    id: "c1",
    platform: "TIKTOK",
    username: "creator",
    graphApiUnavailable: false,
  });
  // Identity mirror: echo each item's url back (keeps index alignment honest).
  mirrorThumbnailsMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) => ({
        url: it.url,
        durable: false,
        reason: "upstream-not-ok" as const,
      })),
  );
});

describe("refreshPublicCreator — empty platformVideoId upsert guard (HIGH)", () => {
  it("SKIPS videos with an empty platformVideoId and upserts only valid ones", async () => {
    tiktokMock.mockResolvedValueOnce([
      tiktokVideo("t1", "https://t/1.jpg"),
      tiktokVideo("", "https://t/blank.jpg"), // empty id → must be skipped
      tiktokVideo("t2", "https://t/2.jpg"),
    ]);

    const result = await refreshPublicCreator("c1");

    // Only the two real ids reach the DB — the '' row never upserts and cannot
    // collide on (creatorId, '').
    expect(upsertedIds()).toEqual(["t1", "t2"]);
    // No upsert was ever made with an empty platformVideoId.
    expect(upsertedIds()).not.toContain("");
    expect(result.videosFound).toBe(2);
    expect(result.error).toBeUndefined();
  });

  it("keeps thumbnail/id alignment correct after a mid-list skip", async () => {
    // The skipped middle row must NOT shift the thumbnail used for the row
    // after it — the loop indexes `mirroredThumbnails[i]` by the ORIGINAL
    // position, then continues past the empty-id row.
    tiktokMock.mockResolvedValueOnce([
      tiktokVideo("t1", "https://t/1.jpg"),
      tiktokVideo("", "https://t/blank.jpg"),
      tiktokVideo("t2", "https://t/2.jpg"),
    ]);

    await refreshPublicCreator("c1");

    const calls = upsertVideo.mock.calls as unknown as Array<
      [
        {
          where: { creatorId_platformVideoId: { platformVideoId: string } };
          create: { thumbnailUrl: string | null };
        },
      ]
    >;
    const byId = Object.fromEntries(
      calls.map((c) => [
        c[0].where.creatorId_platformVideoId.platformVideoId,
        c[0].create.thumbnailUrl,
      ]),
    );
    // t2 must still get ITS OWN thumbnail (index 2), not the skipped blank's.
    expect(byId["t1"]).toBe("https://t/1.jpg");
    expect(byId["t2"]).toBe("https://t/2.jpg");
  });

  it("does not upsert at all when every video has an empty id, but still marks success", async () => {
    tiktokMock.mockResolvedValueOnce([
      tiktokVideo("", "https://t/a.jpg"),
      tiktokVideo("", "https://t/b.jpg"),
    ]);

    const result = await refreshPublicCreator("c1");

    expect(upsertVideo).not.toHaveBeenCalled();
    expect(result.videosFound).toBe(0);
    // Loop completed cleanly → marks the creator scraped (no scrapeError).
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ scrapeError: null }),
      }),
    );
  });
});
