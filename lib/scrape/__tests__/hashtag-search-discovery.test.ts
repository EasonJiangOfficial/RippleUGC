/**
 * The RESTORED TikTok niche-discovery path — tiktok-api23 `/api/search/video`.
 *
 * Background: `discoverTikTokByHashtag`'s only strategy used to be the
 * `/api/challenge/info` → `/api/challenge/posts` pair, and BOTH of those
 * endpoints return an empty HTTP 204 for every input (live-probed 2026-07-26,
 * including `/api/challenge/posts` with a known-good challenge id). Niche
 * ingestion was therefore producing zero rows. `/api/search/video` on the same
 * already-paid-for RapidAPI host was live-probed healthy the same day and is
 * now the primary strategy.
 *
 * These tests pin the behaviour that makes ingestion actually ingest:
 *   - the search endpoint is the one that gets called, and the dead challenge
 *     endpoints are NOT touched when it returns videos;
 *   - the search item → DiscoveredVideo mapping (handle, stats, postUrl, and
 *     the mediaUrl-must-stay-null rule);
 *   - cursor paging, including the provider's lying `has_more: 0`;
 *   - spend bounds: page cap, per-page budget gate, partial results kept;
 *   - the recency preference applied to an over-delivering page.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { redisMock, sendDigestMock } = vi.hoisted(() => ({
  redisMock: { get: vi.fn(), set: vi.fn(), incrby: vi.fn(), expire: vi.fn() },
  sendDigestMock: vi.fn(),
}));

const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: (...args: unknown[]) => mockAxiosGet(...args) },
    isAxiosError: actual.isAxiosError,
  };
});
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendHealthAlertDigest: sendDigestMock,
  sendCriticalAlert: vi.fn(),
}));

import {
  discoverTikTokByHashtag,
  preferRecent,
  DEFAULT_TREND_MAX_AGE_DAYS,
} from "@/lib/scrape/hashtag-discovery";

const DAY_MS = 24 * 60 * 60 * 1000;

/** URL string of the Nth axios.get call. */
function calledUrl(n: number): string {
  return String(mockAxiosGet.mock.calls[n]?.[0] ?? "");
}
/** Params object of the Nth axios.get call. */
function calledParams(n: number): Record<string, unknown> {
  return (mockAxiosGet.mock.calls[n]?.[1] as { params?: Record<string, unknown> })
    ?.params ?? {};
}
function urlsCalled(): string[] {
  return mockAxiosGet.mock.calls.map((c) => String(c[0]));
}

/** One `/api/search/video` item, shaped exactly like the live payload. */
function searchItem(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    desc: `caption ${id}`,
    createTime: Math.floor((Date.now() - 5 * DAY_MS) / 1000),
    author: { uniqueId: `creator_${id}`, nickname: "Creator" },
    video: { cover: `https://cdn.example/${id}.jpg` },
    stats: { playCount: 1000, diggCount: 100, commentCount: 10 },
    challenges: [{ title: "fitness" }],
    ...overrides,
  };
}

/** A `/api/search/video` HTTP 200 response envelope. */
function searchPage(
  items: Array<Record<string, unknown>>,
  cursor: number,
  hasMore = 0,
) {
  return {
    status: 200,
    data: { item_list: items, cursor, has_more: hasMore, status_code: 0 },
    headers: {},
  };
}

/** Make today's metered tiktok-api23 spend read back as `n` for every check. */
function setSpend(n: number) {
  redisMock.get.mockResolvedValue(String(n));
}

beforeEach(() => {
  // Default for any call a test did not explicitly queue: an empty page with a
  // non-advancing cursor, i.e. "nothing more to fetch". Without this an
  // unqueued paging call would resolve to `undefined` and blow up inside the
  // fetcher, masking the behaviour under test. `mockResolvedValueOnce` queues
  // still take precedence over it.
  mockAxiosGet.mockReset().mockResolvedValue(searchPage([], 0));
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  sendDigestMock.mockReset().mockResolvedValue([]);
  process.env.RAPIDAPI_KEY = "test-key";
  process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000"; // daily 6000, bulk 4800
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
  delete process.env.TREND_DISCOVERY_MAX_AGE_DAYS;
});

