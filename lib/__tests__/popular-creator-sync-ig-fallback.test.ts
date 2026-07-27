/**
 * Tests for the Instagram scrape path in the daily-sync path
 * (`syncCreator` in lib/popular-creator-sync.ts).
 *
 * Root cause this originally hardened against: the IG daily-sync path was
 * RapidAPI-ONLY, and when RAPIDAPI_KEY was missing/lapsed/quota-exhausted
 * the scrape threw and the creator showed "0 videos" with no fallback. A
 * free-web-API fallback was later added to mirror refresh-public-creator.ts,
 * but it depended on the IPRoyal residential proxy to have any chance of
 * getting past IG's bot detection from a datacenter IP. IPRoyal is out of
 * credit and won't be topped up (owner decision), so that fallback was
 * removed along with the proxy helper (lib/scrape/proxy.ts) — see
 * lib/popular-creator-sync.ts's scrapeInstagramForSync doc comment.
 *
 * The sync path is now RapidAPI (Looter2)-only, same shape as
 * refresh-public-creator.ts's IG branch. These tests verify:
 *   (a) a healthy RapidAPI scrape returns videos and clears scrapeError.
 *   (b) a RapidAPI failure writes scrapeError (not a silent 0) — no second
 *       strategy is attempted.
 *   (b2) an empty-but-not-thrown RapidAPI result is ALSO treated as a
 *       failure — `[]` must not be mistaken for a healthy 0-video creator.
 *   (c) when RAPIDAPI_KEY is unset, a distinctive WARN is emitted and the
 *       scrape fails immediately — RapidAPI is never called.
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
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: igRapid,
}));

const tiktokScrape = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokScrape,
}));

// Pass thumbnails straight through (no S3 round-trip in unit tests).
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (thumbnailMirrorFields, isDurableThumbnailUrl)
  // and stub ONLY the network+S3 call, so the durable/ephemeral distinction
  // this suite relies on is computed by production code, not re-implemented
  // here. The stub reports every non-null url as successfully mirrored.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) => items.map((it) => ({ url: it.url, durable: it.url != null })),
  };
});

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
  // is inert for these tests.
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
  // Subsequent sync (creator already has rows) — keeps these tests on the
  // normal 7-day-window path. The age-out queries default to inert.
  videoCountMock.mockResolvedValue(5);
  videoFindManyMock.mockResolvedValue([]);
  videoUpsertMock.mockResolvedValue({ id: "row-1" });
  videoUpdateManyMock.mockResolvedValue({ count: 0 });
  scheduledPostFindManyMock.mockResolvedValue([]);
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("syncCreator — Instagram scrape path (RapidAPI-only)", () => {
  it("(a) a healthy RapidAPI scrape returns videos and clears scrapeError", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    igRapid.mockResolvedValueOnce([makeVideo("vidRAPID")]);

    const result = await syncCreator("c-ig");

    // RapidAPI is called with the bulk-tier signature
    // (username, videoLimit, undefined, "bulk").
    expect(igRapid).toHaveBeenCalledWith(
      "someone",
      expect.any(Number),
      undefined,
      "bulk",
    );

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

  it("(b) writes scrapeError (not a silent 0) when RapidAPI fails — no second strategy is attempted", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    igRapid.mockRejectedValueOnce(new Error("RapidAPI down"));

    const result = await syncCreator("c-ig");

    expect(igRapid).toHaveBeenCalledTimes(1);

    // The result reports a hard failure.
    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/RapidAPI down/);
    expect(result.newVideoCount).toBe(0);

    // Critical: scrapeError is written non-null — NOT cleared to null. The
    // "healthy empty" branch (which clears scrapeError) must never run here.
    const errorUpdate = creatorUpdateMock.mock.calls.find(
      (c) => typeof c[0]?.data?.scrapeError === "string",
    );
    expect(errorUpdate).toBeDefined();
    expect(errorUpdate?.[0]?.data?.scrapeError).toMatch(/RapidAPI down/);
    const clearingUpdate = creatorUpdateMock.mock.calls.find(
      (c) => c[0]?.data?.scrapeError === null,
    );
    expect(clearingUpdate).toBeUndefined();
  });

  it("(b2) writes scrapeError when RapidAPI returns empty (no silent success)", async () => {
    // Empty-but-no-throw from RapidAPI is still a failure for IG — `[]`
    // must not be mistaken for a healthy 0-video creator and clear the
    // error. This is the `if (!scrapedVideos)` regression in disguise.
    process.env.RAPIDAPI_KEY = "test-key";

    igRapid.mockResolvedValueOnce([]);

    const result = await syncCreator("c-ig");

    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/RapidAPI: returned 0 videos/);

    const clearingUpdate = creatorUpdateMock.mock.calls.find(
      (c) => c[0]?.data?.scrapeError === null,
    );
    expect(clearingUpdate).toBeUndefined();
  });

  it("(c) emits the no-RAPIDAPI_KEY WARN and fails immediately — RapidAPI is never called", async () => {
    delete process.env.RAPIDAPI_KEY;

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

    // RapidAPI must never be invoked when the key is missing, and there is
    // no fallback strategy left to try instead.
    expect(igRapid).not.toHaveBeenCalled();
    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/no RAPIDAPI_KEY configured/);
    expect(result.newVideoCount).toBe(0);
  });
});
