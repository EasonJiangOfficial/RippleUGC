import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  igGate: vi.fn(),
  ttGate: vi.fn(),
  ytGate: vi.fn(),
  rapid: vi.fn(),
  google: vi.fn(),
  usage: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({ get: mocks.get, set: mocks.set }),
}));
vi.mock("../looter2", () => ({
  LOOTER2_HOST: "instagram-looter2.p.rapidapi.com",
  looter2RequestHeaders: mocks.igGate,
}));
vi.mock("../tiktok-api23-budget", () => ({
  ensureTikTokApi23Budget: mocks.ttGate,
}));
vi.mock("../youtube-data-budget", () => ({
  ensureYouTubeUnitBudget: mocks.ytGate,
  burnRemainingYouTubeBudget: vi.fn(),
}));
vi.mock("@/lib/capacity/instrument", () => ({
  captureRapidApiHeaders: vi.fn(),
  meterRapidApiRequest: mocks.rapid,
  meterYouTubeApiUnits: mocks.google,
}));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: mocks.usage }));
import {
  createBoostedFeedScraper,
  parseBoostedInstagramPage,
  parseBoostedTikTokPage,
} from "../boosted-public-feed";
it("does not spend a provider request after an advisory was cancelled", async () => {
  const controller = new AbortController(); controller.abort();
  const fetch = vi.fn();
  await expect(createBoostedFeedScraper("INSTAGRAM", { signal: controller.signal, fetch }).resolve("handle")).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
const ig = () => ({
  pk: "3912497889073777967",
  code: "ABC",
  taken_at: 1788768000,
  user: { pk: "1" },
  media_type: 2,
  play_count: null,
  like_count: 0,
  comment_count: 3,
});
const tt = () => ({
  id: "7234567890123456789",
  createTime: 1788768000,
  author: { secUid: "actor", uniqueId: "sample" },
  video: {},
  stats: { playCount: 0, diggCount: null, commentCount: 2, shareCount: 1 },
});
const response = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(null);
  mocks.set.mockResolvedValue("OK");
  mocks.igGate.mockResolvedValue({ "x-rapidapi-key": "synthetic" });
  process.env.RAPIDAPI_KEY = "synthetic";
  process.env.GOOGLE_API_KEY = "synthetic";
});
describe("public account identity and history", () => {
  it("preserves null metrics and canonical shortcode plus exact long source ID", () => {
    const page = parseBoostedInstagramPage(
      { items: [ig()], more_available: true, next_max_id: "cursor" },
      "1",
      "feed",
    );
    expect(page.posts[0]).toMatchObject({
      id: "ABC",
      sourceId: "3912497889073777967",
      views: null,
      likes: 0,
    });
    expect(JSON.parse(page.cursor!)).toEqual({ stage: "feed", next: "cursor" });
  });
  it("recovers a media id the provider sent as a rounded number from its shortcode (a whole page used to fail)", () => {
    // @meer.builds reels page 2, 2026-11-10: item 5's pk came as the JSON number
    // 4022532961619944000 (> 2^53) and the page failed as "payload" every retry.
    const reel = (code: string, pk: unknown) => ({
      media: {
        code,
        pk,
        id: typeof pk === "string" ? `${pk}_61028852417` : undefined,
        user: { pk: 61028852417 },
        taken_at: 1793743526,
        media_type: 2,
        product_type: "clips",
        caption: { text: "Lil Tony fans, does this sound like YOU?" },
        play_count: 1200,
      },
    });
    const page = parseBoostedInstagramPage(
      {
        items: [
          reel("DfS6GqSqCJA", 4022532961619944000), // unsafe number
          reel("DfVzgfBqR_W", "4023391549436776534"), // string: used as is
        ],
        paging_info: { more_available: false },
        status: "ok",
      },
      "61028852417",
      "reels",
    );
    expect(page.posts.map((p) => [p.id, p.sourceId])).toEqual([
      ["DfS6GqSqCJA", "4022532961619944000"],
      ["DfVzgfBqR_W", "4023391549436776534"],
    ]);
  });
  it("still refuses a shortcode that is not one", () => {
    expect(() =>
      parseBoostedInstagramPage(
        { items: [{ media: { code: "bad code!", pk: 1e30, user: { pk: 1 }, taken_at: 1, media_type: 2 } }], paging_info: { more_available: false } },
        "1",
        "reels",
      ),
    ).toThrow();
  });
  it("walks the reels feed after the grid and completes only on an explicit terminal", () => {
    expect(
      JSON.parse(
        parseBoostedInstagramPage(
          { items: [], more_available: false },
          "1",
          "feed",
        ).cursor!,
      ),
    ).toEqual({ stage: "reels", next: null });
    expect(
      parseBoostedInstagramPage(
        { items: [], paging_info: { more_available: false } },
        "1",
        "reels",
      ).cursor,
    ).toBeNull();
    expect(() => parseBoostedInstagramPage({ items: [] }, "1", "feed")).toThrow(
      "payload",
    );
    expect(() =>
      parseBoostedInstagramPage(
        { items: [], more_available: true },
        "1",
        "feed",
      ),
    ).toThrow("payload");
  });
  it("a recent Instagram scan visits both tabs before exhausting a long grid", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ items: [ig()], more_available: true, next_max_id: "grid-2" }))
      .mockResolvedValueOnce(response({
        items: [{ ...ig(), code: "REEL_ONLY" }],
        paging_info: { more_available: true, max_id: "reels-2" },
      }))
      .mockResolvedValueOnce(response({ items: [ig()], more_available: false }))
      .mockResolvedValueOnce(response({ items: [], paging_info: { more_available: false } }));
    const scraper = createBoostedFeedScraper("INSTAGRAM", { fetch });
    const cutoff = new Date("2026-09-06T00:00:00Z");
    const grid = await scraper.posts("1", null, undefined, cutoff);
    const reels = await scraper.posts("1", grid.cursor, undefined, cutoff);
    const gridLast = await scraper.posts("1", reels.cursor, undefined, cutoff);
    const reelsLast = await scraper.posts("1", gridLast.cursor, undefined, cutoff);
    const requests = fetch.mock.calls.map(([input]) => new URL(input));
    expect(requests.map((url) => [url.pathname, url.searchParams.get("max_id")])).toEqual([
      ["/user-feeds", null], ["/reels", null], ["/user-feeds", "grid-2"], ["/reels", "reels-2"],
    ]);
    expect(reels.posts.map((post) => post.id)).toEqual(["REEL_ONLY"]);
    expect(reelsLast.cursor).toBeNull();
  });
  it("accepts a verified collaborator and refuses an unrelated author", () => {
    expect(() =>
      parseBoostedInstagramPage(
        { items: [ig()], more_available: false },
        "other",
        "feed",
      ),
    ).toThrow("payload");
    const post = { ...ig(), coauthor_producers: [{ pk: "other" }] };
    expect(
      parseBoostedInstagramPage(
        { items: [post], more_available: false },
        "other",
        "feed",
      ).posts,
    ).toHaveLength(1);
  });
  it("TikTok preserves hidden metrics, identity and string pagination", () => {
    expect(
      parseBoostedTikTokPage(
        { data: { itemList: [tt()], hasMore: true, cursor: "987654321" } },
        "actor",
      ),
    ).toMatchObject({
      cursor: "987654321",
      posts: [{ views: 0, likes: null }],
    });
    expect(() =>
      parseBoostedTikTokPage(
        { data: { itemList: [tt()], hasMore: false } },
        "other",
      ),
    ).toThrow("payload");
    expect(() =>
      parseBoostedTikTokPage(
        { data: { itemList: [], hasMore: true } },
        "actor",
      ),
    ).toThrow("payload");
    expect(() =>
      parseBoostedTikTokPage({ data: { itemList: [] } }, "actor"),
    ).toThrow("payload");
    expect(() =>
      parseBoostedTikTokPage(
        { data: { itemList: [], hasMore: false, statusCode: 10216 } },
        "actor",
      ),
    ).toThrow("payload");
  });
  it("TikTok: an account with no public posts is a finished, empty history", () => {
    // The shape tiktok-api23 returned on production for three empty accounts.
    expect(
      parseBoostedTikTokPage(
        { data: { extra: {}, log_pb: {}, statusCode: 0, status_code: 0, status_msg: "" } },
        "actor",
      ),
    ).toEqual({ posts: [], cursor: null });
    expect(() =>
      parseBoostedTikTokPage({ data: { statusCode: 10216 } }, "actor"),
    ).toThrow("payload");
    expect(() => parseBoostedTikTokPage({ data: {} }, "actor")).toThrow(
      "payload",
    );
    expect(() =>
      parseBoostedTikTokPage({ data: { statusCode: 0, hasMore: true } }, "actor"),
    ).toThrow("payload");
  });
  it("rejects unknown dates rather than minting today's earnings", () => {
    expect(() =>
      parseBoostedInstagramPage(
        { items: [{ ...ig(), taken_at: null }], more_available: false },
        "1",
        "feed",
      ),
    ).toThrow("payload");
    expect(() =>
      parseBoostedTikTokPage(
        { data: { itemList: [{ ...tt(), createTime: null }], hasMore: false } },
        "actor",
      ),
    ).toThrow("payload");
  });
});
describe("bounded metered requests", () => {
  it("uses the IG bulk gate, lossless JSON and opaque cursor without redirects", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(
          '{"items":[{"pk":3912497889073777967,"code":"ABC","taken_at":1788768000,"user":{"pk":"1"}}],"more_available":false}',
        ),
      );
    const client = createBoostedFeedScraper("INSTAGRAM", { fetch: fetcher });
    const page = await client.posts(
      "1",
      JSON.stringify({ stage: "feed", next: "a?b&c" }),
    );
    expect(page.posts[0].sourceId).toBe("3912497889073777967");
    expect(mocks.igGate).toHaveBeenCalledWith("bulk");
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get("max_id")).toBe(
      "a?b&c",
    );
    expect(fetcher.mock.calls[0][1].redirect).toBe("error");
    expect(mocks.usage).toHaveBeenCalledTimes(1);
  });
  it("stops before an extra call when its per-pass budget is exhausted", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async () =>
        response({ data: { itemList: [], hasMore: false } }),
      );
    const client = createBoostedFeedScraper("TIKTOK", {
      fetch: fetcher,
      maxRequests: 1,
    });
    await client.posts("actor", null);
    await expect(client.posts("actor", null)).rejects.toMatchObject({
      kind: "budget",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not call the provider when its daily gate rejects", async () => {
    mocks.ttGate.mockRejectedValueOnce(new Error("budget"));
    const fetcher = vi.fn();
    await expect(
      createBoostedFeedScraper("TIKTOK", { fetch: fetcher }).posts(
        "actor",
        null,
      ),
    ).rejects.toMatchObject({ kind: "budget" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(mocks.rapid).not.toHaveBeenCalled();
  });
  it("persists and honors Retry-After across client instances", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(response({}, 429, { "Retry-After": "120" }));
    await expect(
      createBoostedFeedScraper("TIKTOK", { fetch: fetcher }).posts(
        "actor",
        null,
      ),
    ).rejects.toMatchObject({ kind: "rate-limit", retryAfterMs: 120000 });
    mocks.get.mockResolvedValue(String(Date.now() + 120000));
    await expect(
      createBoostedFeedScraper("TIKTOK", { fetch: fetcher }).posts(
        "actor",
        null,
      ),
    ).rejects.toMatchObject({ kind: "rate-limit" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledTimes(1);
  });
  it("returns sanitized transport/config errors without blind retries", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("secret query"));
    const error = await createBoostedFeedScraper("TIKTOK", { fetch: fetcher })
      .posts("actor", null)
      .catch((e) => e);
    expect(error.message).not.toContain("secret");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("resumes YouTube at page 21 without resolving the channel again", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [
            {
              contentDetails: {
                videoId: "v1",
                videoPublishedAt: "2026-09-07T00:00:00Z",
              },
            },
          ],
          nextPageToken: "page22",
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: "v1",
              snippet: {
                channelId: "UC1",
                publishedAt: "2026-09-07T00:00:00Z",
              },
              statistics: { viewCount: "150" },
            },
          ],
        }),
      );
    const page = await createBoostedFeedScraper("YOUTUBE", {
      fetch: fetcher,
    }).posts(JSON.stringify({ actor: "UC1", playlist: "UU1" }), "page21");
    expect(page.cursor).toBe("page22");
    expect(page.posts[0]).toMatchObject({ views: 150, likes: null });
    expect(
      new URL(fetcher.mock.calls[0][0]).searchParams.get("pageToken"),
    ).toBe("page21");
    expect(mocks.ytGate).toHaveBeenCalledTimes(2);
    expect(mocks.google).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.some(([url]) =>
        new URL(url).pathname.endsWith("/search"),
      ),
    ).toBe(false);
  });
  it("YouTube: the caption is the title when the description is empty (Shorts), else the title still wins", async () => {
    // 2026-11-07: every public-feed YouTube caption was "" (`description ?? title`
    // keeps an empty description), so caption matching could never place a Short.
    const listing = () =>
      response({
        items: [
          { contentDetails: { videoId: "v1", videoPublishedAt: "2026-11-05T20:13:03Z" } },
          { contentDetails: { videoId: "v2", videoPublishedAt: "2026-11-05T21:00:00Z" } },
        ],
      });
    const details = () =>
      response({
        items: [
          { id: "v1", snippet: { channelId: "UC1", publishedAt: "2026-11-05T20:13:03Z", title: "Lil Tony fans, does this sound like YOU?", description: "" }, statistics: { viewCount: "77" } },
          { id: "v2", snippet: { channelId: "UC1", publishedAt: "2026-11-05T21:00:00Z", title: "  ", description: "only a description" }, statistics: { viewCount: "5" } },
        ],
      });
    const fetcher = vi.fn().mockResolvedValueOnce(listing()).mockResolvedValueOnce(details());
    const page = await createBoostedFeedScraper("YOUTUBE", { fetch: fetcher })
      .posts(JSON.stringify({ actor: "UC1", playlist: "UU1" }), null);
    expect(page.posts.map((p) => p.caption)).toEqual(["Lil Tony fans, does this sound like YOU?", "only a description"]);
  });
  it("names the cause of a transient failure without leaking the request", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("quota", { status: 402 }));
    const error = await createBoostedFeedScraper("TIKTOK", { fetch: fetcher }).posts("actor", null).catch((e) => e);
    expect(error).toMatchObject({ kind: "transient", detail: "http-402" });
    expect(error.message).not.toContain("quota");
  });
  it("YouTube: a channel with no uploads is a finished, empty history", async () => {
    const notFound = { error: { code: 404, errors: [{ reason: "playlistNotFound" }] } };
    const fetcher = vi.fn().mockResolvedValueOnce(response(notFound, 404));
    const page = await createBoostedFeedScraper("YOUTUBE", {
      fetch: fetcher,
    }).posts(JSON.stringify({ actor: "UC1", playlist: "UU1" }), null);
    expect(page).toEqual({ posts: [], cursor: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // Any other 404 is still an error, and so is playlistNotFound elsewhere.
    await expect(
      createBoostedFeedScraper("YOUTUBE", {
        fetch: vi.fn().mockResolvedValueOnce(response({ error: { code: 404 } }, 404)),
      }).posts(JSON.stringify({ actor: "UC1", playlist: "UU1" }), null),
    ).rejects.toMatchObject({ kind: "transient" });
    await expect(
      createBoostedFeedScraper("YOUTUBE", {
        fetch: vi.fn().mockResolvedValueOnce(response(notFound, 404)),
      }).resolve("handle"),
    ).rejects.toMatchObject({ kind: "transient" });
  });
  it("rejects YouTube details belonging to another account", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response({ items: [{ contentDetails: { videoId: "v1" } }] }),
      )
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: "v1",
              snippet: {
                channelId: "other",
                publishedAt: "2026-09-07T00:00:00Z",
              },
            },
          ],
        }),
      );
    await expect(
      createBoostedFeedScraper("YOUTUBE", { fetch: fetcher }).posts(
        JSON.stringify({ actor: "UC1", playlist: "UU1" }),
        null,
      ),
    ).rejects.toMatchObject({ kind: "payload" });
  });
});
describe("usage-meter attribution", () => {
  const fetcher = () =>
    vi.fn().mockImplementation(async () => response({ data: { itemList: [], hasMore: false } }));
  it("a tracking-only scraper meters under its own key", async () => {
    await createBoostedFeedScraper("TIKTOK", {
      fetch: fetcher(),
      attributionKey: "system:public-handle-feed",
    }).posts("actor", null);
    expect(mocks.usage).toHaveBeenCalledTimes(1);
    expect(mocks.usage.mock.calls[0][0]).toMatchObject({
      attributionKey: "system:public-handle-feed",
      provider: "rapidapi:tiktok-api23",
    });
  });
  it("the default key stays the boosted feed's", async () => {
    await createBoostedFeedScraper("TIKTOK", { fetch: fetcher() }).posts("actor", null);
    expect(mocks.usage.mock.calls[0][0]).toMatchObject({ attributionKey: "system:boosted-feed" });
  });
});
