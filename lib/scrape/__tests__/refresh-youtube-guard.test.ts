/**
 * Guard test: refreshPublicCreator must SKIP a YOUTUBE creator gracefully and
 * must NEVER fall through to scrapeTikTokInspiration() on it.
 *
 * Background: the original implementation was `if INSTAGRAM { ... } else { TikTok }`,
 * which meant a YOUTUBE PublicCreator row would be silently scraped as TikTok.
 * That was first fixed by an explicit YOUTUBE branch that THREW. The throw,
 * however, surfaced a red error to users (worker job failure / 500 from the
 * scrape routes) for a platform we never intend to scrape per-account. The
 * current behavior is a graceful no-op SKIP: YouTube returns a clean
 * success-shaped result (no `error`, no scrapeError write, 0 videos) so any
 * already-queued YOUTUBE jobs drain silently. YouTube view counts stay current
 * via the official-API view-sync path, not via this scraper.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      // refreshPublicCreator queries this to build the incremental-sync
      // known-ids set; the YOUTUBE guard runs BEFORE we touch the scraper,
      // but the findMany still executes so it needs a stub.
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
    },
    connectedAccount: { findFirst: vi.fn(async () => null) },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const igWeb = vi.hoisted(() => vi.fn());
const igRapid = vi.hoisted(() => vi.fn());
const igGraph = vi.hoisted(() => vi.fn());
const igCreatorPostsRapid = vi.hoisted(() => vi.fn());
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


vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

beforeEach(async () => {
  vi.clearAllMocks();
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
});


beforeEach(() => {
  vi.clearAllMocks();
});

describe("refreshPublicCreator — platform guard", () => {
  it("SKIPS a YOUTUBE creator gracefully: no error, no scraper call, no scrapeError write", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "mkbhd",
      graphApiUnavailable: false,
    });

    const result = await refreshPublicCreator("c-yt");

    // Clean success-shaped result — no error surfaced to the worker / UI.
    expect(result.error).toBeUndefined();
    expect(result.platform).toBe("YOUTUBE");
    expect(result.username).toBe("mkbhd");
    expect(result.videosFound).toBe(0);

    // No platform scraper is ever invoked for YouTube.
    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(igWeb).not.toHaveBeenCalled();
    expect(igRapid).not.toHaveBeenCalled();
    expect(igGraph).not.toHaveBeenCalled();
    expect(igCreatorPostsRapid).not.toHaveBeenCalled();

    // The skip returns early — it must NOT write a scrapeError (which would
    // render as a red error) nor stamp lastScrapedAt.
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("still routes TIKTOK to the TikTok scraper", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt",
      platform: "TIKTOK",
      username: "khabylame",
      graphApiUnavailable: false,
    });

    await refreshPublicCreator("c-tt");
    expect(tiktokScrape).toHaveBeenCalledWith("khabylame");
  });
});
