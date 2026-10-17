/**
 * Guard test: refreshPublicCreator's platform branching.
 *
 * History, because the failure mode keeps changing shape:
 *   1. The original implementation was `if INSTAGRAM { … } else { TikTok }`,
 *      so a YOUTUBE row was silently scraped as TikTok.
 *   2. That was fixed with a YOUTUBE branch that THREW — which surfaced a red
 *      error to users for a platform we could not scrape at all.
 *   3. Then a graceful no-op skip, which also stamped `lastScrapedAt` (PR-A
 *      item 2) so an unscrapable row rotated out instead of sorting
 *      oldest-first forever.
 *   4. 2026-09-02: YouTube gained a REAL source — the official YouTube Data
 *      API v3 (lib/scrape/youtube-inspiration.ts). So the branch now fetches.
 *
 * What must still hold, and is asserted below:
 *   - a YouTube row NEVER reaches the Instagram or TikTok scraper;
 *   - a YouTube row the source cannot resolve to ONE channel writes NOTHING
 *     but its `lastScrapedAt` — no videos, no scrapeError, no red error;
 *   - FACEBOOK, which still has no source at all, takes the unchanged
 *     unsupported-platform skip.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      // refreshPublicCreator queries this to build the incremental-sync
      // known-ids set; the YOUTUBE guard runs BEFORE we touch the scraper,
      // but the findMany still executes so it needs a stub.
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({ id: "row-1" })),
      // recomputeAutoPopularity's MAX(viewCount), folded into the success
      // write. Only reached now that YouTube has a source and can succeed.
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    connectedAccount: { findFirst: vi.fn(async () => null) },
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

const tiktokScrape = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokScrape,
}));

// The YouTube Data API v3 source, mocked at the module boundary so this suite
// asserts refreshPublicCreator's WIRING and never makes a real quota-spending
// call. Its own behaviour is covered by youtube-inspiration.test.ts.
const ytFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/youtube-inspiration", () => ({
  fetchYouTubeCreatorVideos: (...args: unknown[]) => ytFetch(...args),
  youtubeChannelCreatorFields: () => ({ ytChannelId: "UC1", followerCount: 42 }),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the platform guard, not profile sync).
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

// PR-A item 6 — refresh-public-creator now imports these to enqueue
// enrichment for newly-scraped videos. Mocked here purely so importing the
// module under test doesn't reach for a real BullMQ/Redis connection (the
// YOUTUBE guard path never reaches the enqueue code, but the module-level
// import still needs a safe stand-in).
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


beforeEach(() => {
  vi.clearAllMocks();
});

describe("refreshPublicCreator — platform guard", () => {
  it("SKIPS an unresolvable YOUTUBE creator: no error, no scraper call, stamps lastScrapedAt only", async () => {
    ytFetch.mockResolvedValueOnce({
      videos: [],
      channel: null,
      skipped: "ambiguous-title",
      unitsSpent: 0,
    });
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "mkbhd",
      graphApiUnavailable: false,
    });

    const result = await refreshPublicCreator("c-yt");

    // Clean success-shaped result — no error surfaced to the worker / UI.
    expect(result.error).toBeUndefined();
    expect(result.platform).toBe("YOUTUBE");
    expect(result.username).toBe("mkbhd");
    expect(result.videosFound).toBe(0);

    // No OTHER platform's scraper is ever invoked for YouTube.
    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(igRapid).not.toHaveBeenCalled();
    expect(igGraph).not.toHaveBeenCalled();
    expect(igCreatorPostsRapid).not.toHaveBeenCalled();

    // The skip returns early — it must NOT write a scrapeError (which would
    // render as a red error), but it DOES stamp lastScrapedAt (and nothing
    // else) so the row rotates out of an orderBy: lastScrapedAt asc selection.
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-yt" },
      data: { lastScrapedAt: expect.any(Date) },
    });
  });

  it("ROUTES a YOUTUBE creator to the Data API source and upserts what it returns", async () => {
    ytFetch.mockResolvedValueOnce({
      videos: [
        {
          platformVideoId: "yt1",
          caption: "A real video",
          thumbnailUrl: "https://yt/1.jpg",
          mediaUrl: null,
          postUrl: "https://www.youtube.com/watch?v=yt1",
          viewCount: 1000,
          likeCount: 10,
          commentCount: 1,
          postedAt: new Date("2026-08-01T00:00:00Z"),
        },
      ],
      channel: {
        channelId: "UC1",
        title: "MKBHD",
        subscriberCount: 42,
        uploadsPlaylistId: "UU1",
        thumbnailUrl: null,
      },
      skipped: null,
      unitsSpent: 3,
    });
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "mkbhd",
      graphApiUnavailable: false,
    });

    const result = await refreshPublicCreator("c-yt");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(1);
    expect(ytFetch).toHaveBeenCalledTimes(1);
    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();
    // The resolved channel id lands on the creator row in the success write.
    const lastUpdate = updateMock.mock.calls.at(-1) as unknown as
      | [{ data: Record<string, unknown> }]
      | undefined;
    expect(lastUpdate?.[0].data).toMatchObject({
      ytChannelId: "UC1",
      followerCount: 42,
    });
  });

  it("still SKIPS FACEBOOK — it has no source at all", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-fb",
      platform: "FACEBOOK",
      username: "brandpage",
      graphApiUnavailable: false,
    });

    const result = await refreshPublicCreator("c-fb");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(0);
    expect(ytFetch).not.toHaveBeenCalled();
    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-fb" },
      data: { lastScrapedAt: expect.any(Date) },
    });
  });

  it("still routes TIKTOK to the TikTok scraper", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt",
      platform: "TIKTOK",
      username: "khabylame",
      graphApiUnavailable: false,
    });

    await refreshPublicCreator("c-tt");
    // verifier round 1, item 3 — tier is now threaded through to the TikTok
    // scraper; the default (no tier arg passed to refreshPublicCreator)
    // resolves to "interactive".
    expect(tiktokScrape).toHaveBeenCalledWith(
      "khabylame",
      // No stored videos yet → a backfill scrape asks for INSPIRATION_BACKFILL_FETCH.
      50,
      "interactive",
    );
  });
});
