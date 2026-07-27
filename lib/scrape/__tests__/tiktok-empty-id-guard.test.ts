/**
 * Tests for the empty-platformVideoId guard in the TikTok inspiration
 * scraper's mapper (HIGH hardening bug).
 *
 * `mapTikTokItem` previously produced `platformVideoId: ""` when the source
 * `id` field was missing:  `String(item.id ?? item.video?.id ?? "")`.
 *
 * PublicCreatorVideo.platformVideoId is a non-nullable String with a unique
 * `@@unique([creatorId, platformVideoId])` constraint, so '' is a legal value
 * and every empty-id item collides on `(creatorId, '')` — N videos collapse
 * into one garbage row. This test proves empty-id items never enter the
 * returned array (the source-level fix).
 *
 * RapidAPI (tiktok-api23) is the sole scrape strategy (the yt-dlp,
 * profile-page, and web-API strategies that used to precede/follow it were
 * removed along with the IPRoyal proxy they depended on) — mocked at axios.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();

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

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

let scrapeTikTokInspiration: typeof import("@/lib/scrape/tiktok-inspiration").scrapeTikTokInspiration;

beforeEach(async () => {
  const mod = await import("@/lib/scrape/tiktok-inspiration");
  scrapeTikTokInspiration = mod.scrapeTikTokInspiration;
  process.env.RAPIDAPI_KEY = "test-key";
});

afterEach(() => {
  mockAxiosGet.mockReset();
  delete process.env.RAPIDAPI_KEY;
});

describe("mapTikTokItem — empty-id guard via RapidAPI (HIGH)", () => {
  it("drops items with a missing/empty id and keeps valid ones (top-level + nested video.id)", async () => {
    // Step 1: resolve secUid. Step 2: fetch posts — 2 valid ids (one
    // top-level `id`, one nested `video.id`) + one item with no id at all +
    // one item with id "" → only the 2 valid ones survive.
    mockAxiosGet
      .mockResolvedValueOnce({
        data: { userInfo: { user: { secUid: "SEC123" } } },
        headers: {},
      })
      .mockResolvedValueOnce({
        data: {
          data: {
            itemList: [
              { id: "111", desc: "a", stats: { playCount: 10 } },
              { desc: "no id here", stats: { playCount: 20 } },
              { id: "", desc: "empty id", stats: { playCount: 30 } },
              {
                video: { id: "222" },
                desc: "nested id",
                stats: { playCount: 40 },
              },
            ],
          },
        },
        headers: {},
      });

    const videos = await scrapeTikTokInspiration("creator");

    expect(videos.map((v) => v.platformVideoId).sort()).toEqual([
      "111",
      "222",
    ]);
    // No empty-string ids leaked through.
    expect(videos.every((v) => v.platformVideoId !== "")).toBe(true);
    // postUrl for the kept rows must reference the real id, not `undefined`.
    expect(
      videos.some((v) => v.postUrl.includes("/video/undefined")),
    ).toBe(false);
  });

  it("throws when EVERY RapidAPI item lacks an id (0 usable videos, no fallback strategy left)", async () => {
    mockAxiosGet
      .mockResolvedValueOnce({
        data: { userInfo: { user: { secUid: "SEC123" } } },
        headers: {},
      })
      .mockResolvedValueOnce({
        data: {
          data: {
            itemList: [
              { desc: "x", stats: { playCount: 1 } },
              { id: "", desc: "y", stats: { playCount: 2 } },
            ],
          },
        },
        headers: {},
      });

    // All items map to null (no usable id) → RapidAPI yields 0 usable
    // videos → with no other strategy remaining, the whole scrape throws.
    await expect(scrapeTikTokInspiration("creator")).rejects.toThrow(
      /All strategies failed/,
    );
  });
});
