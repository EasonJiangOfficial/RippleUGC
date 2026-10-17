/**
 * scrapeTikTokInspiration — junk-username guard and the compact scrapeError
 * summary (2026-07 IPRoyal-proxy-402 fix, then the proxy removal PR).
 *
 * See the module doc in lib/scrape/tiktok-inspiration.ts: tiktok-api23
 * (RapidAPI) is the SOLE strategy — the 3 proxied fallbacks (yt-dlp,
 * profile-page, web-API) were removed along with the IPRoyal proxy they
 * depended on, so a failed/empty api23 attempt is now terminal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockAxiosGet, redisMock } = vi.hoisted(() => ({
  mockAxiosGet: vi.fn(),
  redisMock: {
    get: vi.fn(),
    set: vi.fn(),
    incrby: vi.fn(),
    expire: vi.fn(),
  },
}));

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: (...args: unknown[]) => mockAxiosGet(...args) },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));

import {
  scrapeTikTokInspiration,
  resolveTikTokPlayableUrl,
  fetchTikTokPostDetailViaRapidApi,
} from "@/lib/scrape/tiktok-inspiration";

const TIKTOK_POST_URL = "https://www.tiktok.com/@creator/video/7123456789012345678";
const RESOLVED_CDN_URL = "https://v16m.tiktokcdn-us.com/abc123/video.mp4";

function api23UserInfo(secUid = "SEC1") {
  return { data: { userInfo: { user: { secUid } } }, headers: {} };
}

function api23Posts(items: Array<Record<string, unknown>>) {
  return { data: { data: { itemList: items } }, headers: {} };
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  process.env.RAPIDAPI_KEY = "test-key";
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
  delete process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT;
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
  delete process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT;
});

describe("api23 is the sole strategy", () => {
  it("returns api23's videos, hitting the tiktok-api23 host first and only", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(
        api23Posts([{ id: "v1", stats: { playCount: 10 }, createTime: 1700000000 }]),
      );

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId)).toEqual(["v1"]);
    // Every axios call must be the tiktok-api23 host — no TikTok page URLs
    // (the proxied profile-page/web-API strategies are gone).
    for (const call of mockAxiosGet.mock.calls) {
      expect(String(call[0])).toContain("tiktok-api23");
    }
  });

  it("an api23 success with 0 videos is terminal — throws the all-strategies-failed error", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(api23Posts([])); // api23 succeeds but empty

    const err: Error = await scrapeTikTokInspiration("creator").catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("Could not scrape @creator.");
    expect(err.message).toContain("api23: 0 videos");
  });

  it("a missing RAPIDAPI_KEY is terminal and named in the summary", async () => {
    delete process.env.RAPIDAPI_KEY;

    const err: Error = await scrapeTikTokInspiration("creator").catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("api23: skipped (no RAPIDAPI_KEY)");
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

describe("junk-username guard", () => {
  it("rejects a username with spaces WITHOUT calling any strategy", async () => {
    await expect(scrapeTikTokInspiration("Ryan Vee")).rejects.toThrow(
      "invalid TikTok username, needs correction",
    );
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("rejects a ref: placeholder username WITHOUT calling any strategy", async () => {
    await expect(
      scrapeTikTokInspiration("ref:tiktok:1234567890"),
    ).rejects.toThrow("invalid TikTok username, needs correction");
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("accepts a leading @ and a valid handle, and attempts the scrape", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(api23Posts([{ id: "v2", stats: {}, createTime: 0 }]));

    const videos = await scrapeTikTokInspiration("@cartdabart");
    expect(videos.map((v) => v.platformVideoId)).toEqual(["v2"]);
  });
});

describe("all-strategies-failed scrapeError summary", () => {
  it("includes the compact api23 breakdown instead of the old generic message", async () => {
    mockAxiosGet.mockRejectedValueOnce(
      Object.assign(new Error("Request failed with status code 402"), {
        isAxiosError: true,
      }),
    );

    const err: Error = await scrapeTikTokInspiration("creator").catch((e) => e);

    expect(err.message).toContain("Could not scrape @creator.");
    expect(err.message).toContain("All strategies failed:");
    expect(err.message).toMatch(/api23:.*402/);
  });

  it("still matches the isPermanentScrapeError substrings backfill-mediaurls.ts relies on", async () => {
    mockAxiosGet.mockRejectedValue(new Error("network down"));

    const err: Error = await scrapeTikTokInspiration("creator").catch((e) => e);

    expect(err.message).toMatch(/Could not scrape @/i);
    expect(err.message).toMatch(/All strategies failed/i);
  });
});

describe("resolveTikTokPlayableUrl", () => {
  it("hits /api/download/video with the post url and resolves the 'play' field", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: { play: RESOLVED_CDN_URL, play_watermark: "https://other-host/watermarked.mp4" },
      headers: {},
    });

    const resolved = await resolveTikTokPlayableUrl(TIKTOK_POST_URL, "test-key");

    expect(resolved).toEqual({ url: RESOLVED_CDN_URL, contentType: "video/mp4" });
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockAxiosGet.mock.calls[0];
    expect(String(url)).toContain("tiktok-api23");
    expect(String(url)).toContain("/api/download/video");
    expect((config as { params?: Record<string, unknown> }).params).toEqual({
      url: TIKTOK_POST_URL,
    });
  });

  it("never returns play_watermark — only the un-watermarked 'play' field", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: { play_watermark: "https://v16m.tiktokcdn-us.com/watermarked.mp4" },
      headers: {},
    });

    const resolved = await resolveTikTokPlayableUrl(TIKTOK_POST_URL, "test-key");

    // No "play" field at all — falls through to null rather than ever
    // substituting the watermarked rendition.
    expect(resolved).toBeNull();
  });

  it("returns null when the response carries no usable 'play' field", async () => {
    mockAxiosGet.mockResolvedValueOnce({ data: {}, headers: {} });

    expect(await resolveTikTokPlayableUrl(TIKTOK_POST_URL, "test-key")).toBeNull();
  });

  it("returns null (never throws) when the RapidAPI call fails", async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error("socket hang up"));

    expect(await resolveTikTokPlayableUrl(TIKTOK_POST_URL, "test-key")).toBeNull();
  });

  it("returns null without calling RapidAPI when the daily budget is exhausted", async () => {
    // dailyLimit() falls back to 6000/day with no env override (beforeEach
    // deletes both limit knobs); "interactive" is blocked at 100% of that.
    redisMock.get.mockResolvedValueOnce("6000");

    const resolved = await resolveTikTokPlayableUrl(TIKTOK_POST_URL, "test-key");

    expect(resolved).toBeNull();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

describe("fetchTikTokPostDetailViaRapidApi", () => {
  it("hits /api/post/detail with the numeric videoId and maps the item through mapTikTokItem", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        itemInfo: {
          itemStruct: {
            id: "7123456789012345678",
            desc: "a caption",
            author: { uniqueId: "creator" },
            video: { cover: "https://p16-sign.tiktokcdn-us.com/cover.jpeg" },
            stats: { playCount: 100, diggCount: 10, commentCount: 2 },
            createTime: 1700000000,
          },
        },
      },
      headers: {},
    });

    const video = await fetchTikTokPostDetailViaRapidApi(
      "7123456789012345678",
      "test-key",
    );

    expect(video).toMatchObject({
      platformVideoId: "7123456789012345678",
      caption: "a caption",
      viewCount: 100,
      likeCount: 10,
      commentCount: 2,
      // Same "never populate mediaUrl eagerly" rule as the list scrape.
      mediaUrl: null,
    });
    const [url, config] = mockAxiosGet.mock.calls[0];
    expect(String(url)).toContain("/api/post/detail");
    expect((config as { params?: Record<string, unknown> }).params).toEqual({
      videoId: "7123456789012345678",
    });
  });

  it("returns null when the endpoint carries no itemStruct", async () => {
    mockAxiosGet.mockResolvedValueOnce({ data: {}, headers: {} });

    expect(
      await fetchTikTokPostDetailViaRapidApi("123", "test-key"),
    ).toBeNull();
  });

  it("returns null (never throws) when the RapidAPI call fails", async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error("timeout"));

    expect(
      await fetchTikTokPostDetailViaRapidApi("123", "test-key"),
    ).toBeNull();
  });
});

describe("backfill pagination (owner 2026-10-17: at least 30 videos per creator)", () => {
  function items(prefix: string, n: number) {
    return Array.from({ length: n }, (_, i) => ({
      id: `${prefix}${i}`,
      stats: { playCount: 1 },
      createTime: 1700000000 - i,
    }));
  }
  function page(list: Array<Record<string, unknown>>, hasMore: boolean, cursor: string | null) {
    return { data: { data: { itemList: list, hasMore, cursor } }, headers: {} };
  }
  const postsCalls = () =>
    mockAxiosGet.mock.calls.filter((c) => String(c[0]).endsWith("/api/user/posts"));

  it("a backfill (limit 50) follows the cursor past api23's 35-per-page cap", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(page(items("a", 35), true, "cur-1"))
      .mockResolvedValueOnce(page(items("b", 35), true, "cur-2"));

    const videos = await scrapeTikTokInspiration("creator", 50);

    expect(videos).toHaveLength(50);
    expect(postsCalls().map((c) => (c[1] as { params: { cursor: string } }).params.cursor)).toEqual([
      "0",
      "cur-1",
    ]);
  });

  it("stops at the end of the profile (hasMore false) — a small account is not over-fetched", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(page(items("a", 12), false, "cur-1"));

    const videos = await scrapeTikTokInspiration("creator", 50);

    expect(videos).toHaveLength(12);
    expect(postsCalls()).toHaveLength(1);
  });

  it("a routine scrape (default limit 30) never pages, even on a short page", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(page(items("a", 10), true, "cur-1"));

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos).toHaveLength(10);
    expect(postsCalls()).toHaveLength(1);
  });

  it("a failed later page keeps the pages already fetched instead of failing the scrape", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(page(items("a", 35), true, "cur-1"))
      .mockRejectedValueOnce(new Error("Request failed with status code 429"));

    const videos = await scrapeTikTokInspiration("creator", 50);

    expect(videos).toHaveLength(35);
  });
});
