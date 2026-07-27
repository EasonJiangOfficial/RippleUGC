/**
 * Chokepoint tests — PR-A item 9. Every tiktok-api23 RapidAPI call at both
 * wired call sites (lib/scrape/tiktok-inspiration.ts's scrapeFromRapidApi,
 * lib/scrape/hashtag-discovery.ts's tiktokSearchViaRapidApi) must pass the
 * daily-budget gate BEFORE the request fires — mirrors
 * lib/scrape/__tests__/looter2-gate.test.ts's pattern for the IG provider.
 *
 * RapidAPI (tiktok-api23) is the sole scrape strategy for both call sites —
 * the yt-dlp / profile-page / web-API strategies that used to run
 * alongside it depended on the IPRoyal residential proxy and were removed
 * along with it.
 *
 * Covers:
 *   - scrapeTikTokInspiration: a blocked "bulk" call skips the RapidAPI
 *     request (no axios call, no meter) and throws — gate-block surfaces
 *     the same "couldn't fetch" state as any other RapidAPI failure, since
 *     there is no further fallback strategy.
 *   - scrapeTikTokInspiration: "interactive" (the default) still succeeds
 *     when spend is below the bulk ceiling but at/above nothing — i.e. tier
 *     differentiation actually reaches the gate call.
 *   - discoverTikTokByHashtag: always runs the RapidAPI strategy at "bulk"
 *     (every real caller is a cron path) and is blocked the same way.
 *   - Fail-open on Redis error: the RapidAPI call still proceeds.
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
import { discoverTikTokByHashtag } from "@/lib/scrape/hashtag-discovery";
import { TikTokApi23BudgetExhaustedError } from "@/lib/scrape/tiktok-api23-budget";

/** Make today's metered tiktok-api23 spend read back as `n`. */
function setSpend(n: number) {
  redisMock.get.mockResolvedValue(String(n));
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  process.env.RAPIDAPI_KEY = "test-key";
  process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000"; // limit 6000
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
});

describe("scrapeTikTokInspiration — gate blocks RapidAPI before any HTTP / metering", () => {
  it("tier=bulk at the 80% ceiling skips RapidAPI entirely, no axios call, throws (no fallback strategy remains)", async () => {
    setSpend(4800); // bulk ceiling = 4800/6000

    await expect(
      scrapeTikTokInspiration("creator", 30, "bulk"),
    ).rejects.toThrow(/All strategies failed/);

    // Blocked before any HTTP call — RapidAPI was the only strategy.
    expect(mockAxiosGet).not.toHaveBeenCalled();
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
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("allowed below the ceiling — proceeds and returns discovered videos", async () => {
    setSpend(0);
    // Strategy 1 is /api/search/video (the challenge endpoints are dead —
    // see hashtag-challenge-info-dead.test.ts). `cursor: 0` is non-advancing,
    // so this is a single page.
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: {
        item_list: [
          {
            id: "hv1",
            author: { uniqueId: "creator1" },
            stats: { playCount: 5 },
            createTime: Math.floor(Date.now() / 1000),
          },
        ],
        cursor: 0,
      },
      headers: {},
    });

    const result = await discoverTikTokByHashtag("fitness");
    expect(result.map((v) => v.platformVideoId)).toEqual(["hv1"]);
    expect(String(mockAxiosGet.mock.calls[0][0])).toContain("/api/search/video");
  });
});
