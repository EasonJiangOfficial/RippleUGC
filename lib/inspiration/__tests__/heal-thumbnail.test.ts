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
 *   - Unit 1 (2026-07-24): a budget/quota denial must not write a
 *     negative-cache miss entry — it carries ZERO information about the
 *     post — while a genuine provider "not found" still does.
 *   - Unit 2 (2026-07-24): `classifyInstagramRecoveryAttempt` /
 *     `classifyTikTokRecoveryAttempt` — the dead-state-tracking classifiers
 *     consumed by scripts/backfill-mirror-thumbnails.ts — correctly tell a
 *     REAL negative answer from the provider (Instagram `status: false`;
 *     TikTok oEmbed HTTP 400) apart from every other failure mode.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
// The REAL classes (the module mock above deliberately passes them through) —
// heal-thumbnail's negative-cache guard `instanceof`-checks them, so a stub
// would silently disable the exemption these tests assert.
import {
  Looter2PaymentRequiredError,
  Looter2RateLimitError,
} from "@/lib/scrape/looter2";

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
vi.mock("axios", () => ({ default: { get: axiosGet }, isAxiosError: vi.fn() }));

const fetchInstagramPostViaRapidApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: fetchInstagramPostViaRapidApiMock,
}));

// classifyLooter2PostFetch backs the NEW classify* functions (Unit 2) —
// separate from fetchInstagramPostViaRapidApi, which the UNCHANGED
// recoverFreshInstagramUrlViaScraper (still used by the live serve path)
// keeps using above.
const classifyLooter2PostFetchMock = vi.hoisted(() => vi.fn());
// The two provider-denial error CLASSES keep their real implementations —
// heal-thumbnail's negative-cache guard `instanceof`-checks them, so stubbing
// them away would silently disable the exemption this suite asserts.
vi.mock("@/lib/scrape/looter2", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/scrape/looter2")>(
      "@/lib/scrape/looter2",
    );
  return {
    Looter2PaymentRequiredError: actual.Looter2PaymentRequiredError,
    Looter2RateLimitError: actual.Looter2RateLimitError,
    classifyLooter2PostFetch: classifyLooter2PostFetchMock,
  };
});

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

  it("returns null (never throws) when the scraper call rejects with a GENERIC (non-budget) error, and still negative-caches — fail-safe", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Error("boom — unexpected crash"),
    );
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    await expect(recoverFreshInstagramUrlViaScraper(IG_URL)).resolves.toBeNull();
    // Anything OTHER than a budget denial still writes the miss — only the
    // budget-denial case is exempted (see the two tests directly below).
    expect(redisSetMock).toHaveBeenCalled();
  });

  // ─── Unit 1 (2026-07-24): budget denial must NOT poison the negative
  // cache, while a genuine provider "not found" still does. Measured, not
  // theoretical: a cache-bypassing backfill probe found 25 rows PROVEN
  // recoverable, of which only 4 were healed by the very next pass — the
  // other ~21 were suppressed by miss entries written during budget
  // denials, still inside their 4h TTL. ───────────────────────────────────

  it("a BUDGET/QUOTA denial (Looter2BudgetExhaustedError) writes NO negative-cache entry", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 100, 100),
    );
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(result).toBeNull();
    // The budget denial carries ZERO information about the post — it must
    // not suppress a genuinely-recoverable post's next retry.
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  // ─── Task #46 recurrence, one path over (2026-07-30) ──────────────────────
  // The exclusion above covered only OUR budget gate. It could not cover a
  // PROVIDER denial, because looter2's `/post` was the one endpoint that never
  // called `looter2RequestError` — a RapidAPI HTTP 402 arrived here as an
  // untyped "request-failed:402" and was recorded as a 4h scraper miss on a
  // post that was never broken. Now that /post types its 402/429 the same way
  // /id, /user-feeds and /reels do, the guard covers them too.
  //
  // The invariant is NOT "did it fail" but "did this failure tell us anything
  // about THE POST". A 402 and a 429 tell us nothing at all.

  it("a PROVIDER 402 (Looter2PaymentRequiredError) writes NO negative-cache entry", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Looter2PaymentRequiredError("/post", "plan exhausted"),
    );
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const result = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(result).toBeNull();
    // A billing denial must never stamp a live post as unrecoverable for 4h.
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("a PROVIDER 429 (Looter2RateLimitError) writes NO negative-cache entry either", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Looter2RateLimitError("/post", 60_000, "slow down"),
    );
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    await expect(recoverFreshInstagramUrlViaScraper(IG_URL)).resolves.toBeNull();
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("a provider 402 does not block the NEXT attempt — the very next request retries and heals", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Looter2PaymentRequiredError("/post", "plan exhausted"),
    );
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(
      scraperResult(FRESH_URL),
    );
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    await expect(recoverFreshInstagramUrlViaScraper(IG_URL)).resolves.toBeNull();
    await expect(recoverFreshInstagramUrlViaScraper(IG_URL)).resolves.toBe(
      FRESH_URL,
    );
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledTimes(2);
  });

  it("classifyInstagramRecoveryAttempt applies the SAME exemption — a 402 stays indeterminate and writes no miss", async () => {
    classifyLooter2PostFetchMock.mockRejectedValueOnce(
      new Looter2PaymentRequiredError("/post", "plan exhausted"),
    );
    const { classifyInstagramRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyInstagramRecoveryAttempt(IG_URL);

    // `indeterminate` (not `confirmed-gone`) is what RESETS a dead-state
    // confirmation streak rather than advancing it — a billing denial must
    // never contribute toward marking a row permanently dead.
    expect(outcome).toEqual({ kind: "indeterminate" });
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("a GENUINE provider 'not found' (scraper returns no data) DOES write a negative-cache entry", async () => {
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

  it("a budget denial does not block the NEXT attempt — no cache entry means the very next request retries", async () => {
    fetchInstagramPostViaRapidApiMock.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 100, 100),
    );
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(FRESH_URL));
    const { recoverFreshInstagramUrlViaScraper } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const first = await recoverFreshInstagramUrlViaScraper(IG_URL);
    const second = await recoverFreshInstagramUrlViaScraper(IG_URL);

    expect(first).toBeNull();
    expect(second).toBe(FRESH_URL);
    expect(fetchInstagramPostViaRapidApiMock).toHaveBeenCalledTimes(2);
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

// ─── Unit 2 (2026-07-24): dead-state classification ────────────────────────
//
// classifyInstagramRecoveryAttempt / classifyTikTokRecoveryAttempt are the
// NEW functions scripts/backfill-mirror-thumbnails.ts uses to tell a REAL
// negative answer from the provider apart from every other failure mode —
// only the former is evidence toward marking a row permanently dead (see
// lib/inspiration/thumbnail-dead-state.ts). These are separate from
// recoverFreshInstagramUrlViaScraper/recoverFreshTikTokUrl (unchanged, still
// used by the live serve path) so dead-state tracking never doubles the
// number of provider calls a single recovery attempt already makes.

describe("classifyInstagramRecoveryAttempt", () => {
  it("healed: extracts the thumbnail URL from a raw looter2 payload with no separate fetchInstagramPostViaRapidApi call", async () => {
    classifyLooter2PostFetchMock.mockResolvedValueOnce({
      kind: "ok",
      payload: { display_url: FRESH_URL },
    });
    const { classifyInstagramRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyInstagramRecoveryAttempt(IG_URL);

    expect(outcome).toEqual({ kind: "healed", url: FRESH_URL });
    expect(fetchInstagramPostViaRapidApiMock).not.toHaveBeenCalled();
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("confirmed-gone: a genuine looter2 status:false envelope IS the one signal that counts toward dead-state, and negative-caches", async () => {
    classifyLooter2PostFetchMock.mockResolvedValueOnce({
      kind: "confirmed-gone",
      detail: "media not found or unavailable",
    });
    const { classifyInstagramRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyInstagramRecoveryAttempt(IG_URL);

    expect(outcome.kind).toBe("confirmed-gone");
    expect(redisSetMock).toHaveBeenCalled();
  });

  it("indeterminate: an ambiguous/ network-ish looter2 failure carries no dead-state signal, but still negative-caches (fail-safe, anti-fanout)", async () => {
    classifyLooter2PostFetchMock.mockResolvedValueOnce({
      kind: "indeterminate",
      detail: "empty-payload",
    });
    const { classifyInstagramRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyInstagramRecoveryAttempt(IG_URL);

    expect(outcome).toEqual({ kind: "indeterminate" });
    expect(redisSetMock).toHaveBeenCalled();
  });

  it("a budget denial classifies as indeterminate (carries zero information) and does NOT negative-cache", async () => {
    classifyLooter2PostFetchMock.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 100, 100),
    );
    const { classifyInstagramRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyInstagramRecoveryAttempt(IG_URL);

    expect(outcome).toEqual({ kind: "indeterminate" });
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("skipped: a cache-suppressed post makes NO provider call at all — a total no-op, not an attempt", async () => {
    // Prime the negative cache exactly like recoverFreshInstagramUrlViaScraper would.
    fetchInstagramPostViaRapidApiMock.mockResolvedValueOnce(scraperResult(null));
    const { recoverFreshInstagramUrlViaScraper, classifyInstagramRecoveryAttempt } =
      await import("@/lib/inspiration/heal-thumbnail");
    await recoverFreshInstagramUrlViaScraper(IG_URL); // writes the miss cache

    const outcome = await classifyInstagramRecoveryAttempt(IG_URL);

    expect(outcome).toEqual({ kind: "skipped" });
    expect(classifyLooter2PostFetchMock).not.toHaveBeenCalled();
  });
});

describe("classifyTikTokRecoveryAttempt", () => {
  it("healed: extracts the oEmbed thumbnail URL", async () => {
    axiosGet.mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } });
    const { classifyTikTokRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyTikTokRecoveryAttempt(TIKTOK_URL);

    expect(outcome).toEqual({ kind: "healed", url: FRESH_URL });
  });

  it("confirmed-gone: TikTok oEmbed HTTP 400 is the one real negative signal for TikTok", async () => {
    axiosGet.mockRejectedValueOnce({ response: { status: 400 } });
    const { classifyTikTokRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyTikTokRecoveryAttempt(TIKTOK_URL);

    expect(outcome).toEqual({ kind: "confirmed-gone", reason: "tiktok-oembed-http-400" });
  });

  it("indeterminate: any other oEmbed failure (timeout, 500, no thumbnail in response) carries no dead-state signal", async () => {
    axiosGet.mockRejectedValueOnce({ response: { status: 500 } });
    const { classifyTikTokRecoveryAttempt } = await import(
      "@/lib/inspiration/heal-thumbnail"
    );

    const outcome = await classifyTikTokRecoveryAttempt(TIKTOK_URL);

    expect(outcome).toEqual({ kind: "indeterminate" });
  });
});