describe("discoverTikTokByHashtag — /api/search/video is the live strategy", () => {
  it("returns videos from /api/search/video and never touches the dead challenge endpoints", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      searchPage([searchItem("a1"), searchItem("a2")], 12),
    );

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result.map((v) => v.platformVideoId)).toEqual(["a1", "a2"]);
    expect(calledUrl(0)).toContain("/api/search/video");
    expect(urlsCalled().some((u) => u.includes("/api/challenge/"))).toBe(false);
  });

  it("sends the exact params the live probe verified (keyword, cursor, search_id)", async () => {
    mockAxiosGet.mockResolvedValueOnce(searchPage([searchItem("b1")], 12));

    await discoverTikTokByHashtag("#fitness", 20);

    // The leading '#' is stripped before it reaches the provider.
    expect(calledParams(0)).toEqual({
      keyword: "fitness",
      cursor: "0",
      search_id: "0",
    });
  });

  it("maps handle, caption, thumbnail, stats and postedAt off the search item", async () => {
    const createdAt = Math.floor(Date.parse("2026-07-01T00:00:00Z") / 1000);
    mockAxiosGet.mockResolvedValueOnce(
      searchPage(
        [
          searchItem("c1", {
            createTime: createdAt,
            author: { uniqueId: "gymrat" },
            video: { cover: "https://cdn.example/c1.jpg" },
            stats: { playCount: 4242, diggCount: 77, commentCount: 8 },
          }),
        ],
        12,
      ),
    );

    const [video] = await discoverTikTokByHashtag("fitness", 20);

    expect(video).toMatchObject({
      platformVideoId: "c1",
      creatorHandle: "gymrat",
      caption: "caption c1",
      thumbnailUrl: "https://cdn.example/c1.jpg",
      postUrl: "https://www.tiktok.com/@gymrat/video/c1",
      viewCount: 4242,
      likeCount: 77,
      commentCount: 8,
    });
    expect(video.postedAt.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("never persists a playAddr as mediaUrl (the Akamai-blocked host trap)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      searchPage(
        [
          searchItem("d1", {
            video: {
              cover: "https://cdn.example/d1.jpg",
              playAddr: "https://v16-webapp-prime.tiktok.com/blocked.mp4",
              downloadAddr: "https://v16-webapp-prime.tiktok.com/blocked-wm.mp4",
            },
          }),
        ],
        12,
      ),
    );

    const [video] = await discoverTikTokByHashtag("fitness", 20);

    expect(video.mediaUrl).toBeNull();
  });

  it("falls back to an 'unknown' handle rather than dropping a video with no author", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      searchPage(
        [searchItem("e1", { author: {} }), searchItem("e2", { author: { uniqueId: "  " } })],
        12,
      ),
    );

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result.map((v) => v.creatorHandle)).toEqual(["unknown", "unknown"]);
    expect(result.map((v) => v.postUrl)).toEqual([
      "https://www.tiktok.com/@unknown/video/e1",
      "https://www.tiktok.com/@unknown/video/e2",
    ]);
  });

  it("drops items with no usable id (they would collide on the unique DB key)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      searchPage(
        [
          searchItem("f1"),
          { ...searchItem("x"), id: "" },
          // Non-object junk the provider could theoretically emit — must be
          // skipped, not crash the whole page.
          null as unknown as Record<string, unknown>,
          "junk" as unknown as Record<string, unknown>,
          searchItem("f2"),
        ],
        12,
      ),
    );

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result.map((v) => v.platformVideoId)).toEqual(["f1", "f2"]);
  });

  it("returns [] without any HTTP call for a blank hashtag", async () => {
    expect(await discoverTikTokByHashtag("   ", 20)).toEqual([]);
    expect(await discoverTikTokByHashtag("#", 20)).toEqual([]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("returns [] without any HTTP call when RAPIDAPI_KEY is unset", async () => {
    delete process.env.RAPIDAPI_KEY;

    expect(await discoverTikTokByHashtag("fitness", 20)).toEqual([]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

describe("discoverTikTokByHashtag — cursor paging", () => {
  it("pages with the returned cursor until `limit` is satisfied", async () => {
    const page1 = Array.from({ length: 10 }, (_, i) => searchItem(`p1-${i}`));
    const page2 = Array.from({ length: 10 }, (_, i) => searchItem(`p2-${i}`));
    mockAxiosGet
      .mockResolvedValueOnce(searchPage(page1, 12))
      .mockResolvedValueOnce(searchPage(page2, 24));

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result).toHaveLength(20);
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    expect(calledParams(0).cursor).toBe("0");
    expect(calledParams(1).cursor).toBe("12");
  });

  it("keeps paging despite has_more=0 — the provider lies about it", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(searchPage([searchItem("g1")], 12, 0))
      .mockResolvedValueOnce(searchPage([searchItem("g2")], 24, 0))
      .mockResolvedValueOnce(searchPage([searchItem("g3")], 36, 0))
      .mockResolvedValueOnce(searchPage([searchItem("g4")], 48, 0));

    const result = await discoverTikTokByHashtag("fitness", 20);

    // has_more was 0 on every page, yet all four pages were fetched.
    expect(result.map((v) => v.platformVideoId)).toEqual(["g1", "g2", "g3", "g4"]);
  });

  it("caps at 4 pages even when `limit` is far larger than the yield", async () => {
    for (let i = 0; i < 8; i++) {
      mockAxiosGet.mockResolvedValueOnce(
        searchPage([searchItem(`h${i}`)], (i + 1) * 12),
      );
    }

    const result = await discoverTikTokByHashtag("fitness", 500);

    expect(mockAxiosGet).toHaveBeenCalledTimes(4);
    expect(result).toHaveLength(4);
  });

  it("stops paging when the cursor does not advance", async () => {
    mockAxiosGet.mockResolvedValue(searchPage([searchItem("i1")], 0));

    const result = await discoverTikTokByHashtag("fitness", 100);

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(result.map((v) => v.platformVideoId)).toEqual(["i1"]);
  });

  it("stops paging when the cursor is missing entirely", async () => {
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: { item_list: [searchItem("j1")] },
      headers: {},
    });

    const result = await discoverTikTokByHashtag("fitness", 100);

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(result.map((v) => v.platformVideoId)).toEqual(["j1"]);
  });

  it("dedupes ids repeated across pages", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(searchPage([searchItem("k1"), searchItem("k2")], 12))
      .mockResolvedValueOnce(searchPage([searchItem("k2"), searchItem("k3")], 24))
      .mockResolvedValueOnce(searchPage([], 36));

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result.map((v) => v.platformVideoId)).toEqual(["k1", "k2", "k3"]);
  });

  it("stops on an empty page instead of burning the remaining page budget", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(searchPage([searchItem("l1")], 12))
      .mockResolvedValueOnce(searchPage([], 24));

    const result = await discoverTikTokByHashtag("fitness", 100);

    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    expect(result.map((v) => v.platformVideoId)).toEqual(["l1"]);
  });

  it("tolerates a `data.item_list` wrapper shape as well as the flat one", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { data: { item_list: [searchItem("m1")] }, cursor: 12 },
      headers: {},
    });
    mockAxiosGet.mockResolvedValueOnce(searchPage([], 24));

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result.map((v) => v.platformVideoId)).toEqual(["m1"]);
  });

  it("returns [] (never throws) when the search endpoint yields a non-array item_list", async () => {
    mockAxiosGet
      .mockResolvedValueOnce({
        status: 200,
        data: { item_list: { nope: true }, cursor: 12 },
        headers: {},
      })
      // fallback leg: challenge/info 204
      .mockResolvedValueOnce({ status: 204, data: "", headers: {} });

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result).toEqual([]);
  });
});

