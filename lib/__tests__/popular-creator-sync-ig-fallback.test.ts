/**
 * Tests for the resilient Instagram fallback chain in the daily-sync path
 * (`syncCreator` in lib/popular-creator-sync.ts).
 *
 * Root cause this hardens against: the IG daily-sync path was RapidAPI-ONLY.
 * When RAPIDAPI_KEY is missing/lapsed/quota-exhausted, the scrape threw and the
 * creator showed "0 videos" with no fallback. The sync path now mirrors
 * refresh-public-creator.ts:
 *
 *   1) RapidAPI (instagram-scraper-stable-api)
 *   2) Free web API (proxy'd) — the resilience backstop
 *
 * These tests verify:
 *   (a) IG sync falls back to the web API when RapidAPI throws, and still
 *       returns videos (no silent 0).
 *   (b) When BOTH IG strategies fail, scrapeError is written (not a clean
 *       empty result that bumps lastScrapedAt + clears the error).
 *   (c) When RAPIDAPI_KEY is unset, a distinctive WARN is emitted and the
 *       chain skips RapidAPI entirely, going straight to the web API.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Shape of the `prisma.publicCreator.update({ data })` arg we assert on. */
type CreatorUpdateArg = {
  where: { id: string };
  data: { scrapeError?: string | null; lastScrapedAt?: Date };
};

const findUniqueMock = vi.hoisted(() => vi.fn());
const creatorUpdateMock = vi.hoisted(() =>
  vi.fn(async (_args: CreatorUpdateArg) => ({})),
);
const videoCountMock = vi.hoisted(() => vi.fn(async () => 5));
const videoFindManyMock = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
const videoUpsertMock = vi.hoisted(() =>
  vi.fn(async () => ({ id: "row-1" })),
);
const videoUpdateManyMock = vi.hoisted(() => vi.fn(async () => ({ count: 0 })));
const videoAggregateMock = vi.hoisted(() =>
  vi.fn(async () => ({ _max: { viewCount: 0 } })),
);
const scheduledPostFindManyMock = vi.hoisted(() =>
  vi.fn(async () => [] as unknown[]),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: creatorUpdateMock,
    },
    publicCreatorVideo: {
      count: videoCountMock,
      findMany: videoFindManyMock,
      upsert: videoUpsertMock,
      updateMany: videoUpdateManyMock,
      aggregate: videoAggregateMock,
    },
    scheduledPost: {
      findMany: scheduledPostFindManyMock,
    },
  },
}));

const igRapid = vi.hoisted(() => vi.fn());
const igWeb = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: igRapid,
  scrapeInstagramViaWebApi: igWeb,
}));

const tiktokScrape = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokScrape,
}));

// Pass thumbnails straight through (no S3 round-trip in unit tests).
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnails: vi.fn(
    async (items: Array<{ url: string | null }>) =>
      items.map((i) => i.url),
  ),
}));

import { syncCreator } from "@/lib/popular-creator-sync";

const igCreator = {
  id: "c-ig",
  platform: "INSTAGRAM",
  username: "someone",
  isPopular: true,
  // Recent so the cursor window captures freshly-dated videos.
  lastScrapedAt: new Date("2026-06-01T00:00:00Z"),
  // syncCreator's coverage guard (popular OR campaign-linked) selects this
  // field; isPopular=true already satisfies the guard so an empty relation
  // is inert for these fallback-chain tests.
  refreshTargets: [] as Array<{ campaignLinks: Array<{ id: string }> }>,
};

