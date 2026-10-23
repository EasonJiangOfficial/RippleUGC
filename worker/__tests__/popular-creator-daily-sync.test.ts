/**
 * Tests for worker/popular-creator-daily-sync.ts + lib/popular-creator-sync.ts.
 *
 * The worker module registers a BullMQ worker + repeatable scheduler at
 * import time — too noisy for unit tests. We instead exercise:
 *   - lib/popular-creator-sync.ts::syncCreator (pure)
 *   - lib/popular-creator-sync.ts::computeSyncCursor (pure)
 * and a small in-test driver that mirrors the worker's outer loop. This is
 * the same pattern popular-creator-enrich.test.ts uses — keep them aligned
 * if you touch one of them.
 *
 * Scenarios covered (matches the PR description):
 *   - Happy path: 3 popular creators, 5 new videos each → 15 new ids
 *   - Mixed new + existing: 5 scraped, 3 already in DB → 2 new
 *   - Scrape error on one creator → others still process, scrapeError set,
 *     no exception thrown
 *   - Disconnected creator skipped (we model this via isPopular = false
 *     because PublicCreator has no disconnectedAt — see PR notes)
 *   - Non-popular creator skipped (isPopular = false)
 *   - Scoped creatorId path: only that creator syncs
 *   - ENABLED=false → tick no-ops
 *   - Cursor computation: 90-day floor for never-scraped, overlap window
 *     for previously-scraped
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Scrape helpers — mocked at the module boundary ────────────────────────
// `igScrapeMock` is the RapidAPI (Looter2) strategy — the sole IG scrape
// strategy for the sync path. It previously had a free-web-API fallback for
// when RapidAPI failed/returned empty (mirroring refresh-public-creator.ts's
// own former fallback chain); that fallback depended on the IPRoyal
// residential proxy and was removed along with it — see
// lib/popular-creator-sync.ts's scrapeInstagramForSync doc comment.
const igScrapeMock = vi.hoisted(() => vi.fn());
const tiktokScrapeMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: (...args: unknown[]) => igScrapeMock(...args),
}));

vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));

// YouTube Data API v3 source (2026-09-02). Mocked at the module boundary like
// the other two so these tests exercise syncCreator's WIRING, not the network
// or the ambient GOOGLE_API_KEY.
const ytFetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/youtube-inspiration", () => ({
  fetchYouTubeCreatorVideos: (...args: unknown[]) => ytFetchMock(...args),
  youtubeChannelCreatorFields: () => ({}),
}));

// ─── Prisma mock — minimal surface used by syncCreator + the test driver ──
const prismaMock = vi.hoisted(() => ({
  publicCreator: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
  publicCreatorVideo: {
    count: vi.fn(),
    findMany: vi.fn(),
    upsert: vi.fn(),
    updateMany: vi.fn(),
    // recomputeAutoPopularity's MAX(viewCount) aggregate, run after every
    // successful sync. Default 0 — tests that care about the view-threshold
    // auto-promotion override this per-case (see popular-creator-sync
    // promotion tests).
    aggregate: vi.fn(),
  },
  scheduledPost: {
    findMany: vi.fn(),
  },
  // Read-only surface for the PFM-preferred path syncCreator now tries for
  // YOUTUBE rows (lib/scrape/pfm-preferred.ts). No PFM call and no RapidAPI
  // call reaches these — they only read already-synced rows.
  connectedAccount: {
    findFirst: vi.fn(),
  },
  platformPost: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── Thumbnail-mirror mock ──────────────────────────────────────────────────
// syncCreator mirrors each thumbnail to durable storage (via the bounded
// `mirrorThumbnails` batch helper) BEFORE upserting. Mock the batch helper so
// no network/S3 I/O happens in unit tests, while keeping `isDurableThumbnailUrl`
// real so the idempotency (skip-already-durable / null) logic is genuinely
// exercised. The mock implements the real contract: skip null/durable items
// (returned unchanged), and "mirror" everything else into a durable URL keyed
// by the storage-key segment — so assertions can verify both the per-item key
// and the durable output the upsert receives.
import { isDurableThumbnailUrl as realIsDurable } from "@/lib/inspiration/thumbnail-mirror";
const mirrorThumbnailsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: (...args: unknown[]) => mirrorThumbnailsMock(...args),
  };
});

// ─── Imports AFTER mocks ─────────────────────────────────────────────────
import { syncCreator, computeSyncCursor } from "@/lib/popular-creator-sync";

// ─── Fixture helpers ─────────────────────────────────────────────────────

interface VideoFixture {
  platformVideoId: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl?: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
}

const RECENT = () => new Date(Date.now() - 60 * 60 * 1000); // 1h ago

function video(id: string, overrides: Partial<VideoFixture> = {}): VideoFixture {
  return {
    platformVideoId: id,
    caption: `caption ${id}`,
    thumbnailUrl: `https://cdn/${id}.jpg`,
    mediaUrl: `https://cdn/${id}.mp4`,
    postUrl: `https://example.com/${id}`,
    viewCount: 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: RECENT(),
    ...overrides,
  };
}

interface CreatorFixture {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  username: string;
  isPopular: boolean;
  lastScrapedAt: Date | null;
  /** Identity anchor for the PFM-preferred path — see syncCreator's YouTube branch. */
  sourcedFromConnectedAccountId?: string | null;
  // Mirrors syncCreator's `select: { refreshTargets: { select: { campaignLinks
  // ... } } }` shape. The REAL query applies a `where: { campaign:
  // ELIGIBLE_CAMPAIGN_LINK_WHERE }` filter on campaignLinks server-side
  // (archivedAt: null, isMaster: false), so a non-empty campaignLinks array
  // here means "linked to an ACTIVE campaign" — a creator linked ONLY to an
  // archived/master campaign would come back with an EMPTY campaignLinks
  // array too (same shape as NOT_LINKED below), because the DB already
  // filtered it out before syncCreator ever sees the row. Defaults to
  // not-linked so existing isPopular-driven fixtures are unaffected.
  refreshTargets: Array<{ campaignLinks: Array<{ id: string }> }>;
}

