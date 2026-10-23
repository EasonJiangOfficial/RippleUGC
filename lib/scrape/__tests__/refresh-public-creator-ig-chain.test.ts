import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findExistingVideosMock = vi.hoisted(() =>
  vi.fn(async (): Promise<Array<{ platformVideoId: string }>> => []),
);
const upsertVideoMock = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findExistingVideosMock,
      upsert: upsertVideoMock,
      // Auto-popularity recompute (2026-07-24): refreshPublicCreator now
      // folds recomputeAutoPopularity's MAX(viewCount) aggregate into its
      // success write, so a rotation-scraped stray's maxVideoViews stops
      // going stale. Default to "no videos" — these tests assert scrape
      // behavior, not the popularity derivation (see
      // refresh-public-creator-auto-popularity.test.ts for that).
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
    },
    // PR-B: refreshPublicCreator now probes for a PFM-connected account
    // before scraping. Default to "no PFM data" so this pre-existing test
    // keeps exercising the scrape path unchanged.
    connectedAccount: {
      findFirst: vi.fn(async () => null),
    },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff:
    igCreatorPostsRapidWithCutoff,
}));

vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(async () => []),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the IG feed/reels chain, not profile sync).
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

const igCreator = {
  id: "c-ig",
  platform: "INSTAGRAM",
  username: "someone",
};

const video = {
  platformVideoId: "vid1",
  caption: "hello",
  thumbnailUrl: null,
  mediaUrl: null,
  postUrl: "https://www.instagram.com/reel/AAA/",
  viewCount: 10,
  likeCount: 2,
  commentCount: 1,
  // Relative, not the frozen "2026-06-01" this used to hard-code (changed
  // 2026-09-03). The inspiration library now bounds DISCOVERY to 14 days
  // (lib/scrape/incremental-sync.ts#INSPIRATION_DISCOVERY_DAYS), so a
  // wall-clock date silently aged out of the window and made this fixture
  // a brand-new 3-month-old post. Neither this test nor the ones below
  // are about post age, so the fixture is kept recent; the window itself
  // is asserted in inspiration-window.test.ts.
  postedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
};

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;
let Looter2RateLimitError: typeof import("@/lib/scrape/looter2").Looter2RateLimitError;

beforeEach(async () => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "test-key";
  findUniqueMock.mockResolvedValue(igCreator);
  findExistingVideosMock.mockResolvedValue([]);

  const [refreshMod, looter2Mod] = await Promise.all([
    import("@/lib/scrape/refresh-public-creator"),
    import("@/lib/scrape/looter2"),
  ]);
  refreshPublicCreator = refreshMod.refreshPublicCreator;
  Looter2RateLimitError = looter2Mod.Looter2RateLimitError;
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("refreshPublicCreator — Instagram Looter2 path", () => {
  it("uses Looter2 directly with the incremental known-ID set", async () => {
    findExistingVideosMock.mockResolvedValueOnce([
      { platformVideoId: "known-video" },
    ]);
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [video],
      cutoffApplied: false,
    });

    const result = await refreshPublicCreator("c-ig");

    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledTimes(1);
    const [username, limit, incremental] =
      igCreatorPostsRapidWithCutoff.mock.calls[0];
    expect(username).toBe("someone");
    expect(limit).toBe(50);
    expect(incremental.knownPlatformPostIds).toEqual(
      new Set(["known-video"]),
    );
    expect(result.videosFound).toBe(1);
    expect(result.error).toBeUndefined();
    expect(upsertVideoMock).toHaveBeenCalledTimes(1);
  });

  it("treats an explicit HTTP-200 empty provider result as a successful zero-video refresh", async () => {
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [],
      cutoffApplied: false,
    });

    const result = await refreshPublicCreator("c-ig");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(0);
    expect(upsertVideoMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c-ig" },
        data: expect.objectContaining({ scrapeError: null }),
      }),
    );
  });

  it("treats an empty cutoff result as a successful incremental refresh", async () => {
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [],
      cutoffApplied: true,
    });

    const result = await refreshPublicCreator("c-ig");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(0);
  });

  it("returns a clear configuration error without calling the provider when RAPIDAPI_KEY is missing", async () => {
    delete process.env.RAPIDAPI_KEY;

    const result = await refreshPublicCreator("c-ig");

    expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();
    expect(result.error).toMatch(/RAPIDAPI_KEY is not configured/);
  });

  it("surfaces provider failures without an all-strategies wrapper", async () => {
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(
      new Error("Looter2 /user-feeds malformed HTTP 200 response"),
    );

    const result = await refreshPublicCreator("c-ig");

    expect(result.error).toBe(
      "Looter2 /user-feeds malformed HTTP 200 response",
    );
    expect(result.error).not.toMatch(/all (methods|strategies) failed/i);
  });

  it("rethrows typed Looter2 rate limits after persisting scrapeError for the worker", async () => {
    const rateLimit = new Looter2RateLimitError(
      "/reels",
      17_000,
      "Too Many Requests",
    );
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(rateLimit);

    await expect(refreshPublicCreator("c-ig")).rejects.toBe(rateLimit);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-ig" },
      data: expect.objectContaining({ scrapeError: rateLimit.message, lastScrapedAt: expect.any(Date) }),
    });
  });
});
