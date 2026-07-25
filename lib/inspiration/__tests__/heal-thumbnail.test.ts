/**
 * Direct unit tests for lib/inspiration/heal-thumbnail.ts's Instagram
 * RapidAPI scraper fallback rung (added per owner ruling 2026-07-24: "if it
 * fails just use a scraper" — the free IG oEmbed rung was removed entirely,
 * not kept as a first hop, after a live probe confirmed it was a categorical
 * credential-type mismatch that failed 100% of the time; see this module's
 * top-of-file docstring for the full evidence chain).
 *
 * app/api/thumbnail/__tests__/route.test.ts already covers the end-to-end
 * HTTP route behavior (using the global vitest.setup.ts redis-pubsub stub,
 * which always reports a cache miss). This file instead:
 *   - Exercises `recoverFreshInstagramUrlViaScraper` and
 *     `recoverFreshThumbnailUrl` directly, with a STATEFUL fake Redis so the
 *     anti-fanout negative-cache behavior (suppress a repeat scraper call
 *     within the TTL; allow retry once the cache entry is gone) can be
 *     precisely asserted — the global stub can't do this since `.get()`
 *     always resolves null.
 *   - Confirms non-Instagram platforms (TikTok, YouTube, unrecognised) never
 *     reach the Instagram scraper, at both the dispatcher level
 *     (`recoverFreshThumbnailUrl`) and the request-time core level
 *     (`serveHealingThumbnail`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const trendUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const pcvUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const tfevUpdate = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { update: trendUpdate },
    publicCreatorVideo: { update: pcvUpdate },
    trendingFormatExampleVideo: { update: tfevUpdate },
    platformPost: { update: vi.fn(async () => ({})) },
  },
}));

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { get: axiosGet } }));

const fetchInstagramPostViaRapidApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: fetchInstagramPostViaRapidApiMock,
}));

const mirrorBytesMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnailBytes: mirrorBytesMock };
});

// A STATEFUL fake — unlike vitest.setup.ts's global stub (always a cache
// miss), this actually remembers what was `set` so the negative-cache
// suppression / expiry behavior can be tested precisely.
let redisStore: Map<string, string>;
const redisGetMock = vi.hoisted(() => vi.fn());
const redisSetMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({ get: redisGetMock, set: redisSetMock }),
  createSubscriber: () => ({ get: redisGetMock, set: redisSetMock }),
  publishPostEvent: () => undefined,
}));

beforeEach(() => {
  vi.clearAllMocks();
  redisStore = new Map<string, string>();
  redisGetMock.mockImplementation(async (key: string) => redisStore.get(key) ?? null);
  redisSetMock.mockImplementation(
    async (key: string, val: string, ...args: unknown[]) => {
      const nx = args.includes("NX");
      if (nx && redisStore.has(key)) return null;
      redisStore.set(key, val);
      return "OK";
    },
  );
  mirrorBytesMock.mockResolvedValue(null);
});

const IG_URL = "https://www.instagram.com/p/abc/";
const TIKTOK_URL = "https://www.tiktok.com/@x/video/1";
const YOUTUBE_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const FRESH_URL = "https://scontent.cdninstagram.com/v/fresh.jpg?sig=new";

function scraperResult(thumbnailUrl: string | null) {
  return {
    thumbnailUrl,
    platformVideoId: "123",
    caption: null,
    mediaUrl: null,
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: null,
  };
}

describe("recoverFreshInstagramUrlViaScraper", () => {
  it("returns the scraped thumbnail URL on success and does not record a miss", async () => {
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(FRESH_URL));
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(result).toBe(FRESH_URL);
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledWith(IG_URL, {
      tier: "bulk",
    });
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("returns null and negative-caches the miss when the scraper returns no data", async () => {
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(null));
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(result).toBeNull();
    expect(redisSetMock).toHaveBeenCalledWith(
      `ig-thumb-heal:scraper-miss:${IG_URL}`,
      "1",
      "EX",
      4 * 60 * 60,
      "NX",
    );
  });

  it("returns null (never throws) when the scraper call rejects, e.g. budget exhausted", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Error("Looter2BudgetExhaustedError"),
    );
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    await expect(recoverFreshInstagramUrlViaScraper(IG_URL)).resolves.toBeNull();
    expect(redisSetMock).toHaveBeenCalled(); // miss recorded, no infinite retry
  });

  it("anti-fanout: suppresses a repeat scraper call for the same post within the negative-cache TTL", async () => {
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(null));
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const first = await recoverFreshInstagramUrlViaScraper(IG_URL);
    const second = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(first).toBeNull();
    expect(second).toBeNull();
    // The second call hit the negative cache and never called the scraper.
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledTimes(1);
  });

  it("anti-fanout does not permanently blank a recoverable tile: once the cache entry is gone, the scraper is retried", async () => {
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(null));
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const first = await recoverFreshInstagramUrlViaScraper(IG_URL);
    expect(first).toBeNull();
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledTimes(1);

    // Simulate the 4h TTL having elapsed (real Redis would expire the key).
    redisStore.clear();

    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(FRESH_URL));
    const third = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(third).toBe(FRESH_URL);
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledTimes(2);
  });
});

describe("recoverFreshThumbnailUrl — dispatcher platform gating", () => {
  it("INSTAGRAM goes straight to the scraper — no oEmbed / axios call at all", async () => {
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(FRESH_URL));
    const { recoverFreshThumbnailUrl } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshThumbnailUrl("INSTAGRAM", IG_URL);

    expect(result).toBe(FRESH_URL);
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledTimes(1);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("TIKTOK uses free oEmbed and never reaches the Instagram scraper", async () => {
    axiosGet.mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } });
    const { recoverFreshThumbnailUrl } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshThumbnailUrl("TIKTOK", TIKTOK_URL);

    expect(result).toBe(FRESH_URL);
    expect(axiosGet).toHaveBeenCalledWith(
      "https://www.tiktok.com/oembed",
      expect.objectContaining({ params: { url: TIKTOK_URL } }),
    );
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
  });

  it("YOUTUBE is deterministic — no network call, never reaches the Instagram scraper", async () => {
    const { recoverFreshThumbnailUrl } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshThumbnailUrl("YOUTUBE", YOUTUBE_URL);

    expect(result).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    expect(axiosGet).not.toHaveBeenCalled();
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
  });

  it("an unrecognised platform returns null without calling anything", async () => {
    const { recoverFreshThumbnailUrl } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshThumbnailUrl("FACEBOOK", "https://facebook.com/x");

    expect(result).toBeNull();
    expect(axiosGet).not.toHaveBeenCalled();
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
  });

  it("a missing postUrl returns null without calling anything", async () => {
    const { recoverFreshThumbnailUrl } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    expect(await recoverFreshThumbnailUrl("INSTAGRAM", null)).toBeNull();
    expect(await recoverFreshThumbnailUrl("INSTAGRAM", undefined)).toBeNull();
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
  });
});

describe("serveHealingThumbnail — non-Instagram rows never reach the Instagram scraper", () => {
  it("a TIKTOK row with an expired stored URL recovers via oEmbed, not the IG scraper", async () => {
    axiosGet
      .mockRejectedValueOnce(new Error("expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce({
        status: 200,
        data: new Uint8Array([1, 2, 3]).buffer,
        headers: { "content-type": "image/jpeg" },
      });
    const { serveHealingThumbnail } = await import("@/lib/inspiration/heal-thumbnail");

    const res = await serveHealingThumbnail("id1", "PUBLIC_CREATOR_VIDEO", {
      thumbnailUrl: "https://p16-sign.tiktokcdn.com/expired.jpg",
      postUrl: TIKTOK_URL,
      platform: "TIKTOK",
    });

    expect(res.status).toBe(200);
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
  });

  it("a YOUTUBE row with a dead stored URL recovers deterministically, not via the IG scraper", async () => {
    axiosGet
      .mockRejectedValueOnce(new Error("dead"))
      .mockResolvedValueOnce({
        status: 200,
        data: new Uint8Array([1, 2, 3]).buffer,
        headers: { "content-type": "image/jpeg" },
      });
    const { serveHealingThumbnail } = await import("@/lib/inspiration/heal-thumbnail");

    const res = await serveHealingThumbnail("id1", "TREND_VIDEO", {
      thumbnailUrl: "https://i.ytimg.com/vi/old/hqdefault.jpg",
      postUrl: YOUTUBE_URL,
      platform: "YOUTUBE",
    });

    expect(res.status).toBe(200);
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
  });

  it("an unrecognised platform with no stored URL falls straight to the transparent pixel, no scraper call", async () => {
    const { serveHealingThumbnail } = await import("@/lib/inspiration/heal-thumbnail");

    const res = await serveHealingThumbnail("id1", "TREND_VIDEO", {
      thumbnailUrl: null,
      postUrl: "https://example.com/post/1",
      platform: "TWITTER",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/gif");
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
    expect(axiosGet).not.toHaveBeenCalled();
  });
});
