/**
 * scrapeTikTokInspiration — strategy order, junk-username guard, and the
 * compact per-strategy scrapeError summary (2026-07 IPRoyal-proxy-402 fix).
 *
 * See the module doc in lib/scrape/tiktok-inspiration.ts: tiktok-api23
 * (RapidAPI) is now Strategy 1 — it does NOT use SCRAPE_PROXY_URL, unlike
 * the 3 fallback strategies (yt-dlp, profile-page, web-API), which are all
 * proxied and 402 while the IPRoyal proxy is out of credit.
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

/** yt-dlp succeeds with one valid video — used to prove a strategy DID run. */
function ytDlpSucceeds(): void {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
      (cb as (e: Error | null, out: string, err: string) => void)(
        null,
        JSON.stringify({ id: "yt1", title: "t", view_count: 1 }),
        "",
      );
    },
  );
}

/** yt-dlp always fails — forces fall-through past Strategy 2. */
function ytDlpFails(msg = "yt-dlp boom"): void {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
      (cb as (e: Error | null, out: string, err: string) => void)(
        new Error(msg),
        "",
        "boom",
      );
    },
  );
}

function api23UserInfo(secUid = "SEC1") {
  return { data: { userInfo: { user: { secUid } } }, headers: {} };
}

function api23Posts(items: Array<Record<string, unknown>>) {
  return { data: { data: { itemList: items } }, headers: {} };
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  mockExecFile.mockReset();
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

describe("strategy order — api23 (RapidAPI) is attempted FIRST", () => {
  it("returns api23's videos WITHOUT ever invoking yt-dlp (mutation check: reordering back would call execFile)", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(
        api23Posts([{ id: "v1", stats: { playCount: 10 }, createTime: 1700000000 }]),
      );
    // If a regression puts yt-dlp back in front, this throws and fails the test.
    mockExecFile.mockImplementation(() => {
      throw new Error("yt-dlp should NOT have been called — api23 must run first");
    });

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId)).toEqual(["v1"]);
    expect(mockExecFile).not.toHaveBeenCalled();
    // First axios call must be the tiktok-api23 host, not a TikTok page URL.
    expect(String(mockAxiosGet.mock.calls[0][0])).toContain("tiktok-api23");
  });

  it("falls through to yt-dlp (Strategy 2) only when api23 returns 0 videos", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(api23Posts([])); // api23 succeeds but empty
    ytDlpSucceeds();

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId)).toEqual(["yt1"]);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("skips api23 (no key) and goes straight to yt-dlp, preserving the fallback", async () => {
    delete process.env.RAPIDAPI_KEY;
    ytDlpSucceeds();

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId)).toEqual(["yt1"]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("the 3 proxied fallbacks (yt-dlp, profile-page, web-API) still run in their original relative order when api23 fails", async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error("api23 down")); // Strategy 1 fails
    ytDlpFails(); // Strategy 2 fails
    // Strategy 3 (profile page) — no data.
    mockAxiosGet.mockResolvedValueOnce({
      data: "<html><head><title>nope</title></head><body></body></html>",
    });
    // Strategy 4 (web API) — profile fetch (secUid) then item_list.
    mockAxiosGet.mockResolvedValueOnce({
      data: '<html><body><script>"secUid":"SEC9"</script></body></html>',
    });
    mockAxiosGet.mockResolvedValueOnce({
      data: { itemList: [{ id: "w1", stats: { playCount: 3 } }] },
    });

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId)).toEqual(["w1"]);
  });
});

describe("junk-username guard", () => {
  it("rejects a username with spaces WITHOUT calling any strategy", async () => {
    await expect(scrapeTikTokInspiration("Ryan Vee")).rejects.toThrow(
      "invalid TikTok username — needs correction",
    );
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("rejects a ref: placeholder username WITHOUT calling any strategy", async () => {
    await expect(
      scrapeTikTokInspiration("ref:tiktok:1234567890"),
    ).rejects.toThrow("invalid TikTok username — needs correction");
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("accepts a leading @ and a valid handle, and attempts the strategies", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(api23UserInfo())
      .mockResolvedValueOnce(api23Posts([{ id: "v2", stats: {}, createTime: 0 }]));

    const videos = await scrapeTikTokInspiration("@cartdabart");
    expect(videos.map((v) => v.platformVideoId)).toEqual(["v2"]);
  });
});

describe("all-strategies-failed scrapeError summary", () => {
  it("includes a compact per-strategy breakdown instead of the old generic message", async () => {
    mockAxiosGet.mockRejectedValueOnce(
      Object.assign(new Error("Request failed with status code 402"), {
        isAxiosError: true,
      }),
    ); // api23
    ytDlpFails("proxy returned 402");
    mockAxiosGet.mockRejectedValueOnce(
      Object.assign(new Error("Request failed with status code 402"), {
        isAxiosError: true,
      }),
    ); // profile page
    mockAxiosGet.mockRejectedValueOnce(
      Object.assign(new Error("Request failed with status code 402"), {
        isAxiosError: true,
      }),
    ); // web API (profile fetch leg)

    const err: Error = await scrapeTikTokInspiration("creator").catch((e) => e);

    expect(err.message).toContain("Could not scrape @creator.");
    expect(err.message).toContain("All strategies failed:");
    expect(err.message).toMatch(/api23:.*402/);
    expect(err.message).toMatch(/ytdlp:.*402/);
    expect(err.message).toMatch(/profile:.*402/);
    expect(err.message).toMatch(/webapi:.*402/);
  });

  it("still matches the isPermanentScrapeError substrings backfill-mediaurls.ts relies on", async () => {
    mockAxiosGet.mockRejectedValue(new Error("network down"));
    ytDlpFails();

    const err: Error = await scrapeTikTokInspiration("creator").catch((e) => e);

    expect(err.message).toMatch(/Could not scrape @/i);
    expect(err.message).toMatch(/All strategies failed/i);
  });
});
