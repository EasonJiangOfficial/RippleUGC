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
 *
 * PR-A item 2 (Facebook starvation fix, platform-generic) — the skip path now
 * DOES stamp `lastScrapedAt` (and nothing else) before returning, so any
 * unsupported-platform row (originally targeting FACEBOOK, but the branch is
 * shared by YOUTUBE too) rotates out of an `orderBy: lastScrapedAt asc`
 * selection instead of sorting oldest-first forever. See
 * lib/scrape/__tests__/refresh-public-creator-rotation-parity.test.ts for the
 * FACEBOOK-specific coverage of that fix.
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

const igRapid = vi.hoisted(() => vi.fn());
const igGraph = vi.hoisted(() => vi.fn());
const igCreatorPostsRapid = vi.hoisted(() => vi.fn());
const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: igGraph,
  scrapeInstagramViaRapidApi: igRapid,
  fetchInstagramCreatorPostsViaRapidApi: igCreatorPostsRapid,
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrape = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokScrape,
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the platform guard, not profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));


vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

// PR-A item 6 — refresh-public-creator now imports these to enqueue
// enrichment for newly-scraped videos. Mocked here purely so importing the
// module under test doesn't reach for a real BullMQ/Redis connection (the
// YOUTUBE guard path never reaches the enqueue code, but the module-level
// import still needs a safe stand-in).
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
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
  it("SKIPS a YOUTUBE creator gracefully: no error, no scraper call, stamps lastScrapedAt only (PR-A item 2)", async () => {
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
    expect(igRapid).not.toHaveBeenCalled();
    expect(igGraph).not.toHaveBeenCalled();
    expect(igCreatorPostsRapid).not.toHaveBeenCalled();

    // The skip returns early — it must NOT write a scrapeError (which would
    // render as a red error), but per PR-A item 2 it DOES stamp
    // lastScrapedAt (and nothing else) so the row rotates out of an
    // orderBy: lastScrapedAt asc selection.
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-yt" },
      data: { lastScrapedAt: expect.any(Date) },
    });
  });

  it("still routes TIKTOK to the TikTok scraper", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt",
      platform: "TIKTOK",
      username: "khabylame",
      graphApiUnavailable: false,
    });

    await refreshPublicCreator("c-tt");
    // verifier round 1, item 3 — tier is now threaded through to the TikTok
    // scraper; the default (no tier arg passed to refreshPublicCreator)
    // resolves to "interactive".
    expect(tiktokScrape).toHaveBeenCalledWith(
      "khabylame",
      undefined,
      "interactive",
    );
  });
});
