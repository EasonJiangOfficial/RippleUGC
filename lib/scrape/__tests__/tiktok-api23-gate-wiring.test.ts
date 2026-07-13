/**
 * Chokepoint tests — PR-A item 9. Every tiktok-api23 RapidAPI call at both
 * wired call sites (lib/scrape/tiktok-inspiration.ts's scrapeFromRapidApi,
 * lib/scrape/hashtag-discovery.ts's tiktokHashtagViaRapidApi) must pass the
 * daily-budget gate BEFORE the request fires — mirrors
 * lib/scrape/__tests__/looter2-gate.test.ts's pattern for the IG provider.
 *
 * Covers:
 *   - scrapeTikTokInspiration: a blocked "bulk" call skips Strategy 2 (no
 *     axios call, no meter) and falls through to Strategy 3/4 instead of
 *     throwing — gate-block degrades like any other Strategy-2 failure.
 *   - scrapeTikTokInspiration: "interactive" (the default) still succeeds
 *     when spend is below the bulk ceiling but at/above nothing — i.e. tier
 *     differentiation actually reaches the gate call.
 *   - discoverTikTokByHashtag: always runs the RapidAPI strategy at "bulk"
 *     (every real caller is a cron path) and is blocked the same way.
 *   - Fail-open on Redis error: the RapidAPI call still proceeds.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockAxiosGet, mockExecFile, redisMock } = vi.hoisted(() => ({
  mockAxiosGet: vi.fn(),
  mockExecFile: vi.fn(),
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

vi.mock("child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));

vi.mock("@/lib/scrape/proxy", () => ({ getProxyConfig: () => ({}) }));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));

import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";
import { discoverTikTokByHashtag } from "@/lib/scrape/hashtag-discovery";
import { TikTokApi23BudgetExhaustedError } from "@/lib/scrape/tiktok-api23-budget";

/** Force yt-dlp (Strategy 1) to fail so Strategy 2 (RapidAPI) is exercised. */
function ytDlpFails(): void {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
      (cb as (e: Error | null, out: string, err: string) => void)(
        new Error("yt-dlp boom"),
        "",
        "boom",
      );
    },
  );
}

/** Make today's metered tiktok-api23 spend read back as `n`. */
function setSpend(n: number) {
  redisMock.get.mockResolvedValue(String(n));
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  mockExecFile.mockReset();
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  process.env.RAPIDAPI_KEY = "test-key";
  process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000"; // limit 6000
  ytDlpFails();
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
});

describe("scrapeTikTokInspiration — gate blocks Strategy 2 before any HTTP / metering", () => {
  it("tier=bulk at the 80% ceiling skips RapidAPI, no axios call, falls through to profile-page/web-API", async () => {
    setSpend(4800); // bulk ceiling = 4800/6000

    // Strategies 3/4 (profile page, web API) both hit axios — return no data
    // so we can assert the overall call still completes (empty, not thrown)
    // and specifically that NO RapidAPI-shaped request happened.
    mockAxiosGet.mockResolvedValue({
      data: "<html><head><title>nope</title></head><body></body></html>",
    });

    await expect(
      scrapeTikTokInspiration("creator", 30, "bulk"),
    ).rejects.toThrow(/All strategies failed/);

    // Every axios call must have been to the HTML/web-API fallback, never to
    // the tiktok-api23 RapidAPI host.
    const calledUrls = mockAxiosGet.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.every((u) => !u.includes("tiktok-api23"))).toBe(true);
    // No metering happened for the blocked RapidAPI attempt.
    expect(redisMock.incrby).not.toHaveBeenCalled();
  });

  it("tier=bulk below the ceiling proceeds and returns RapidAPI results", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      data: { userInfo: { user: { secUid: "SEC1" } } },
      headers: {},
    });
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: {
          itemList: [
            {
              id: "v1",
              desc: "hi",
              stats: { playCount: 10, diggCount: 1, commentCount: 0 },
              createTime: 1700000000,
            },
          ],
        },
      },
      headers: {},
    });

    const videos = await scrapeTikTokInspiration("creator", 30, "bulk");
    expect(videos.map((v) => v.platformVideoId)).toEqual(["v1"]);
    // Metered — an allowed call increments both month + day buckets.
    expect(redisMock.incrby).toHaveBeenCalled();
  });

  it("default tier (interactive, unspecified) is NOT blocked by a bulk-range spend", async () => {
    setSpend(4800); // blocks bulk, but interactive ceiling is 6000
    mockAxiosGet.mockResolvedValueOnce({
      data: { userInfo: { user: { secUid: "SEC1" } } },
      headers: {},
    });
    mockAxiosGet.mockResolvedValueOnce({
      data: { data: { itemList: [{ id: "v2", stats: {}, createTime: 0 }] } },
      headers: {},
    });

    const videos = await scrapeTikTokInspiration("creator"); // no tier arg → "interactive"
    expect(videos.map((v) => v.platformVideoId)).toEqual(["v2"]);
  });

  it("fails OPEN on a Redis read error — the RapidAPI call still proceeds", async () => {
    redisMock.get.mockRejectedValue(new Error("redis down"));
    mockAxiosGet.mockResolvedValueOnce({
      data: { userInfo: { user: { secUid: "SEC1" } } },
      headers: {},
    });
    mockAxiosGet.mockResolvedValueOnce({
      data: { data: { itemList: [{ id: "v3", stats: {}, createTime: 0 }] } },
      headers: {},
    });

    const videos = await scrapeTikTokInspiration("creator", 30, "bulk");
    expect(videos.map((v) => v.platformVideoId)).toEqual(["v3"]);
  });
});

describe("discoverTikTokByHashtag — always runs the RapidAPI strategy at bulk tier", () => {
  it("blocked at 80% — skips RapidAPI and returns [] (best-effort discovery contract)", async () => {
    setSpend(4800);
    const result = await discoverTikTokByHashtag("fitness");
    expect(result).toEqual([]);
    const calledUrls = mockAxiosGet.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.every((u) => !u.includes("tiktok-api23"))).toBe(true);
  });

  it("allowed below the ceiling — proceeds and returns discovered videos", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      data: { challengeInfo: { challenge: { id: "CH1" } } },
      headers: {},
    });
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: {
          itemList: [
            {
              id: "hv1",
              author: { uniqueId: "creator1" },
              stats: { playCount: 5 },
              createTime: 1700000000,
            },
          ],
        },
      },
      headers: {},
    });

    const result = await discoverTikTokByHashtag("fitness");
    expect(result.map((v) => v.platformVideoId)).toEqual(["hv1"]);
  });
});
