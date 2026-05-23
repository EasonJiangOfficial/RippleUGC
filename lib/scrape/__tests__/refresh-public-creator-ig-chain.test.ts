/**
 * Tests for the Instagram fallback chain in `refreshPublicCreator`
 * after the Apify -> RapidAPI migration. The chain is now:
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
 *   - The Apify mock is gone — no path reaches it.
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
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: igGraph,
  scrapeInstagramViaRapidApi: igRapid,
  scrapeInstagramViaWebApi: igWeb,
  fetchInstagramCreatorPostsViaRapidApi: igCreatorPostsRapid,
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

describe("refreshPublicCreator — Instagram fallback chain (Apify -> RapidAPI migration)", () => {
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
    igCreatorPostsRapid.mockResolvedValueOnce([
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
    ]);

    const result = await refreshPublicCreator("c-ig");

    expect(igWeb).toHaveBeenCalledWith("someone");
    expect(igCreatorPostsRapid).toHaveBeenCalledWith("someone");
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
    // Final error surfaces the RapidAPI skip reason so operators can spot it.
    expect(result.error).toMatch(/no RAPIDAPI_KEY/i);
  });

  it("never calls a (now-removed) Apify path — the Apify mock is intentionally absent", async () => {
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
    expect(igGraph).not.toHaveBeenCalled();
  });
});
