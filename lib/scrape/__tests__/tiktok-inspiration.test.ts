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

import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";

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
      "invalid TikTok username — needs correction",
    );
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("rejects a ref: placeholder username WITHOUT calling any strategy", async () => {
    await expect(
      scrapeTikTokInspiration("ref:tiktok:1234567890"),
    ).rejects.toThrow("invalid TikTok username — needs correction");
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
