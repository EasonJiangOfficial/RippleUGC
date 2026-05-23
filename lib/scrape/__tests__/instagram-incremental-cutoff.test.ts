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
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosPost = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

beforeEach(() => {
  mockAxiosPost.mockReset();
  process.env.RAPIDAPI_KEY = "test-key";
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

/** Build a minimal RapidAPI post payload (video / reel). */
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

describe("scrapeInstagramViaRapidApi — incremental cutoff", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date(NOW_S * 1000));
  });

  it("filters out every known + > 30d-old post in the response", async () => {
    // All three old posts ("known-old", "older1", "older2") are stored
    // → all three are filtered. Recent posts (< 30d) pass through.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("n1", NOW_S - 1 * DAY_S),
          videoPost("n2", NOW_S - 5 * DAY_S),
          videoPost("n3", NOW_S - 20 * DAY_S),
          videoPost("known-old", NOW_S - 60 * DAY_S),
          videoPost("older1", NOW_S - 90 * DAY_S),
          videoPost("older2", NOW_S - 120 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old", "older1", "older2"]),
    });

    expect(videos.map((v) => v.platformVideoId)).toEqual(["n1", "n2", "n3"]);
  });

  it("does NOT filter old UNKNOWN posts — they're backfill gaps, scrape them", async () => {
    // Only "known-old" is in the DB. The other two old posts are gaps and
    // must be kept in the result so we can close the gap on this pass.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("n1", NOW_S - 5 * DAY_S),
          videoPost("gap-old", NOW_S - 60 * DAY_S),
          videoPost("n3", NOW_S - 90 * DAY_S),
          videoPost("known-old", NOW_S - 100 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old"]),
    });
    // gap-old + n3 (both old but unknown) survive; known-old is filtered.
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "n1",
      "gap-old",
      "n3",
    ]);
  });

  it("continues past a known + old item to a LATER recent unknown post (codex round-2 P1 regression)", async () => {
    // Provider doesn't guarantee newest-first order. If a recent upload
    // comes AFTER a known-old item in the response, the filter-only
    // semantics must keep it — early-break logic would silently lose it.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("recent1", NOW_S - 1 * DAY_S),
          videoPost("known-old", NOW_S - 60 * DAY_S), // filtered, NOT a stop
          videoPost("recent-late", NOW_S - 3 * DAY_S), // must survive
        ],
      },
    });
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
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("n1", NOW_S - 1 * DAY_S),
          videoPost("known-recent", NOW_S - 10 * DAY_S),
          videoPost("n3", NOW_S - 20 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-recent"]),
    });
    // Walker visits all three because the known one is < 30d old.
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "n1",
      "known-recent",
      "n3",
    ]);
  });

  it("returns [] when every old post in the response is known (incremental no-op refresh)", async () => {
    // Both posts old + known → both filtered → empty result. Cutoff
    // applied; callers use the WithCutoff variant to distinguish from
    // a true "scrape failed / no posts" empty.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("known-old-1", NOW_S - 60 * DAY_S),
          videoPost("known-old-2", NOW_S - 90 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-old-1", "known-old-2"]),
    });
    expect(videos).toEqual([]);
  });

  it("first-ever sync (empty knownIds) → returns ALL posts (no cutoff fires)", async () => {
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("a", NOW_S - 1 * DAY_S),
          videoPost("b", NOW_S - 50 * DAY_S),
          videoPost("c", NOW_S - 200 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set<string>(),
    });
    expect(videos.map((v) => v.platformVideoId)).toEqual(["a", "b", "c"]);
  });

  it("no incremental options → existing behavior (returns all posts)", async () => {
    // Backwards-compat: omitting the options arg keeps the legacy flow.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("a", NOW_S - 60 * DAY_S),
          videoPost("b", NOW_S - 90 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u");
    expect(videos.map((v) => v.platformVideoId)).toEqual(["a", "b"]);
  });

  it("exactly 30d-old + known post is NOT treated as stop signal (boundary)", async () => {
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("n1", NOW_S - 1 * DAY_S),
          videoPost("known-boundary", NOW_S - 30 * DAY_S), // exactly 30d
          videoPost("older", NOW_S - 100 * DAY_S),
        ],
      },
    });
    const { scrapeInstagramViaRapidApi } = await importHelper();

    const videos = await scrapeInstagramViaRapidApi("u", 50, {
      knownPlatformPostIds: new Set(["known-boundary"]),
    });
    // Boundary post is rescraped; walker continues to "older".
    expect(videos.map((v) => v.platformVideoId)).toEqual([
      "n1",
      "known-boundary",
      "older",
    ]);
  });

  it("fetchInstagramCreatorPostsViaRapidApi forwards incremental options + applies filter", async () => {
    // "known-old" is the only post in our DB → only it is filtered.
    // The 80d-old "kept-unknown" is a backfill gap and stays in the result.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("recent", NOW_S - 1 * DAY_S),
          videoPost("known-old", NOW_S - 60 * DAY_S),
          videoPost("kept-unknown", NOW_S - 80 * DAY_S),
        ],
      },
    });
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
    // Both posts are known + old → both filtered → empty videos, cutoff
    // applied. The chain uses `cutoffApplied=true` to treat this as a
    // successful zero-upsert incremental refresh, not a scrape failure.
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("known-old-a", NOW_S - 60 * DAY_S),
          videoPost("known-old-b", NOW_S - 80 * DAY_S),
        ],
      },
    });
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
    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          videoPost("a", NOW_S - 1 * DAY_S),
          videoPost("b", NOW_S - 5 * DAY_S),
        ],
      },
    });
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

  it("WithCutoff variant exposes cutoffApplied=false on truly-empty RapidAPI response (failure case)", async () => {
    // RapidAPI returned 0 posts → not a cutoff, just a bad/empty response.
    // The chain in refresh-public-creator uses this flag to decide whether
    // to fall through to Graph API.
    mockAxiosPost.mockResolvedValueOnce({ data: { posts: [] } });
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
