/**
 * Tests for the incremental-sync cutoff applied inside the IG RapidAPI
 * scraper (`scrapeInstagramViaRapidApi` / `fetchInstagramCreatorPostsViaRapidApi`).
 *
 * Rule under test (see lib/scrape/incremental-sync.ts):
 *   SKIP (filter out) a post when it is BOTH > 30d old AND already in our DB.
 *
 * Important: this is FILTER-ONLY semantics (no early loop break). The IG
 * RapidAPI endpoint doesn't promise newest-first order, so an in-between
 * known-old item must not silently truncate the rest of the response.
 * See codex round-2 P1 for the regression history.
 *
 * Migration note (May 2026)
 * ─────────────────────────
 * The wire-shape now matches looter2's `GET /user-feeds?id=<userId>` —
 * items live under `body.items` with a `next_max_id` cursor. The cutoff
 * rule is unchanged but the helper now calls /id once (then caches),
 * then pages /user-feeds.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Typed mocks — see instagram-creator-posts-rapidapi.test.ts for why.
const mockAxiosGet = vi.fn<(...args: unknown[]) => unknown>();
const mockFindUnique = vi.fn<(arg?: unknown) => unknown>();
const mockUpdateMany = vi.fn<(arg?: unknown) => unknown>(async () => ({ count: 1 }));

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

// Per-arg wrappers to avoid TS2556 from `(...args: unknown[]) =>
// mock(...args)` widening Prisma's method types — see the longer
// note in instagram-creator-posts-rapidapi.test.ts.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (arg: unknown) => mockFindUnique(arg),
      updateMany: (arg: unknown) => mockUpdateMany(arg),
    },
  },
}));

// The looter2 daily-budget gate (lib/scrape/looter2-budget.ts) reads today's
// spend from Redis before every request. Pin Redis to "no spend recorded" so
// these tests stay deterministic regardless of any local Redis state.
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

beforeEach(() => {
  mockAxiosGet.mockReset();
  mockFindUnique.mockReset();
  mockUpdateMany.mockReset();
  mockUpdateMany.mockResolvedValue({ count: 1 });
  process.env.RAPIDAPI_KEY = "test-key";
  // Warm cache: every test in this file uses cached igUserId so the
  // mocks only need to enqueue /user-feeds responses.
  mockFindUnique.mockResolvedValue({ id: "cached-row", igUserId: "1234" });
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  vi.useRealTimers();
});

const DAY_S = 24 * 60 * 60;
const NOW_S = Math.floor(new Date("2026-05-23T12:00:00.000Z").getTime() / 1000);

async function importHelper() {
  vi.resetModules();
  return import("@/lib/scrape/instagram-inspiration");
}

/** Build a minimal looter2 /user-feeds item (video / reel, V1 shape). */
function videoPost(id: string, takenAtSeconds: number) {
  return {
    pk: id,
    code: `code-${id}`,
    media_type: 2,
    caption: { text: `post-${id}` },
    play_count: 100,
    like_count: 10,
    comment_count: 1,
    taken_at: takenAtSeconds,
    image_versions2: { candidates: [{ url: `https://cdn/${id}.jpg` }] },
    video_versions: [{ url: `https://cdn/${id}.mp4` }],
  };
}

/**
 * Build a video item with NO usable timestamp (taken_at absent / 0). The
 * mapper must default postedAt to a clearly-OLD sentinel (epoch), never a
 * synthetic `new Date()` (now) — otherwise a known-old post with a missing
 * taken_at would look fresh and defeat the incremental cutoff for that post.
 */
function videoPostNoTimestamp(id: string) {
  return {
    pk: id,
    code: `code-${id}`,
    media_type: 2,
    caption: { text: `post-${id}` },
    play_count: 100,
    like_count: 10,
    comment_count: 1,
    // taken_at + taken_at_timestamp intentionally omitted.
    image_versions2: { candidates: [{ url: `https://cdn/${id}.jpg` }] },
    video_versions: [{ url: `https://cdn/${id}.mp4` }],
  };
}

