/**
 * PR-B — end-to-end wiring: refreshPublicCreator prefers PFM's already-synced
 * PlatformPost data over a paid RapidAPI/tiktok-api23 scrape when the
 * PublicCreator maps to a PFM-connected ConnectedAccount with fresh data.
 *
 * See lib/scrape/pfm-preferred.ts for the account-matching + id-
 * reconciliation design, and pfm-preferred-matching.test.ts /
 * pfm-preferred-transform.test.ts for isolated unit coverage of those
 * pieces. This file proves the WIRING: refreshPublicCreator actually calls
 * into pfm-preferred, actually skips the scraper + budget path on success,
 * and actually falls back correctly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() => vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []));
const upsertVideo = vi.hoisted(() => vi.fn(async (args: any) => ({ id: `row-${args.where.creatorId_platformVideoId.platformVideoId}` })));
const connectedAccountFindFirst = vi.hoisted(() => vi.fn());
const platformPostFindFirstMock = vi.hoisted(() => vi.fn());
const platformPostFindManyMock = vi.hoisted(() => vi.fn());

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
      findFirst: connectedAccountFindFirst,
    },
    platformPost: {
      findFirst: platformPostFindFirstMock,
      findMany: platformPostFindManyMock,
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrapeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the PFM-preferred sourcing path, not profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));

vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (thumbnailMirrorFields, isDurableThumbnailUrl)
  // and stub ONLY the network+S3 call, so the durable/ephemeral distinction
  // this suite relies on is computed by production code, not re-implemented
  // here. The stub reports every non-null url as successfully mirrored.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) => items.map((it) => ({ url: it.url, durable: it.url != null })),
  };
});

vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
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

const NOW = new Date("2026-07-13T12:00:00Z");
const FRESH_SYNC = new Date("2026-07-13T09:00:00Z"); // 3h ago
const STALE_SYNC = new Date("2026-07-13T02:00:00Z"); // 10h ago

function pfmAccount(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "ca1",
    username: "creatorhandle",
    platform: "TIKTOK",
    provider: "POST_FOR_ME",
    disconnectedAt: null,
    ...overrides,
  };
}

describe("refreshPublicCreator — PFM-preferred path (happy paths)", () => {
  it("TikTok: PFM-connected + fresh sync -> reads PlatformPost, scraper NOT called, budget untouched", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      findUniqueMock.mockResolvedValueOnce({
        id: "c1",
        platform: "TIKTOK",
        username: "creatorhandle",
      });
      findManyVideos.mockResolvedValueOnce([]); // no prior scrape history
      connectedAccountFindFirst.mockResolvedValueOnce(pfmAccount());
      platformPostFindFirstMock.mockResolvedValueOnce({ viewsSyncedAt: FRESH_SYNC });
      platformPostFindManyMock.mockResolvedValueOnce([
        {
          platformPostId: "7123456789012345678",
          caption: "hello",
          mediaUrl: "https://cdn.example.com/thumb.jpg",
          permalinkUrl: "https://www.tiktok.com/@creatorhandle/video/7123456789012345678",
          viewCount: 1000,
          likeCount: 50,
          commentCount: 5,
          postedAt: new Date("2026-07-10T00:00:00Z"),
        },
      ]);

      const result = await refreshPublicCreator("c1");

      expect(result.error).toBeUndefined();
      expect(result.sourcedFrom).toBe("pfm");
      expect(result.videosFound).toBe(1);
      // The whole point: no paid scrape call, so no RapidAPI/tiktok-api23
      // budget counter is ever touched (they live inside these mocked fns).
      expect(tiktokScrapeMock).not.toHaveBeenCalled();
      expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();

      // Metric mapping — assert the EXACT values landed on the upsert, not
      // just that upsert was called.
      expect(upsertVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            platformVideoId: "7123456789012345678",
            viewCount: 1000,
            likeCount: 50,
            commentCount: 5,
          }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("YouTube: PFM-connected + fresh sync -> now produces videos (previously always skipped for YOUTUBE)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      findUniqueMock.mockResolvedValueOnce({
        id: "c1",
        platform: "YOUTUBE",
        username: "channelhandle",
        // The identity anchor. A YouTube `username` is a channel TITLE, so
        // the account can only ever be resolved through this FK — see
        // pfm-preferred-youtube-identity.test.ts for the refusal cases.
        sourcedFromConnectedAccountId: "ca1",
      });
      findManyVideos.mockResolvedValueOnce([]);
      connectedAccountFindFirst.mockResolvedValueOnce(
        pfmAccount({ platform: "YOUTUBE", username: "channelhandle" }),
      );
      platformPostFindFirstMock.mockResolvedValueOnce({ viewsSyncedAt: FRESH_SYNC });
      platformPostFindManyMock.mockResolvedValueOnce([
        {
          platformPostId: "dQw4w9WgXcQ",
          caption: "a video",
          mediaUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          permalinkUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          viewCount: 200,
          likeCount: 10,
          commentCount: 1,
          postedAt: new Date("2026-07-11T00:00:00Z"),
        },
      ]);

      const result = await refreshPublicCreator("c1");

      expect(result.error).toBeUndefined();
      expect(result.sourcedFrom).toBe("pfm");
      expect(result.videosFound).toBe(1);
      expect(upsertVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ platformVideoId: "dQw4w9WgXcQ" }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("refreshPublicCreator — non-connected creator (regression: scrape path unchanged)", () => {
  it("Instagram: no PFM account linked -> falls through to RapidAPI scrape, unaffected by PR-B", async () => {
    process.env.RAPIDAPI_KEY = "k";
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "INSTAGRAM",
      username: "notconnected",
    });
    findManyVideos.mockResolvedValueOnce([]);
    connectedAccountFindFirst.mockResolvedValueOnce(null); // no linked PFM account
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [
        {
          platformVideoId: "111",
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

    const result = await refreshPublicCreator("c1");

    expect(result.sourcedFrom).toBe("scrape");
    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledTimes(1);
    // PlatformPost was never read for the video-building path (no account).
    expect(platformPostFindManyMock).not.toHaveBeenCalled();
  });
});

describe("refreshPublicCreator — stale/empty PlatformPost sync falls back to RapidAPI (logged)", () => {
  it("TikTok: PFM-connected but sync is STALE (>6h) -> falls back to scrape, logs the fallback", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      findUniqueMock.mockResolvedValueOnce({
        id: "c1",
        platform: "TIKTOK",
        username: "stalehandle",
      });
      findManyVideos.mockResolvedValueOnce([]);
      connectedAccountFindFirst.mockResolvedValueOnce(
        pfmAccount({ username: "stalehandle" }),
      );
      platformPostFindFirstMock.mockResolvedValueOnce({ viewsSyncedAt: STALE_SYNC });
      tiktokScrapeMock.mockResolvedValueOnce([]);

      const result = await refreshPublicCreator("c1");

      expect(result.sourcedFrom).toBe("scrape");
      expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
      // PlatformPost's video-building query is never reached on the stale path.
      expect(platformPostFindManyMock).not.toHaveBeenCalled();
      const loggedFallback = logSpy.mock.calls.some((call) =>
        String(call[0]).includes("stale-or-empty-sync"),
      );
      expect(loggedFallback).toBe(true);
    } finally {
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("TikTok: PFM-connected but ZERO PlatformPost rows (empty sync) -> falls back to scrape", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "emptyhandle",
    });
    findManyVideos.mockResolvedValueOnce([]);
    connectedAccountFindFirst.mockResolvedValueOnce(
      pfmAccount({ username: "emptyhandle" }),
    );
    platformPostFindFirstMock.mockResolvedValueOnce(null); // no synced rows at all
    tiktokScrapeMock.mockResolvedValueOnce([]);

    const result = await refreshPublicCreator("c1");

    expect(result.sourcedFrom).toBe("scrape");
    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
  });
});

describe("refreshPublicCreator — Instagram shortcode<->pk reconciliation (no duplicates)", () => {
  const igCreator = {
    id: "c1",
    platform: "INSTAGRAM",
    username: "igcreator",
  };
  const igAccount = pfmAccount({ platform: "INSTAGRAM", username: "igcreator" });
  const SHORTCODE = "DauKYFGEryw";
  // HARD-CODED (not computed via the function under test) so the mutation
  // smoke check actually exercises these assertions: if igShortcodeToPk is
  // broken, the value refreshPublicCreator computes at runtime diverges
  // from this literal and the dedupe assertions below go red. Verified via
  // an independent reference implementation of the same (published, pure)
  // base64url IG media-id algorithm.
  const PK = "3940132359198915760";

  it("PFM row whose URL shortcode resolves to an existing scraped PK row -> reuses the PK id (no duplicate)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      findUniqueMock.mockResolvedValueOnce(igCreator);
      // Existing scraped row stored under the PK representation.
      findManyVideos.mockResolvedValueOnce([{ platformVideoId: PK }]);
      connectedAccountFindFirst.mockResolvedValueOnce(igAccount);
      platformPostFindFirstMock.mockResolvedValueOnce({ viewsSyncedAt: FRESH_SYNC });
      platformPostFindManyMock.mockResolvedValueOnce([
        {
          platformPostId: "17900000000000123", // PFM's Graph media id (irrelevant to dedupe)
          caption: "reel",
          mediaUrl: "https://cdn.example.com/t.jpg",
          permalinkUrl: `https://www.instagram.com/reel/${SHORTCODE}/`,
          viewCount: 500,
          likeCount: 20,
          commentCount: 2,
          postedAt: new Date("2026-07-09T00:00:00Z"),
        },
      ]);

      await refreshPublicCreator("c1");

      // Upserted under the PK id — matches the pre-existing row, no new row.
      expect(upsertVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            creatorId_platformVideoId: { creatorId: "c1", platformVideoId: PK },
          },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("PFM row whose URL shortcode matches an existing scraped SHORTCODE row -> reuses the shortcode id (no duplicate)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      findUniqueMock.mockResolvedValueOnce(igCreator);
      // Existing scraped row stored under the SHORTCODE representation
      // (the single-video / URL-parse path's convention).
      findManyVideos.mockResolvedValueOnce([{ platformVideoId: SHORTCODE }]);
      connectedAccountFindFirst.mockResolvedValueOnce(igAccount);
      platformPostFindFirstMock.mockResolvedValueOnce({ viewsSyncedAt: FRESH_SYNC });
      platformPostFindManyMock.mockResolvedValueOnce([
        {
          platformPostId: "17900000000000456",
          caption: "reel2",
          mediaUrl: "https://cdn.example.com/t2.jpg",
          permalinkUrl: `https://www.instagram.com/reel/${SHORTCODE}/`,
          viewCount: 300,
          likeCount: 15,
          commentCount: 1,
          postedAt: new Date("2026-07-09T00:00:00Z"),
        },
      ]);

      await refreshPublicCreator("c1");

      expect(upsertVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            creatorId_platformVideoId: {
              creatorId: "c1",
              platformVideoId: SHORTCODE,
            },
          },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("PFM row with an UNPARSEABLE permalink URL -> treated as new under PFM's own id (no crash, no duplicate false-merge)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      findUniqueMock.mockResolvedValueOnce(igCreator);
      findManyVideos.mockResolvedValueOnce([{ platformVideoId: PK }]); // unrelated existing row
      connectedAccountFindFirst.mockResolvedValueOnce(igAccount);
      platformPostFindFirstMock.mockResolvedValueOnce({ viewsSyncedAt: FRESH_SYNC });
      platformPostFindManyMock.mockResolvedValueOnce([
        {
          platformPostId: "17900000000000999",
          caption: "broken url",
          mediaUrl: null,
          permalinkUrl: "not a valid url at all",
          viewCount: 10,
          likeCount: 1,
          commentCount: 0,
          postedAt: new Date("2026-07-09T00:00:00Z"),
        },
      ]);

      const result = await refreshPublicCreator("c1");

      // Must not throw, must still succeed, and must NOT collide with the
      // unrelated PK row already tracked for this creator.
      expect(result.error).toBeUndefined();
      expect(upsertVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            creatorId_platformVideoId: {
              creatorId: "c1",
              platformVideoId: "17900000000000999",
            },
          },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("refreshPublicCreator — TikTok matched via video-id overlap despite a spc_* fallback username", () => {
  it("username match fails (spc_*), but overlap with an existing scraped video id resolves the account", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      findUniqueMock.mockResolvedValueOnce({
        id: "c1",
        platform: "TIKTOK",
        username: "realhandle",
      });
      // Prior scrape history — this is what makes the overlap match possible.
      findManyVideos.mockResolvedValueOnce([
        { platformVideoId: "7200000000000000001" },
      ]);
      // No username match (PFM only has a spc_* fallback for this account).
      connectedAccountFindFirst.mockResolvedValueOnce(null);
      // But the video-id overlap check resolves it.
      platformPostFindFirstMock
        .mockResolvedValueOnce({
          connectedAccount: pfmAccount({ username: "spc_9f8e7d" }),
        }) // findConnectedPfmAccount's overlap lookup
        .mockResolvedValueOnce({ viewsSyncedAt: FRESH_SYNC }); // freshness check
      platformPostFindManyMock.mockResolvedValueOnce([
        {
          platformPostId: "7200000000000000001",
          caption: "same video, now with fresh metrics",
          mediaUrl: "https://cdn.example.com/t.jpg",
          permalinkUrl: "https://www.tiktok.com/@spc_9f8e7d/video/7200000000000000001",
          viewCount: 9999,
          likeCount: 500,
          commentCount: 50,
          postedAt: new Date("2026-07-09T00:00:00Z"),
        },
      ]);

      const result = await refreshPublicCreator("c1");

      expect(result.sourcedFrom).toBe("pfm");
      expect(tiktokScrapeMock).not.toHaveBeenCalled();
      expect(upsertVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            viewCount: 9999,
            likeCount: 500,
            commentCount: 50,
          }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