describe("discoverTikTokByHashtag — spend guardrails", () => {
  it("is blocked before the first HTTP call when the bulk budget is spent", async () => {
    setSpend(4800); // bulk ceiling = 4800/6000

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result).toEqual([]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("keeps the pages already paid for when the budget runs out mid-paging", async () => {
    // Page 1's gate sees 0 spend; the page-2 gate sees the ceiling.
    redisMock.get
      .mockResolvedValueOnce("0")
      .mockResolvedValue("4800");
    mockAxiosGet
      .mockResolvedValueOnce(searchPage([searchItem("n1"), searchItem("n2")], 12))
      .mockResolvedValueOnce(searchPage([searchItem("n3")], 24));

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(result.map((v) => v.platformVideoId)).toEqual(["n1", "n2"]);
  });

  it("meters every search page it fetches", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(searchPage([searchItem("o1")], 12))
      .mockResolvedValueOnce(searchPage([], 24));

    await discoverTikTokByHashtag("fitness", 20);

    expect(redisMock.incrby).toHaveBeenCalled();
  });

  it("fails OPEN on a Redis read error — search still runs", async () => {
    redisMock.get.mockRejectedValue(new Error("redis down"));
    mockAxiosGet.mockResolvedValueOnce(searchPage([searchItem("q1")], 12));

    const result = await discoverTikTokByHashtag("fitness", 20);

    expect(result.map((v) => v.platformVideoId)).toEqual(["q1"]);
  });
});

describe("preferRecent", () => {
  const now = Date.parse("2026-07-26T00:00:00Z");
  const at = (daysAgo: number) => ({ postedAt: new Date(now - daysAgo * DAY_MS) });

  it("moves in-window items ahead of stale ones without reordering within a group", () => {
    const fresh1 = at(1);
    const stale1 = at(900);
    const fresh2 = at(10);
    const stale2 = at(500);

    expect(preferRecent([stale1, fresh1, stale2, fresh2], 4, now)).toEqual([
      fresh1,
      fresh2,
      stale1,
      stale2,
    ]);
  });

  it("is a partition, not a filter — stale items still fill the slice", () => {
    const stale = [at(400), at(500), at(600)];

    expect(preferRecent(stale, 3, now)).toHaveLength(3);
  });

  it("keeps yield identical to the raw order when nothing is stale", () => {
    const items = [at(1), at(2), at(3)];

    expect(preferRecent(items, 2, now)).toEqual([items[0], items[1]]);
  });

  it("treats an item exactly on the window boundary as fresh", () => {
    const boundary = at(DEFAULT_TREND_MAX_AGE_DAYS);
    const stale = at(DEFAULT_TREND_MAX_AGE_DAYS + 1);

    expect(preferRecent([stale, boundary], 2, now)).toEqual([boundary, stale]);
  });

  it("treats an invalid postedAt as stale rather than dropping the video", () => {
    const broken = { postedAt: new Date("nonsense") };
    const fresh = at(1);

    expect(preferRecent([broken, fresh], 2, now)).toEqual([fresh, broken]);
  });

  it("returns [] for a non-positive limit", () => {
    expect(preferRecent([at(1)], 0, now)).toEqual([]);
    expect(preferRecent([at(1)], -5, now)).toEqual([]);
  });

  it("returns [] for an empty input", () => {
    expect(preferRecent([], 10, now)).toEqual([]);
  });

  it("honours TREND_DISCOVERY_MAX_AGE_DAYS", () => {
    process.env.TREND_DISCOVERY_MAX_AGE_DAYS = "7";
    const day3 = at(3);
    const day30 = at(30);

    expect(preferRecent([day30, day3], 2, now)).toEqual([day3, day30]);
  });

  it("ignores a junk TREND_DISCOVERY_MAX_AGE_DAYS and uses the default window", () => {
    process.env.TREND_DISCOVERY_MAX_AGE_DAYS = "not-a-number";
    const inDefaultWindow = at(200);
    const outside = at(2000);

    expect(preferRecent([outside, inDefaultWindow], 2, now)).toEqual([
      inDefaultWindow,
      outside,
    ]);
  });

  it("is applied to discovery results — an over-delivering page drops the stalest items", async () => {
    const fresh = (id: string) =>
      searchItem(id, { createTime: Math.floor((Date.now() - 2 * DAY_MS) / 1000) });
    const ancient = (id: string) =>
      searchItem(id, { createTime: Math.floor((Date.now() - 2000 * DAY_MS) / 1000) });

    // One page of 4, but the caller only wants 2 — relevance order puts the
    // ancient ones first, so without preferRecent those would be what ships.
    mockAxiosGet.mockResolvedValueOnce(
      searchPage([ancient("old1"), ancient("old2"), fresh("new1"), fresh("new2")], 12),
    );

    const result = await discoverTikTokByHashtag("fitness", 2);

    expect(result.map((v) => v.platformVideoId)).toEqual(["new1", "new2"]);
  });
});