/** Shorthand for a creator linked into one ACTIVE campaign as an inspiration source. */
const LINKED = [{ campaignLinks: [{ id: "link-1" }] }];
/**
 * Shorthand for a creator with NO eligible campaign-link relation. Models
 * BOTH "no campaign link at all" AND "linked only to an archived/master
 * campaign" — both produce this exact empty shape once the real query's
 * `where: { campaign: ELIGIBLE_CAMPAIGN_LINK_WHERE }` filter has run, since
 * mocking Prisma here can't itself evaluate that filter. See
 * "guard's findUnique select applies ELIGIBLE_CAMPAIGN_LINK_WHERE" below for
 * the test that actually pins the filter shape (mutation-sensitive to a
 * revert back to "any campaign").
 */
const NOT_LINKED: Array<{ campaignLinks: Array<{ id: string }> }> = [];

function creator(overrides: Partial<CreatorFixture> = {}): CreatorFixture {
  return {
    id: "c1",
    platform: "INSTAGRAM",
    username: "alice",
    isPopular: true,
    lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    refreshTargets: NOT_LINKED,
    ...overrides,
  };
}

beforeEach(() => {
  // resetAllMocks (not clearAllMocks) — the latter leaves `mockResolvedValueOnce`
  // queues intact across tests, which causes earlier syncCreator tests' empty
  // `[]` queues to bleed into the driver tests and incorrectly clear the
  // existing-rows lookup. resetAllMocks wipes queues AND implementations, so
  // we re-install the persistent ones below.
  vi.resetAllMocks();
  // Default: a YouTube row whose identity cannot be pinned to ONE channel —
  // the honest default for the legacy title-keyed rows these tests model.
  ytFetchMock.mockResolvedValue({
    videos: [],
    channel: null,
    skipped: "ambiguous-title",
    unitsSpent: 0,
  });
  // Default: upsert returns a new row id derived from the platformVideoId.
  prismaMock.publicCreatorVideo.upsert.mockImplementation(
    async ({
      where,
    }: {
      where: {
        creatorId_platformVideoId: { creatorId: string; platformVideoId: string };
      };
    }) => ({
      id: `row-${where.creatorId_platformVideoId.platformVideoId}`,
    }),
  );
  prismaMock.publicCreator.update.mockResolvedValue({ id: "c1" });
  // Default: treat creators as ALREADY-INGESTED (subsequent sync) so the
  // existing overlap-window assertions hold. The initial-full-backfill tests
  // override this to 0. The age-out helper's queries default to "nothing
  // stale / nothing referenced" so they're inert unless a test drives them.
  prismaMock.publicCreatorVideo.count.mockResolvedValue(40); // backfilled (>= INSPIRATION_BACKFILL_TARGET)
  prismaMock.publicCreatorVideo.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
    _max: { viewCount: 0 },
  });
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  // Default `findMany` → [] so calls a test didn't explicitly queue (e.g. the
  // age-out's stale-row lookup, which runs AFTER the new-vs-existing classifier
  // lookup) return an empty result instead of `undefined`. `mockResolvedValueOnce`
  // queues still take precedence, so the classifier lookups keep their fixtures.
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  // Default: faithful stand-in for the real bounded batch — skip null +
  // already-durable items (returned unchanged, no "download"), and mirror
  // everything else into a durable media.rippleugc.com URL keyed by its
  // storage-key segment. resetAllMocks wipes this each run, so re-install it
  // here alongside the other persistent mocks.
  mirrorThumbnailsMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map(({ key, url }) => {
        if (!url) return { url: null, durable: false, reason: "no-url" as const };
        // Already durable → returned unchanged, no "download".
        if (realIsDurable(url)) return { url, durable: true };
        return {
          url: `https://media.rippleugc.com/inspiration/example-videos/${key}.jpg`,
          durable: true,
        };
      }),
  );
  // Default to a present RapidAPI key so the IG sync path runs its primary
  // RapidAPI strategy (igScrapeMock). Tests exercising the missing-key WARN /
  // web-API fallback delete it explicitly.
  process.env.RAPIDAPI_KEY = "test-key";
});

// ─── computeSyncCursor — pure ────────────────────────────────────────────

