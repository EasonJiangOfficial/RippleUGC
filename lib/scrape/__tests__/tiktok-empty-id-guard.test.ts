/**
 * Tests for the empty-platformVideoId guards in the TikTok inspiration
 * scraper (HIGH hardening bug).
 *
 * Both TikTok mappers previously produced `platformVideoId: ""` when the
 * source `id` field was missing:
 *   - scrapeViaYtDlp: `String(item.id ?? "")`
 *   - mapTikTokItem:  `String(item.id ?? item.video?.id ?? "")`
 *
 * PublicCreatorVideo.platformVideoId is a non-nullable String with a unique
 * `@@unique([creatorId, platformVideoId])` constraint, so '' is a legal value
 * and every empty-id item collides on `(creatorId, '')` — N videos collapse
 * into one garbage row. These tests prove empty-id items never enter the
 * returned array (the source-level fix), regardless of which strategy ran.
 *
 * yt-dlp is mocked at `child_process.execFile`; the RapidAPI / web-API paths
 * are mocked at `axios`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockExecFile = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));

// `./proxy` reads no env we care about here, but keep it deterministic so the
// scraper builds the same args every test run.
vi.mock("@/lib/scrape/proxy", () => ({
  getProxyConfig: () => ({}),
}));

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

let scrapeTikTokInspiration: typeof import("@/lib/scrape/tiktok-inspiration").scrapeTikTokInspiration;


/**
 * Drive `child_process.execFile(cmd, args, opts, cb)` — the scraper's yt-dlp
 * call — by invoking the trailing callback with the provided stdout (one JSON
 * object per line, matching `--dump-json`).
 */
function ytDlpReturns(lines: string): void {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
      (cb as (e: Error | null, out: string, err: string) => void)(
        null,
        lines,
        "",
      );
    },
  );
}

/** Force yt-dlp to fail so a fallback strategy is exercised instead. */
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

beforeEach(async () => {
  const mod = await import("@/lib/scrape/tiktok-inspiration");
  scrapeTikTokInspiration = mod.scrapeTikTokInspiration;
  delete process.env.RAPIDAPI_KEY;
  delete process.env.SCRAPE_PROXY_URL;
  delete process.env.SCRAPE_PROXY_URLS;
});

afterEach(() => {
  mockAxiosGet.mockReset();
  mockExecFile.mockReset();
});

describe("scrapeViaYtDlp — empty-id guard (HIGH)", () => {
  it("drops items with a missing/empty id and keeps valid ones", async () => {
    // Two valid ids + one with no id at all + one with id "" → only 2 survive.
    const stdout = [
      JSON.stringify({ id: "111", title: "a", view_count: 10 }),
      JSON.stringify({ title: "no id here", view_count: 20 }),
      JSON.stringify({ id: "", title: "empty id", view_count: 30 }),
      JSON.stringify({ id: "222", title: "b", view_count: 40 }),
    ].join("\n");
    ytDlpReturns(stdout);

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId)).toEqual(["111", "222"]);
    // No empty-string ids leaked through.
    expect(videos.every((v) => v.platformVideoId !== "")).toBe(true);
    // postUrl for the kept rows must reference the real id, not `undefined`.
    expect(videos[0].postUrl).not.toContain("/video/undefined");
    expect(videos[0].postUrl).not.toMatch(/\/video\/$/);
  });

  it("returns [] (and falls through) when EVERY yt-dlp item lacks an id", async () => {
    // All empty-id → yt-dlp yields 0 usable videos → strategy falls through.
    const stdout = [
      JSON.stringify({ title: "x" }),
      JSON.stringify({ id: "", title: "y" }),
    ].join("\n");
    // First call (yt-dlp) returns only empty-id rows; with no RAPIDAPI_KEY and
    // axios rejecting the HTML/web-API fallbacks, the whole scrape throws.
    ytDlpReturns(stdout);
    mockAxiosGet.mockRejectedValue(new Error("network down"));

    await expect(scrapeTikTokInspiration("creator")).rejects.toThrow(
      /All strategies failed/,
    );
  });
});

describe("mapTikTokItem — empty-id guard via web API (HIGH)", () => {
  it("drops empty-id items returned by the TikTok web API", async () => {
    ytDlpFails(); // force fall-through past strategy 1

    // Strategy 3 (profile page HTML) — return HTML with NO parseable data so it
    // yields [] and we fall through to strategy 4 (web API). The web API path
    // first GETs the profile page for secUid, then GETs item_list.
    const profileHtmlNoData = "<html><head><title>nope</title></head><body></body></html>";
    const profileHtmlWithSecUid =
      '<html><body><script>"secUid":"SEC123"</script></body></html>';
    const itemListPayload = {
      itemList: [
        { id: "aaa", desc: "valid", stats: { playCount: 5 } },
        { desc: "no id", stats: { playCount: 9 } }, // no id, no video.id
        { id: "", desc: "empty id", stats: { playCount: 1 } },
        { video: { id: "bbb" }, desc: "nested id", stats: { playCount: 7 } },
      ],
    };

    // Call order:
    //  1) scrapeFromProfilePage GET profile → no data
    //  2) scrapeFromWebApi GET profile → secUid
    //  3) scrapeFromWebApi GET item_list → payload
    mockAxiosGet
      .mockResolvedValueOnce({ data: profileHtmlNoData })
      .mockResolvedValueOnce({ data: profileHtmlWithSecUid })
      .mockResolvedValueOnce({ data: itemListPayload });

    const videos = await scrapeTikTokInspiration("creator");

    // Only the two items that resolve a real id survive (top-level + nested).
    expect(videos.map((v) => v.platformVideoId).sort()).toEqual(["aaa", "bbb"]);
    expect(videos.every((v) => v.platformVideoId !== "")).toBe(true);
    expect(videos.some((v) => v.postUrl.includes("/video/undefined"))).toBe(
      false,
    );
  });
});
