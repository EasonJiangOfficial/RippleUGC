/**
 * Tests that `refreshPublicCreator` builds the `knownPlatformPostIds` set
 * from `PublicCreatorVideo` rows and threads it into the IG RapidAPI
 * helper as `incremental` options.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() => vi.fn());
const upsertVideo = vi.hoisted(() => vi.fn(async () => ({})));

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

const igRapid = vi.hoisted(() => vi.fn());
const igGraph = vi.hoisted(() => vi.fn());
const igCreatorPostsRapid = vi.hoisted(() => vi.fn());
const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());

vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: igGraph,
  scrapeInstagramViaRapidApi: igRapid,
  fetchInstagramCreatorPostsViaRapidApi: igCreatorPostsRapid,
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(async () => []),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the incremental-sync cutoff, not profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));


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



afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("refreshPublicCreator — incremental-sync threading", () => {
  it("passes knownPlatformPostIds (built from PublicCreatorVideo) into the RapidAPI helper", async () => {
    process.env.RAPIDAPI_KEY = "k";
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "INSTAGRAM",
      username: "user1",
      graphApiUnavailable: false,
    });
    findManyVideos.mockResolvedValueOnce([
      { platformVideoId: "v-old-a" },
      { platformVideoId: "v-old-b" },
    ]);
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [
        {
          platformVideoId: "v-new",
          caption: "x",
          thumbnailUrl: null,
          mediaUrl: null,
          postUrl: "https://x",
          viewCount: 0,
          likeCount: 0,
          commentCount: 0,
          postedAt: new Date(),
        },
      ],
      cutoffApplied: false,
    });

    await refreshPublicCreator("c1");

    // Verify the helper was called with the incremental options.
    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledTimes(1);
    const [username, limit, opts] = igCreatorPostsRapidWithCutoff.mock.calls[0];
    expect(username).toBe("user1");
    expect(limit).toBe(50);
    // Set comparison via has().
    expect(opts).toBeDefined();
    const known = (opts as { knownPlatformPostIds: Set<string> })
      .knownPlatformPostIds;
    expect(known.has("v-old-a")).toBe(true);
    expect(known.has("v-old-b")).toBe(true);
    expect(known.has("v-new")).toBe(false);
  });

  it("passes an empty knownPlatformPostIds set on first-ever sync", async () => {
    process.env.RAPIDAPI_KEY = "k";
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "INSTAGRAM",
      username: "newuser",
      graphApiUnavailable: false,
    });
    findManyVideos.mockResolvedValueOnce([]); // no rows yet
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [
        {
          platformVideoId: "v1",
          caption: null,
          thumbnailUrl: null,
          mediaUrl: null,
          postUrl: "https://x",
          viewCount: 0,
          likeCount: 0,
          commentCount: 0,
          postedAt: new Date(),
        },
      ],
      cutoffApplied: false,
    });

    await refreshPublicCreator("c1");

    const opts = igCreatorPostsRapidWithCutoff.mock.calls[0][2] as {
      knownPlatformPostIds: Set<string>;
    };
    expect(opts.knownPlatformPostIds.size).toBe(0);
  });

  it("skips Graph API fallback + does NOT throw when RapidAPI cutoff fires with empty videos (codex P1-2)", async () => {
    // When the cutoff fires legitimately (creator has 500+ already-synced
    // old posts, no new content in 30d), the helper returns
    // `{ videos: [], cutoffApplied: true }`. The chain MUST treat that as
    // a successful zero-upsert refresh — not a scrape failure that falls
    // through to Graph API and ends up writing a scrapeError on a healthy
    // account.
    process.env.RAPIDAPI_KEY = "k";
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "INSTAGRAM",
      username: "longtail",
      graphApiUnavailable: false,
    });
    findManyVideos.mockResolvedValueOnce([
      { platformVideoId: "old1" },
      { platformVideoId: "old2" },
    ]);
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [],
      cutoffApplied: true, // cutoff fired — success, no new content
    });

    const result = await refreshPublicCreator("c1");

    // Critical: NO error, NO Graph API call, lastScrapedAt bumped + scrapeError cleared.
    expect(result.error).toBeUndefined();
    expect(igGraph).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalled();
    // The update should clear scrapeError + bump lastScrapedAt (the success branch).
    const calls = updateMock.mock.calls as unknown as Array<
      Array<{ data: { lastScrapedAt: Date; scrapeError: null } }>
    >;
    expect(calls.length).toBeGreaterThan(0);
    const updateArg = calls[0][0];
    expect(updateArg.data.scrapeError).toBeNull();
    expect(updateArg.data.lastScrapedAt).toBeInstanceOf(Date);
  });
});