describe("computeSyncCursor", () => {
  it("returns the 90-day floor when the creator has never been scraped", () => {
    const now = new Date("2026-05-25T00:00:00Z");
    const cursor = computeSyncCursor(null, now, 7, 90);
    const expected = new Date(
      now.getTime() - 90 * 24 * 60 * 60 * 1000,
    ).getTime();
    expect(cursor.getTime()).toBe(expected);
  });

  it("returns (lastScrapedAt - overlapDays) when within the lookback window", () => {
    const now = new Date("2026-05-25T00:00:00Z");
    const lastScraped = new Date("2026-05-20T00:00:00Z");
    const cursor = computeSyncCursor(lastScraped, now, 7, 90);
    const expected = new Date(
      lastScraped.getTime() - 7 * 24 * 60 * 60 * 1000,
    ).getTime();
    expect(cursor.getTime()).toBe(expected);
  });

  it("floors at now - maxLookbackDays even when lastScrapedAt is ancient", () => {
    const now = new Date("2026-05-25T00:00:00Z");
    // Last scraped a year ago — overlap of 7d would push the cursor even
    // further back, but the 90-day floor should win.
    const lastScraped = new Date("2025-05-25T00:00:00Z");
    const cursor = computeSyncCursor(lastScraped, now, 7, 90);
    const floor = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).getTime();
    expect(cursor.getTime()).toBe(floor);
  });

  it("returns the epoch-0 floor (full backfill) when isInitial is true", () => {
    const now = new Date("2026-05-25T00:00:00Z");
    // Even with a recent lastScrapedAt and a tight 7-day floor, an INITIAL
    // sync ignores both and pulls the whole history (cursor = epoch 0).
    const lastScraped = new Date("2026-05-24T00:00:00Z");
    const cursor = computeSyncCursor(lastScraped, now, 7, 7, true);
    expect(cursor.getTime()).toBe(0);
  });
});

// ─── syncCreator — happy path ────────────────────────────────────────────

