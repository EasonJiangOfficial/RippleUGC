/**
 * Tests for the Instagram fallback chain in `refreshPublicCreator`. The
 * chain is:
 *
 *   1) free web API
 *   2) RapidAPI (instagram-scraper-stable-api) via
 *      `fetchInstagramCreatorPostsViaRapidApi`
 *   3) Graph API (business_discovery)
 *
 * These tests verify:
 *   - The RapidAPI step is actually invoked when the web API throws.
 *   - When `RAPIDAPI_KEY` is missing, the chain skips RapidAPI and the
 *     final error message includes the "no RAPIDAPI_KEY configured" hint.
 *   - The chain stops at the web API on the happy path (no fallbacks fire).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      // refreshPublicCreator now reads existing platformVideoIds to power
      // the IG incremental-sync cutoff (skip-and-stop on known + > 30d
      // posts). Default to empty so these chain-tests exercise the
      // legacy "scrape everything" path, then assert the chain still
      // routes correctly across web→RapidAPI→Graph fallbacks.
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
    },
    connectedAccount: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const igWeb = vi.hoisted(() => vi.fn());
const igRapid = vi.hoisted(() => vi.fn());
const igGraph = vi.hoisted(() => vi.fn());
const igCreatorPostsRapid = vi.hoisted(() => vi.fn());
// refresh-public-creator now calls the cutoff-aware variant; tests below
// keep using the legacy mock by adapting it to the `{ videos, cutoffApplied }`
// shape via this default — individual tests can override.
const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: igGraph,
  scrapeInstagramViaRapidApi: igRapid,
  scrapeInstagramViaWebApi: igWeb,
  fetchInstagramCreatorPostsViaRapidApi: igCreatorPostsRapid,
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrape = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokScrape,
}));

import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("refreshPublicCreator — Instagram fallback chain", () => {
  const igCreator = {
    id: "c-ig",
    platform: "INSTAGRAM",
    username: "someone",
    graphApiUnavailable: false,
  };

  it("falls through to RapidAPI (via fetchInstagramCreatorPostsViaRapidApi) when the web API throws", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    findUniqueMock.mockResolvedValueOnce(igCreator);

    igWeb.mockRejectedValueOnce(new Error("rate limited (429)"));
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [
        {
          platformVideoId: "vid1",
          caption: "hello",
          thumbnailUrl: null,
          mediaUrl: null,
          postUrl: "https://www.instagram.com/reel/AAA/",
          viewCount: 0,
          likeCount: 0,
          commentCount: 0,
          postedAt: new Date(),
        },
      ],
      cutoffApplied: false,
    });

    const result = await refreshPublicCreator("c-ig");

    expect(igWeb).toHaveBeenCalledWith("someone");
    // RapidAPI cutoff-aware helper is now called with the incremental-sync
    // options (limit + knownPlatformPostIds set) — assert the username
    // arg and that the third arg carries a Set, without binding to limit.
    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledTimes(1);
    const rapidCall = igCreatorPostsRapidWithCutoff.mock.calls[0];
    expect(rapidCall[0]).toBe("someone");
    expect(rapidCall[2]?.knownPlatformPostIds).toBeInstanceOf(Set);
    expect(igGraph).not.toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(1);
  });

  it("skips the RapidAPI branch with an informative message when RAPIDAPI_KEY is unset", async () => {
    delete process.env.RAPIDAPI_KEY;
    findUniqueMock.mockResolvedValueOnce(igCreator);

    igWeb.mockRejectedValueOnce(new Error("network down"));
    // RapidAPI must never be invoked when the key is missing.

    const result = await refreshPublicCreator("c-ig");

    expect(igCreatorPostsRapid).not.toHaveBeenCalled();
    expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();
    // Final error surfaces the RapidAPI skip reason so operators can spot it.
    expect(result.error).toMatch(/no RAPIDAPI_KEY/i);
  });

  it("does not invoke any fallback when the web API resolves successfully", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    findUniqueMock.mockResolvedValueOnce(igCreator);

    igWeb.mockResolvedValueOnce([
      {
        platformVideoId: "vid1",
        caption: null,
        thumbnailUrl: null,
        mediaUrl: null,
        postUrl: "https://www.instagram.com/reel/BBB/",
        viewCount: 1,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    await refreshPublicCreator("c-ig");

    // Sanity: web API hit, no fallback needed.
    expect(igWeb).toHaveBeenCalled();
    expect(igCreatorPostsRapid).not.toHaveBeenCalled();
    expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();
    expect(igGraph).not.toHaveBeenCalled();
  });

  it("falls through to RapidAPI when the web API returns an empty array", async () => {
    // Regression for the `if (!scrapedVideos)` bug: `[]` is truthy, so the
    // previous implementation short-circuited the chain whenever IG's web
    // endpoint replied with an empty array (rate-limited / banned / 0 posts).
    process.env.RAPIDAPI_KEY = "test-key";
    findUniqueMock.mockResolvedValueOnce(igCreator);

    igWeb.mockResolvedValueOnce([]); // empty, not error
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [
        {
          platformVideoId: "vidR1",
          caption: "from rapid",
          thumbnailUrl: null,
          mediaUrl: null,
          postUrl: "https://www.instagram.com/reel/RRR/",
          viewCount: 0,
          likeCount: 0,
          commentCount: 0,
          postedAt: new Date(),
        },
      ],
      cutoffApplied: false,
    });

    const result = await refreshPublicCreator("c-ig");

    expect(igWeb).toHaveBeenCalledWith("someone");
    // Critical: the empty array MUST NOT short-circuit the chain. Helper
    // now receives the incremental-sync options as a 3rd arg — just
    // assert the call happened with the username.
    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledTimes(1);
    expect(igCreatorPostsRapidWithCutoff.mock.calls[0][0]).toBe("someone");
    expect(igGraph).not.toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(1);
  });

  it("falls through to Graph API when BOTH web API and RapidAPI return empty arrays", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    findUniqueMock.mockResolvedValueOnce(igCreator);

    igWeb.mockResolvedValueOnce([]);
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [],
      cutoffApplied: false,
    });
    igGraph.mockResolvedValueOnce([
      {
        platformVideoId: "vidG1",
        caption: "from graph",
        thumbnailUrl: null,
        mediaUrl: null,
        postUrl: "https://www.instagram.com/reel/GGG/",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    // Provide a usable IG auth so the Graph branch can run.
    const result = await refreshPublicCreator("c-ig", {
      accessToken: "tok",
      platformUserId: "pu",
    });

    expect(igWeb).toHaveBeenCalled();
    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalled();
    expect(igGraph).toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(1);
  });

  it("reports an error (instead of silently succeeding) when every fallback returns 0 videos", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    findUniqueMock.mockResolvedValueOnce(igCreator);

    igWeb.mockResolvedValueOnce([]);
    igCreatorPostsRapidWithCutoff.mockResolvedValueOnce({
      videos: [],
      cutoffApplied: false,
    });
    igGraph.mockResolvedValueOnce([]);

    const result = await refreshPublicCreator("c-ig", {
      accessToken: "tok",
      platformUserId: "pu",
    });

    // Previously: lastScrapedAt was bumped + scrapeError cleared (lie).
    // Now: the chain throws with all three "returned 0 videos" notes.
    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/All methods failed/);
    expect(result.error).toMatch(/Web API: returned 0 videos/);
    expect(result.error).toMatch(/RapidAPI: returned 0 videos/);
    expect(result.error).toMatch(/Graph API: returned 0 videos/);
    expect(result.videosFound).toBe(0);
  });

  it("logs a distinctive WARN tag when RAPIDAPI_KEY is missing (operator-action signal)", async () => {
    delete process.env.RAPIDAPI_KEY;
    findUniqueMock.mockResolvedValueOnce(igCreator);

    // Force fallthrough into the RapidAPI branch by emptying the web API.
    igWeb.mockResolvedValueOnce([]);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await refreshPublicCreator("c-ig");
    const loggedCalls = warnSpy.mock.calls.slice();
    warnSpy.mockRestore();

    // The exact tag operators grep in Railway logs.
    const matched = loggedCalls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("bail=no-rapidapi-key") &&
          a.includes("RAPIDAPI_KEY not set"),
      ),
    );
    expect(matched).toBe(true);
    // RapidAPI helper must never be invoked when the key is missing.
    expect(igCreatorPostsRapid).not.toHaveBeenCalled();
    expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();
    // The function still surfaces the no-key reason in the final error.
    expect(result.error).toMatch(/no RAPIDAPI_KEY/i);
  });
});