/** Build a looter2 /user-feeds response envelope. */
function feedResponse(items: Array<Record<string, unknown>>) {
  return {
    data: {
      status: true,
      body: { items, next_max_id: null, more_available: false },
    },
  };
}

/**
 * Build a looter2 /reels response envelope (items wrapped in `media`).
 * Used by the merged-fetch tests below; in the cutoff tests we route
 * /reels to empty so the cutoff logic is exercised on /user-feeds.
 */
function reelsResponse(items: Array<Record<string, unknown>>) {
  return {
    data: {
      status: "ok",
      body: {
        items: items.map((media) => ({ media })),
        paging_info: { max_id: null, more_available: false },
      },
    },
  };
}

/**
 * URL-routing dispatcher that lets the cutoff tests stay focused on
 * /user-feeds. /reels is returned empty by default since the merged-
 * fetch path calls both endpoints.
 */
function routeForCutoff(feedItems: Array<Record<string, unknown>>) {
  return (url: unknown) => {
    const u = String(url ?? "");
    if (u.endsWith("/reels")) return Promise.resolve(reelsResponse([]));
    if (u.endsWith("/user-feeds")) return Promise.resolve(feedResponse(feedItems));
    return Promise.reject(new Error(`no mock for ${u}`));
  };
}

describe("scrapeInstagramViaRapidApi — incremental cutoff (looter2)", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date(NOW_S * 1000));
  });

  it("filters out every known + > 30d-old post in the response", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("n1", NOW_S - 1 * DAY_S),
        videoPost("n2", NOW_S - 5 * DAY_S),
        videoPost("n3", NOW_S - 20 * DAY_S),
        videoPost("known-old", NOW_S - 60 * DAY_S),
        videoPost("older1", NOW_S - 90 * DAY_S),
        videoPost("older2", NOW_S - 120 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old", "older1", "older2"]),
    });

    expect(videos.map((v) => v.platformVideoId)).toEqual(["n1", "n2", "n3"]);
  });

  it("does NOT filter old UNKNOWN posts — they're backfill gaps, scrape them", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("n1", NOW_S - 5 * DAY_S),
        videoPost("gap-old", NOW_S - 60 * DAY_S),
        videoPost("n3", NOW_S - 90 * DAY_S),
        videoPost("known-old", NOW_S - 100 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old"]),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "n1",
      "gap-old",
      "n3",
    ]);
  });

  it("continues past a known + old item to a LATER recent unknown post (codex round-2 P1 regression)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("recent1", NOW_S - 1 * DAY_S),
        videoPost("known-old", NOW_S - 60 * DAY_S), // filtered, NOT a stop
        videoPost("recent-late", NOW_S - 3 * DAY_S), // must survive
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old"]),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "recent1",
      "recent-late",
    ]);
  });

  it("does NOT stop on a recent KNOWN post — recent posts always re-scraped for fresh metrics", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("n1", NOW_S - 1 * DAY_S),
        videoPost("known-recent", NOW_S - 10 * DAY_S),
        videoPost("n3", NOW_S - 20 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-recent"]),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "n1",
      "known-recent",
      "n3",
    ]);
  });

  it("returns [] when every old post in the response is known (incremental no-op refresh)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("known-old-1", NOW_S - 60 * DAY_S),
        videoPost("known-old-2", NOW_S - 90 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old-1", "known-old-2"]),
    });
    expect(videos).toEqual([]);
  });

  it("first-ever sync (empty knownIds) → returns ALL posts (no cutoff fires)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("a", NOW_S - 1 * DAY_S),
        videoPost("b", NOW_S - 50 * DAY_S),
        videoPost("c", NOW_S - 200 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set<string>(),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual(["a", "b", "c"]);
  });

  it("no incremental options → existing behavior (returns all posts)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("a", NOW_S - 60 * DAY_S),
        videoPost("b", NOW_S - 90 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u");
    expect(videos.map((v) => v.platformVideoId)).toEqual(["a", "b"]);
  });

  it("exactly 30d-old + known post is NOT treated as stop signal (boundary)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("n1", NOW_S - 1 * DAY_S),
        videoPost("known-boundary", NOW_S - 30 * DAY_S),
        videoPost("older", NOW_S - 100 * DAY_S),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-boundary"]),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "n1",
      "known-boundary",
      "older",
    ]);
  });

  it("fetchInstagramCreatorPostsViaRapidApi forwards incremental options + applies filter", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("recent", NOW_S - 1 * DAY_S),
        videoPost("known-old", NOW_S - 60 * DAY_S),
        videoPost("kept-unknown", NOW_S - 80 * DAY_S),
      ]),
    );
    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();

    const videos = await fetchInstagramCreatorPostsViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old"]),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "recent",
      "kept-unknown",
    ]);
  });

  it("WithCutoff variant exposes cutoffApplied=true when at least one known + old item is filtered (codex P1-2 distinction)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("known-old-a", NOW_S - 60 * DAY_S),
        videoPost("known-old-b", NOW_S - 80 * DAY_S),
      ]),
    );
    const { fetchInstagramCreatorPostsViaRapidApiWithCutoff } =
      await importHelper();

    const result = await fetchInstagramCreatorPostsViaRapidApiWithCutoff(
      "u",
      50,
      { knownPlatformPostIds: new Set(["known-old-a", "known-old-b"]) },
    );
    expect(result.cutoffApplied).toBe(true);
    expect(result.videos).toEqual([]);
  });

  it("WithCutoff variant exposes cutoffApplied=false when no cutoff fires (drained whole feed)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("a", NOW_S - 1 * DAY_S),
        videoPost("b", NOW_S - 5 * DAY_S),
      ]),
    );
    const { fetchInstagramCreatorPostsViaRapidApiWithCutoff } =
      await importHelper();

    const result = await fetchInstagramCreatorPostsViaRapidApiWithCutoff(
      "u",
      50,
      { knownPlatformPostIds: new Set(["unrelated"]) },
    );
    expect(result.cutoffApplied).toBe(false);
    expect(result.videos.map((v) => v.platformVideoId)).toEqual(["a", "b"]);
  });

  it("a missing taken_at defaults postedAt to the epoch sentinel, not now (cutoff still fires for a known item)", async () => {
    // A KNOWN post with no taken_at must be treated as clearly-old so the
    // incremental cutoff filters it. The previous behaviour defaulted to
    // `new Date()` (now), which made `now < cutoff = false` and re-upserted
    // the post forever. With the epoch-sentinel default the cutoff fires.
    mockAxiosGet.mockImplementation(
      routeForCutoff([
        videoPost("recent", NOW_S - 1 * DAY_S),
        videoPostNoTimestamp("known-no-ts"),
      ]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-no-ts"]),
    });

    // known-no-ts is filtered (known + sentinel-old); recent survives.
    expect(videos.map((v) => v.platformVideoId)).toEqual(["recent"]);
  });

  it("a missing taken_at on an UNKNOWN post stamps an epoch postedAt (never a synthetic now)", async () => {
    mockAxiosGet.mockImplementation(
      routeForCutoff([videoPostNoTimestamp("unknown-no-ts")]),
    );
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set<string>(),
    });

    // Unknown → still scraped (backfill gap), but with a clearly-old
    // postedAt, NOT now — so it doesn't poison recency/trending ranking.
    expect(videos).toHaveLength(1);
    expect(videos[0].platformVideoId).toBe("unknown-no-ts");
    expect(videos[0].postedAt.getTime()).toBe(0);
  });

  it("WithCutoff variant exposes cutoffApplied=false on truly-empty looter2 response (failure case)", async () => {
    mockAxiosGet.mockImplementation(routeForCutoff([]));
    const { fetchInstagramCreatorPostsViaRapidApiWithCutoff } =
      await importHelper();

    const result = await fetchInstagramCreatorPostsViaRapidApiWithCutoff(
      "u",
      50,
      { knownPlatformPostIds: new Set(["known-old"]) },
    );
    expect(result.cutoffApplied).toBe(false);
    expect(result.videos).toEqual([]);
  });
});