describe("syncCreator", () => {
  it("returns all-new ids when no existing rows match", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", platform: "INSTAGRAM" }),
    );
    const videos = [video("v1"), video("v2"), video("v3"), video("v4"), video("v5")];
    igScrapeMock.mockResolvedValueOnce(videos);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");
    expect(result.newVideoCount).toBe(5);
    expect(result.updatedVideoCount).toBe(0);
    expect(result.newVideoIds).toHaveLength(5);
    expect(result.error).toBeUndefined();

    // lastScrapedAt bumped + scrapeError cleared
    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c1" },
        data: expect.objectContaining({ scrapeError: null }),
      }),
    );
  });

  it("classifies scraped videos as new vs updated based on existing rows", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator({ id: "c1" }));
    const videos = [video("v1"), video("v2"), video("v3"), video("v4"), video("v5")];
    igScrapeMock.mockResolvedValueOnce(videos);
    // 3 already exist; v4 + v5 are new.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { platformVideoId: "v1" },
      { platformVideoId: "v2" },
      { platformVideoId: "v3" },
    ]);

    const result = await syncCreator("c1");
    expect(result.newVideoCount).toBe(2);
    expect(result.updatedVideoCount).toBe(3);
    expect(result.newVideoIds).toEqual(["row-v4", "row-v5"]);
  });

  it("filters out videos older than the overlap cursor", async () => {
    // 7-day overlap from a scrape that ran 1 day ago → cursor is 8 days
    // ago. A 30-day-old video is past the cursor and should be dropped.
    const lastScrapedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ lastScrapedAt }),
    );
    igScrapeMock.mockResolvedValueOnce([
      video("recent", { postedAt: new Date(Date.now() - 60 * 60 * 1000) }),
      video("old", {
        postedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1", { overlapDays: 7 });
    expect(result.newVideoCount).toBe(1);
    // Only the recent video should have been upserted.
    expect(prismaMock.publicCreatorVideo.upsert).toHaveBeenCalledTimes(1);
  });

  it("records scrapeError and returns error without throwing when RapidAPI fails (no fallback strategy remains)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator({ id: "c1" }));
    // RapidAPI throws — a genuine hard failure must surface scrapeError
    // (never a silent 0). There is no second strategy to fall back to.
    igScrapeMock.mockRejectedValueOnce(new Error("rapid-api 429"));

    const result = await syncCreator("c1");
    expect(result.error).toMatch(/rapid-api 429/);
    expect(result.newVideoCount).toBe(0);
    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scrapeError: expect.stringMatching(/rapid-api 429/),
          lastScrapedAt: expect.any(Date),
        }),
      }),
    );
    // No upsert calls — the scrape failed before write.
    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
    // Exactly one attempt — no second (web-API) strategy exists anymore.
    expect(igScrapeMock).toHaveBeenCalledTimes(1);
  });

  it("skips a creator that is NEITHER popular NOR campaign-linked, with skipReason=not-popular-or-linked", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ isPopular: false, refreshTargets: NOT_LINKED }),
    );
    const result = await syncCreator("c1");
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("not-popular-or-linked");
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(tiktokScrapeMock).not.toHaveBeenCalled();
  });

  it("skips a creator whose ONLY campaign link is to an archived campaign (DB-side ELIGIBLE_CAMPAIGN_LINK_WHERE filter already excluded it, so campaignLinks comes back empty)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      // Modeled as NOT_LINKED (empty campaignLinks) — see that constant's doc
      // comment: this is exactly what the real query returns for a creator
      // whose only CampaignRefreshLink points at an archived campaign, since
      // the `where: { campaign: { archivedAt: null, isMaster: false } }`
      // filter on campaignLinks excludes it before syncCreator sees the row.
      creator({ isPopular: false, refreshTargets: NOT_LINKED }),
    );
    const result = await syncCreator("c1");
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("not-popular-or-linked");
    expect(igScrapeMock).not.toHaveBeenCalled();
  });

  it("accepts a campaign-linked (non-popular) creator — does NOT skip", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ isPopular: false, refreshTargets: LINKED }),
    );
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");
    expect(result.skipped).toBeFalsy();
    expect(result.skipReason).toBeUndefined();
    expect(result.newVideoCount).toBe(1);
    expect(igScrapeMock).toHaveBeenCalled();
  });

  it("accepts a creator linked to an ACTIVE campaign regardless of the campaign owner's plan (guard is plan-agnostic by design — see ELIGIBLE_CAMPAIGN_LINK_WHERE's doc comment)", async () => {
    // The fixture/mock can't itself evaluate a real `user.plan` filter (there
    // isn't one in ELIGIBLE_CAMPAIGN_LINK_WHERE) — this test documents the
    // INTENT: a FREE-plan-owned active campaign link must
    // still count, unlike a stricter script-drop-mirror predicate would.
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({
        id: "c1",
        username: "linked_to_free_plan_campaign",
        isPopular: false,
        refreshTargets: LINKED,
      }),
    );
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");
    expect(result.skipped).toBeFalsy();
    expect(result.newVideoCount).toBe(1);
  });

  it("guard's findUnique select applies ELIGIBLE_CAMPAIGN_LINK_WHERE (archivedAt: null, isMaster: false) on campaignLinks — mutation-sensitive to a revert back to \"any campaign\"", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ isPopular: false, refreshTargets: NOT_LINKED }),
    );
    await syncCreator("c1");

    expect(prismaMock.publicCreator.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          refreshTargets: expect.objectContaining({
            select: expect.objectContaining({
              campaignLinks: expect.objectContaining({
                where: { campaign: { archivedAt: null, isMaster: false } },
                take: 1,
              }),
            }),
          }),
        }),
      }),
    );
  });

  it("skips a campaign-linked YouTube row whose title matches several channels", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ platform: "YOUTUBE", isPopular: false, refreshTargets: LINKED }),
    );
    const result = await syncCreator("c1");
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("youtube-ambiguous-title");
    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
  });

  it("skips a YouTube row the source cannot resolve, writing nothing", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ platform: "YOUTUBE" }),
    );
    const result = await syncCreator("c1");
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("youtube-ambiguous-title");
  });

  it("SYNCS a YouTube row the Data API resolves — no IG/TikTok scraper touched", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ platform: "YOUTUBE" }),
    );
    ytFetchMock.mockResolvedValue({
      videos: [
        {
          platformVideoId: "yt1",
          caption: "A real YouTube video",
          thumbnailUrl: "https://yt/1.jpg",
          mediaUrl: null,
          postUrl: "https://www.youtube.com/watch?v=yt1",
          viewCount: 1000,
          likeCount: 10,
          commentCount: 1,
          postedAt: new Date(),
        },
      ],
      channel: { channelId: "UC1", title: "T", subscriberCount: 5, uploadsPlaylistId: "UU1", thumbnailUrl: null },
      skipped: null,
      unitsSpent: 3,
    });

    const result = await syncCreator("c1");

    expect(result.skipped).toBeUndefined();
    expect(result.newVideoCount).toBe(1);
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(tiktokScrapeMock).not.toHaveBeenCalled();
    // "bulk" tier — the daily sync is deferrable work, not a user click.
    expect(ytFetchMock.mock.calls[0][1]).toBe("bulk");
  });

  it("YouTube WITH a live Post-for-Me source account syncs from PlatformPost — no scraper call", async () => {
    // The only safe YouTube identity signal: the sourcedFromConnectedAccountId
    // FK. A YouTube `username` is a channel TITLE, so the title-matching path
    // is refused outright (see pfm-preferred-youtube-identity.test.ts) — this
    // row refreshes because it names ONE account, not because it matched a
    // name.
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({
        platform: "YOUTUBE",
        username: "maria",
        sourcedFromConnectedAccountId: "ca-live",
      }),
    );
    prismaMock.connectedAccount.findFirst.mockResolvedValueOnce({
      id: "ca-live",
      username: "maria",
      platform: "YOUTUBE",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    });
    prismaMock.platformPost.findFirst.mockResolvedValueOnce({
      viewsSyncedAt: new Date(Date.now() - 60 * 60 * 1000), // 1h ago — fresh
    });
    prismaMock.platformPost.findMany.mockResolvedValueOnce([
      {
        platformPostId: "dQw4w9WgXcQ",
        caption: "a real video",
        mediaUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        permalinkUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        viewCount: 4321,
        likeCount: 21,
        commentCount: 3,
        postedAt: RECENT(),
      },
    ]);
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(0);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValueOnce({
      _max: { viewCount: 4321 },
    });

    const result = await syncCreator("c1");

    expect(result.skipped).toBeUndefined();
    expect(result.error).toBeUndefined();
    expect(result.newVideoCount).toBe(1);
    // Zero paid provider calls — the whole point.
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(tiktokScrapeMock).not.toHaveBeenCalled();
  });

  it("YouTube whose PFM source account is DISCONNECTED still skips — never falls back to a title match", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({
        platform: "YOUTUBE",
        username: "maria",
        sourcedFromConnectedAccountId: "ca-gone",
      }),
    );
    // The FK lookup filters `disconnectedAt: null`, so it finds nothing.
    prismaMock.connectedAccount.findFirst.mockResolvedValue(null);

    const result = await syncCreator("c1");

    expect(result.skipped).toBe(true);
    // Falls through to the Data API source, which itself refuses to resolve a
    // title to one of several channels — never a title match.
    expect(result.skipReason).toBe("youtube-ambiguous-title");
    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(tiktokScrapeMock).not.toHaveBeenCalled();
  });

  it("FACEBOOK creators (even campaign-linked) fall through to the defensive unsupported-platform skip — no scrape attempt, no error (documents current behavior; FB support is NOT implemented by this change)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ platform: "FACEBOOK", isPopular: false, refreshTargets: LINKED }),
    );
    const result = await syncCreator("c1");
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("unsupported-platform:FACEBOOK");
    expect(result.error).toBeUndefined();
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(tiktokScrapeMock).not.toHaveBeenCalled();
  });

  it("handles missing creator gracefully", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(null);
    const result = await syncCreator("missing");
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("creator-not-found");
  });

  it("routes TikTok creators through the TikTok scraper", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ platform: "TIKTOK", username: "bob" }),
    );
    tiktokScrapeMock.mockResolvedValueOnce([video("t1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");
    // PR-A item 9 — lib/popular-creator-sync.ts's TikTok branch now passes
    // tier "bulk" unconditionally (matching the Instagram branch's own
    // precedent), regardless of whether this call originated from a cron
    // tick or an admin-triggered manual sync.
    expect(tiktokScrapeMock).toHaveBeenCalledWith("bob", 20, "bulk");
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(result.newVideoCount).toBe(1);
  });

  it("clears scrapeError on a healthy empty scrape (TikTok — genuine empty success)", async () => {
    // TikTok has its own multi-strategy scraper and can legitimately return
    // an empty array (creator posted nothing in the window). That IS a healthy
    // empty: bump lastScrapedAt + clear scrapeError. (For Instagram an empty
    // result is now treated as a hard failure — see the IG empty-result test —
    // because the resilient chain only returns empty after every strategy
    // failed, which must not clear the error.)
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ platform: "TIKTOK", username: "bob" }),
    );
    tiktokScrapeMock.mockResolvedValueOnce([]); // no videos returned
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");
    expect(result.error).toBeUndefined();
    expect(result.newVideoCount).toBe(0);
    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ scrapeError: null }),
      }),
    );
  });

  it("treats an empty Instagram result as a hard failure (does NOT clear scrapeError)", async () => {
    // Regression guard: an empty RapidAPI result must write scrapeError,
    // never mask it as a healthy 0-video creator (the `if (!videos)` lie).
    // There is no second strategy to fall back to.
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator());
    igScrapeMock.mockResolvedValueOnce([]); // RapidAPI empty

    const result = await syncCreator("c1");
    expect(result.error).toMatch(/RapidAPI: returned 0 videos/);
    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scrapeError: expect.stringMatching(/RapidAPI: returned 0 videos/),
          lastScrapedAt: expect.any(Date),
        }),
      }),
    );
    // Healthy-empty branch (which sets scrapeError: null) must NOT run.
    expect(prismaMock.publicCreator.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ scrapeError: null }),
      }),
    );
  });

  it("does NOT fall back when RapidAPI throws — a single provider failure is a hard failure (proxy'd fallback removed)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator());
    igScrapeMock.mockRejectedValueOnce(new Error("rapid-api 429"));

    const result = await syncCreator("c1");
    expect(igScrapeMock).toHaveBeenCalledTimes(1);
    expect(result.error).toMatch(/rapid-api 429/);
    expect(result.newVideoCount).toBe(0);
    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
  });

  it("emits the no-RAPIDAPI_KEY WARN and fails immediately when the key is unset (no fallback strategy remains)", async () => {
    delete process.env.RAPIDAPI_KEY;
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator());

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await syncCreator("c1");
    const loggedCalls = warnSpy.mock.calls.slice();
    warnSpy.mockRestore();

    const matched = loggedCalls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("bail=no-rapidapi-key") &&
          a.includes("RAPIDAPI_KEY not set"),
      ),
    );
    expect(matched).toBe(true);
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(result.error).toMatch(/no RAPIDAPI_KEY configured/);
    expect(result.newVideoCount).toBe(0);
  });
});