/** A scraped video dated `now` so it always passes the cursor filter. */
function makeVideo(id: string): {
  platformVideoId: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
} {
  return {
    platformVideoId: id,
    caption: "hello",
    thumbnailUrl: null,
    mediaUrl: null,
    postUrl: `https://www.instagram.com/reel/${id}/`,
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  findUniqueMock.mockResolvedValue(igCreator);
  // Subsequent sync (creator already has rows) — keeps these fallback-chain
  // tests on the normal 7-day-window path. The age-out queries default to inert.
  videoCountMock.mockResolvedValue(5);
  videoFindManyMock.mockResolvedValue([]);
  videoUpsertMock.mockResolvedValue({ id: "row-1" });
  videoUpdateManyMock.mockResolvedValue({ count: 0 });
  scheduledPostFindManyMock.mockResolvedValue([]);
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("syncCreator — Instagram resilient fallback chain", () => {
  it("(a) falls back to the web API when RapidAPI throws and still returns videos", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    igRapid.mockRejectedValueOnce(new Error("RapidAPI 429 quota exceeded"));
    igWeb.mockResolvedValueOnce([makeVideo("vidWEB")]);

    const result = await syncCreator("c-ig");

    // RapidAPI was attempted (key present), then the web API caught the slack.
    // RapidAPI is called with the bulk-tier signature
    // (username, videoLimit, undefined, "bulk"); assert just the leading args.
    expect(igRapid).toHaveBeenCalledWith(
      "someone",
      expect.any(Number),
      undefined,
      "bulk",
    );
    expect(igWeb).toHaveBeenCalledWith("someone", expect.any(Number));

    // No silent 0: the new video was upserted and surfaced.
    expect(result.error).toBeUndefined();
    expect(result.newVideoCount).toBe(1);
    expect(result.newVideoIds).toEqual(["row-1"]);

    // Success path clears scrapeError + bumps lastScrapedAt.
    const successUpdate = creatorUpdateMock.mock.calls.find(
      (c) => c[0]?.data?.scrapeError === null,
    );
    expect(successUpdate).toBeDefined();
    expect(successUpdate?.[0]?.data?.lastScrapedAt).toBeInstanceOf(Date);
  });

  it("(b) writes scrapeError (not a silent 0) when BOTH IG strategies fail", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    igRapid.mockRejectedValueOnce(new Error("RapidAPI down"));
    igWeb.mockRejectedValueOnce(new Error("Web API 403 (IP blocked)"));

    const result = await syncCreator("c-ig");

    expect(igRapid).toHaveBeenCalled();
    expect(igWeb).toHaveBeenCalled();

    // The result reports a hard failure.
    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/All Instagram methods failed/);
    expect(result.error).toMatch(/RapidAPI: RapidAPI down/);
    expect(result.error).toMatch(/Web API: Web API 403/);
    expect(result.newVideoCount).toBe(0);

    // Critical: scrapeError is written non-null — NOT cleared to null. The
    // "healthy empty" branch (which clears scrapeError) must never run here.
    const errorUpdate = creatorUpdateMock.mock.calls.find(
      (c) => typeof c[0]?.data?.scrapeError === "string",
    );
    expect(errorUpdate).toBeDefined();
    expect(errorUpdate?.[0]?.data?.scrapeError).toMatch(
      /All Instagram methods failed/,
    );
    const clearingUpdate = creatorUpdateMock.mock.calls.find(
      (c) => c[0]?.data?.scrapeError === null,
    );
    expect(clearingUpdate).toBeUndefined();
  });

  it("(b2) writes scrapeError when both strategies return empty (no silent success)", async () => {
    // Empty-but-no-throw from both strategies is still a failure for IG —
    // `[]` must not be mistaken for a healthy 0-video creator and clear the
    // error. This is the `if (!scrapedVideos)` regression in disguise.
    process.env.RAPIDAPI_KEY = "test-key";

    igRapid.mockResolvedValueOnce([]);
    igWeb.mockResolvedValueOnce([]);

    const result = await syncCreator("c-ig");

    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/All Instagram methods failed/);
    expect(result.error).toMatch(/RapidAPI: returned 0 videos/);
    expect(result.error).toMatch(/Web API: returned 0 videos/);

    const clearingUpdate = creatorUpdateMock.mock.calls.find(
      (c) => c[0]?.data?.scrapeError === null,
    );
    expect(clearingUpdate).toBeUndefined();
  });

  it("(c) emits the no-RAPIDAPI_KEY WARN and skips RapidAPI, using the web API directly", async () => {
    delete process.env.RAPIDAPI_KEY;

    igWeb.mockResolvedValueOnce([makeVideo("vidWEB")]);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await syncCreator("c-ig");
    const loggedCalls = warnSpy.mock.calls.slice();
    warnSpy.mockRestore();

    // The exact tag operators grep in Railway logs for the SYNC path.
    const matched = loggedCalls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("bail=no-rapidapi-key") &&
          a.includes("RAPIDAPI_KEY not set"),
      ),
    );
    expect(matched).toBe(true);

    // RapidAPI must never be invoked when the key is missing.
    expect(igRapid).not.toHaveBeenCalled();
    // The web API ran and produced videos — no silent 0.
    expect(igWeb).toHaveBeenCalledWith("someone", expect.any(Number));
    expect(result.error).toBeUndefined();
    expect(result.newVideoCount).toBe(1);
  });

  it("(c2) when the key is missing AND the web API fails, scrapeError is still written", async () => {
    delete process.env.RAPIDAPI_KEY;

    igWeb.mockRejectedValueOnce(new Error("Web API timeout"));

    const result = await syncCreator("c-ig");

    expect(igRapid).not.toHaveBeenCalled();
    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/no RAPIDAPI_KEY configured/);
    expect(result.error).toMatch(/Web API: Web API timeout/);

    const errorUpdate = creatorUpdateMock.mock.calls.find(
      (c) => typeof c[0]?.data?.scrapeError === "string",
    );
    expect(errorUpdate).toBeDefined();
  });
});