// ─── Initial (full backfill) vs subsequent (7-day window) ──────────────────
// The FIRST sync of a creator (no PublicCreatorVideo rows yet) pulls the whole
// available history; every subsequent sync uses the 7-day window. Detection is
// by `publicCreatorVideo.count`, NOT lastScrapedAt.

describe("syncCreator — initial vs subsequent window", () => {
  it("INITIAL sync (no stored rows) pulls FULL history — keeps even ancient videos", async () => {
    // lastScrapedAt is null AND count is 0 → initial full backfill. A
    // 2-years-old video must NOT be filtered out (epoch-0 cursor).
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", lastScrapedAt: null }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(0);
    const ancient = new Date(Date.now() - 730 * 24 * 60 * 60 * 1000); // 2y ago
    igScrapeMock.mockResolvedValueOnce([
      video("recent", { postedAt: new Date(Date.now() - 60 * 60 * 1000) }),
      video("ancient", { postedAt: ancient }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");

    expect(result.initialSync).toBe(true);
    // BOTH videos upserted — no lookback floor on the first backfill.
    expect(result.newVideoCount).toBe(2);
    expect(prismaMock.publicCreatorVideo.upsert).toHaveBeenCalledTimes(2);
    // Initial sync does NOT age out (nothing to retire yet).
    expect(result.retiredVideoCount).toBe(0);
    expect(prismaMock.publicCreatorVideo.updateMany).not.toHaveBeenCalled();
  });

  it("a creator seeded with ONE video (pasted reference) is still a full backfill: keeps old posts, asks for 50, retires nothing (owner 2026-10-17)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(1);
    const yearsAgo = (y: number) => new Date(Date.now() - y * 365 * 24 * 60 * 60 * 1000);
    igScrapeMock.mockResolvedValueOnce([
      video("recent", { postedAt: new Date(Date.now() - 60 * 60 * 1000) }),
      video("old1", { postedAt: yearsAgo(1) }),
      video("old2", { postedAt: yearsAgo(2) }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");

    expect(result.initialSync).toBe(true);
    expect(result.newVideoCount).toBe(3);
    expect(igScrapeMock.mock.calls[0][1]).toBe(50);
    expect(prismaMock.publicCreatorVideo.updateMany).not.toHaveBeenCalled();
  });

  it("29 stored is still backfilling; 30 is done (the gate is the stored count, never a flag)", async () => {
    for (const [stored, initial] of [[29, true], [30, false]] as const) {
      prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
        creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
      );
      prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(stored);
      igScrapeMock.mockResolvedValueOnce([video(`v${stored}`)]);
      prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
      expect((await syncCreator("c1")).initialSync).toBe(initial);
    }
  });

  it("a FAILED scrape does not mark the creator done: the next sync is still a backfill", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValue(2);
    igScrapeMock.mockRejectedValueOnce(new Error("Looter2 /reels HTTP 429"));
    const failed = await syncCreator("c1");
    expect(failed.error).toMatch(/429/);
    // The failure is visible, not silent.
    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scrapeError: expect.stringMatching(/429/) }) }),
    );

    igScrapeMock.mockResolvedValueOnce([
      video("old", { postedAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000) }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    const retried = await syncCreator("c1");
    expect(retried.initialSync).toBe(true);
    expect(retried.newVideoCount).toBe(1);
  });

  it("SUBSEQUENT sync (rows already exist) applies the 7-day window — drops a 30-day-old video", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(40); // already backfilled
    igScrapeMock.mockResolvedValueOnce([
      video("recent", { postedAt: new Date(Date.now() - 60 * 60 * 1000) }),
      video("old", { postedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");

    expect(result.initialSync).toBe(false);
    // Only the recent video survives the 7-day window.
    expect(result.newVideoCount).toBe(1);
    expect(prismaMock.publicCreatorVideo.upsert).toHaveBeenCalledTimes(1);
  });
});

// ─── Safe age-out (soft-retire, referenced rows preserved) ─────────────────

describe("retireStaleVideos — safe age-out", () => {
  it("soft-retires stale rows via updateMany (NEVER delete) and skips referenced rows", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(40); // subsequent
    igScrapeMock.mockResolvedValueOnce([video("recent")]);
    // 1st findMany = new-vs-existing classifier (none exist).
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    // 2nd findMany = age-out stale-row lookup: three rows older than 7d.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "stale-1" },
      { id: "stale-ref" }, // referenced by a ScheduledPost → must be preserved
      { id: "stale-3" },
    ]);
    // One of the stale rows IS referenced by a planner post.
    prismaMock.scheduledPost.findMany.mockResolvedValueOnce([
      { referenceVideoId: "stale-ref" },
    ]);
    prismaMock.publicCreatorVideo.updateMany.mockResolvedValueOnce({ count: 2 });

    const result = await syncCreator("c1");

    expect(result.retiredVideoCount).toBe(2);
    // The referenced-row guard query was scoped to PUBLIC_CREATOR_VIDEO + the
    // stale ids.
    expect(prismaMock.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          referenceVideoType: "PUBLIC_CREATOR_VIDEO",
          referenceVideoId: { in: ["stale-1", "stale-ref", "stale-3"] },
        }),
      }),
    );
    // updateMany retires ONLY the two non-referenced rows — stale-ref omitted.
    expect(prismaMock.publicCreatorVideo.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["stale-1", "stale-3"] } },
        data: expect.objectContaining({ retiredAt: expect.any(Date) }),
      }),
    );
    // Soft-retire only — there is no delete path anywhere in the sync.
    expect(
      (prismaMock.publicCreatorVideo as Record<string, unknown>).delete,
    ).toBeUndefined();
    expect(
      (prismaMock.publicCreatorVideo as Record<string, unknown>).deleteMany,
    ).toBeUndefined();
  });

  it("retires NOTHING when EVERY stale row is referenced (no destructive fallback)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(40);
    igScrapeMock.mockResolvedValueOnce([video("recent")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]); // classifier
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "ref-1" },
      { id: "ref-2" },
    ]);
    prismaMock.scheduledPost.findMany.mockResolvedValueOnce([
      { referenceVideoId: "ref-1" },
      { referenceVideoId: "ref-2" },
    ]);

    const result = await syncCreator("c1");

    expect(result.retiredVideoCount).toBe(0);
    // All stale rows referenced → updateMany is never called (nothing to retire).
    expect(prismaMock.publicCreatorVideo.updateMany).not.toHaveBeenCalled();
  });

  it("clears a stale retiredAt marker when a recent video is re-scraped (rejoins refresh set)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValueOnce(40);
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    // v1 already exists → update branch.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { platformVideoId: "v1" },
    ]);

    await syncCreator("c1");

    const upsertArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    expect(upsertArg.update.retiredAt).toBeNull();
  });
});

// ─── Worker tick driver — replicates worker/popular-creator-daily-sync's loop
// ────────────────────────────────────────────────────────────────────────
//
// We don't import the worker module (it registers BullMQ side effects at
// load). Instead this small driver mirrors its outer loop so we can verify
// the tick semantics (skip disabled, scope to creatorId, enqueue new ids).

interface FakeQueue {
  add: (name: string, data: unknown) => Promise<unknown>;
}

async function runTickForTest(opts: {
  enabled: boolean;
  scopedCreatorId?: string;
  queue: FakeQueue;
}): Promise<{
  creatorsSynced: number;
  newVideos: number;
  errors: number;
  newVideoIds: string[];
}> {
  if (!opts.enabled) {
    return { creatorsSynced: 0, newVideos: 0, errors: 0, newVideoIds: [] };
  }

  // Mirrors worker/popular-creator-daily-sync.ts's real selection where-shape
  // (platform notIn YOUTUBE/FACEBOOK AND OR: isPopular OR linked-to-an-ACTIVE-
  // campaign). Kept in sync manually — the actual regression coverage for
  // this shape lives in popular-creator-daily-sync-selection.test.ts, which
  // imports the REAL runDailySync so a revert in production code turns THAT
  // test red; this driver mirror is only a convenience for the other
  // tick-semantics tests below (enqueue behavior, error handling, ENABLED
  // flag, etc.) and does not itself catch a production regression in the
  // where clause.
  const creators = opts.scopedCreatorId
    ? await prismaMock.publicCreator.findMany({
        where: { id: opts.scopedCreatorId, isPopular: true },
        select: { id: true, username: true, platform: true },
      })
    : await prismaMock.publicCreator.findMany({
        where: {
          platform: { notIn: ["YOUTUBE", "FACEBOOK"] },
          OR: [
            { isPopular: true },
            {
              refreshTargets: {
                some: {
                  campaignLinks: {
                    some: { campaign: { archivedAt: null, isMaster: false } },
                  },
                },
              },
            },
          ],
        },
        orderBy: { lastScrapedAt: "asc" },
        select: { id: true, username: true, platform: true },
      });

  let creatorsSynced = 0;
  let newVideos = 0;
  let errors = 0;
  const newVideoIds: string[] = [];

  for (const c of creators as Array<{ id: string }>) {
    const result = await syncCreator(c.id, {
      overlapDays: 7,
      videoLimit: 20,
    });
    if (result.skipped) continue;
    if (result.error) {
      errors++;
    } else {
      creatorsSynced++;
      newVideos += result.newVideoCount;
      newVideoIds.push(...result.newVideoIds);
    }
  }

  if (newVideoIds.length > 0) {
    await opts.queue.add("daily-sync-enrich", { videoIds: newVideoIds });
  }

  return { creatorsSynced, newVideos, errors, newVideoIds };
}

describe("daily sync tick (driver)", () => {
  it("happy path — 3 creators × 5 new videos → 15 enrich-enqueue ids", async () => {
    const creators = [
      creator({ id: "c1", username: "alice" }),
      creator({ id: "c2", username: "bob" }),
      creator({ id: "c3", username: "carol" }),
    ];
    prismaMock.publicCreator.findMany.mockResolvedValueOnce(creators);

    // Per-creator: 5 scraped videos, none in the existing-ids set.
    for (let i = 0; i < 3; i++) {
      prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creators[i]);
      igScrapeMock.mockResolvedValueOnce([
        video(`v${i}-a`),
        video(`v${i}-b`),
        video(`v${i}-c`),
        video(`v${i}-d`),
        video(`v${i}-e`),
      ]);
      prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    }

    const addMock = vi.fn().mockResolvedValue({ id: "j1" });
    const queue: FakeQueue = { add: addMock };
    const tick = await runTickForTest({ enabled: true, queue });

    expect(tick.creatorsSynced).toBe(3);
    expect(tick.newVideos).toBe(15);
    expect(tick.errors).toBe(0);
    expect(tick.newVideoIds).toHaveLength(15);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      "daily-sync-enrich",
      expect.objectContaining({ videoIds: expect.arrayContaining(["row-v0-a"]) }),
    );
  });

  it("mixed new + existing — 5 scraped, 3 known → 2 new enqueued", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator({ id: "c1" }),
    ]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator({ id: "c1" }));
    igScrapeMock.mockResolvedValueOnce([
      video("v1"),
      video("v2"),
      video("v3"),
      video("v4"),
      video("v5"),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { platformVideoId: "v1" },
      { platformVideoId: "v2" },
      { platformVideoId: "v3" },
    ]);

    const addMock = vi.fn().mockResolvedValue({ id: "j1" });
    const queue: FakeQueue = { add: addMock };
    const tick = await runTickForTest({ enabled: true, queue });

    expect(tick.newVideos).toBe(2);
    expect(tick.newVideoIds).toEqual(["row-v4", "row-v5"]);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("scrape error on one creator — others still process, no throw", async () => {
    const c1 = creator({ id: "c1", username: "alice" });
    const c2 = creator({ id: "c2", username: "bob" });
    const c3 = creator({ id: "c3", username: "carol" });
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([c1, c2, c3]);

    // c1 → success
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c1);
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    // c2 → throws on scrape
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c2);
    igScrapeMock.mockRejectedValueOnce(new Error("rapid-api 429"));

    // c3 → success
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c3);
    igScrapeMock.mockResolvedValueOnce([video("v3")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const addMock = vi.fn().mockResolvedValue({ id: "j1" });
    const queue: FakeQueue = { add: addMock };
    const tick = await runTickForTest({ enabled: true, queue });

    expect(tick.creatorsSynced).toBe(2);
    expect(tick.errors).toBe(1);
    expect(tick.newVideos).toBe(2);
    // c2's scrapeError was persisted as part of syncCreator's catch path.
    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c2" },
        data: expect.objectContaining({
          scrapeError: expect.stringMatching(/429/),
        }),
      }),
    );
  });

  it("popular creator synced; selection findMany uses the platform-notIn + OR(isPopular, linked-to-active-campaign) shape", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator({ id: "c1", isPopular: true }),
    ]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", isPopular: true }),
    );
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const addMock = vi.fn().mockResolvedValue({ id: "j1" });
    const queue: FakeQueue = { add: addMock };
    const tick = await runTickForTest({ enabled: true, queue });

    expect(tick.creatorsSynced).toBe(1);
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          platform: { notIn: ["YOUTUBE", "FACEBOOK"] },
          OR: [
            { isPopular: true },
            {
              refreshTargets: {
                some: {
                  campaignLinks: {
                    some: { campaign: { archivedAt: null, isMaster: false } },
                  },
                },
              },
            },
          ],
        },
      }),
    );
  });

  it("scoped creatorId — only that creator syncs", async () => {
    const c = creator({ id: "scoped-id", username: "scoped" });
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([c]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c);
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const addMock = vi.fn().mockResolvedValue({ id: "j1" });
    const queue: FakeQueue = { add: addMock };
    const tick = await runTickForTest({
      enabled: true,
      scopedCreatorId: "scoped-id",
      queue,
    });

    expect(tick.creatorsSynced).toBe(1);
    // Verify the scoped findMany filter targets the specific creator id.
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "scoped-id", isPopular: true },
      }),
    );
  });

  it("ENABLED=false — tick no-ops entirely", async () => {
    const queue: FakeQueue = { add: vi.fn() };
    const tick = await runTickForTest({ enabled: false, queue });

    expect(tick.creatorsSynced).toBe(0);
    expect(tick.newVideos).toBe(0);
    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
    expect(igScrapeMock).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("does not enqueue enrich when there are zero new videos", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator({ id: "c1" }),
    ]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator({ id: "c1" }));
    igScrapeMock.mockResolvedValueOnce([video("v1"), video("v2")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { platformVideoId: "v1" },
      { platformVideoId: "v2" },
    ]);

    const addMock = vi.fn().mockResolvedValue({ id: "j1" });
    const queue: FakeQueue = { add: addMock };
    const tick = await runTickForTest({ enabled: true, queue });

    expect(tick.newVideos).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });
});

// ─── Thumbnail mirroring (Bug A) ───────────────────────────────────────────
// syncCreator mirrors every scraped thumbnail to durable storage BEFORE the
// upsert so the stored URL survives the signed IG/TikTok CDN URL expiring.
describe("syncCreator thumbnail mirroring", () => {
  it("stores the DURABLE mirrored url in BOTH the create and update upsert branches", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", platform: "INSTAGRAM" }),
    );
    // v1 is brand-new (create branch); v2 already exists (update branch).
    igScrapeMock.mockResolvedValueOnce([video("v1"), video("v2")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { platformVideoId: "v2" },
    ]);

    await syncCreator("c1");

    // Mirrored as ONE bounded batch (not 1 unbounded call per video), with a
    // deterministic per-item key.
    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    const batchItems = mirrorThumbnailsMock.mock.calls[0][0];
    expect(batchItems).toEqual([
      { key: "creator-c1-v1", url: "https://cdn/v1.jpg" },
      { key: "creator-c1-v2", url: "https://cdn/v2.jpg" },
    ]);

    const calls = prismaMock.publicCreatorVideo.upsert.mock.calls;
    const byId = (pid: string) =>
      calls.find(
        (c) => c[0].where.creatorId_platformVideoId.platformVideoId === pid,
      )?.[0];

    const v1Upsert = byId("v1");
    const v2Upsert = byId("v2");
    // create branch (new row) gets the durable url
    expect(v1Upsert.create.thumbnailUrl).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/creator-c1-v1.jpg",
    );
    // update branch (existing row) gets the durable url too
    expect(v2Upsert.update.thumbnailUrl).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/creator-c1-v2.jpg",
    );
  });

  it("SKIPS mirroring for thumbnails that are already durable (idempotent)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", platform: "INSTAGRAM" }),
    );
    const alreadyDurable =
      "https://media.rippleugc.com/inspiration/example-videos/creator-c1-v1.jpg";
    igScrapeMock.mockResolvedValueOnce([
      video("v1", { thumbnailUrl: alreadyDurable }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    await syncCreator("c1");

    // The batch helper short-circuits an already-durable URL: it is returned
    // unchanged with no re-download, and the unchanged URL lands in the upsert.
    const upsertArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    expect(upsertArg.create.thumbnailUrl).toBe(alreadyDurable);
  });

  it("passes a null thumbnail through unchanged (no mirror)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", platform: "INSTAGRAM" }),
    );
    igScrapeMock.mockResolvedValueOnce([video("v1", { thumbnailUrl: null })]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    await syncCreator("c1");

    const upsertArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    expect(upsertArg.create.thumbnailUrl).toBeNull();
  });

  it("does NOT throw and still completes the sync when mirroring fails", async () => {
    // Contract: the batch helper is best-effort — on failure it returns the
    // ORIGINAL url rather than throwing, so the sync must never abort.
    mirrorThumbnailsMock.mockImplementation(
      async (items: ReadonlyArray<{ url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(
      creator({ id: "c1", platform: "INSTAGRAM" }),
    );
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    const result = await syncCreator("c1");

    expect(result.error).toBeUndefined();
    expect(result.newVideoCount).toBe(1);
    const upsertArg = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0];
    // Falls back to the original (ephemeral) url rather than crashing.
    expect(upsertArg.create.thumbnailUrl).toBe("https://cdn/v1.jpg");
  });
});
