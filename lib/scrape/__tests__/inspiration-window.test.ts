/**
 * The inspiration library's 14-day window, and the rule it had to be
 * reconciled with: library rows must show CURRENT view counts on old videos.
 *
 * Two owner directives that only look contradictory:
 *
 *   1. "for inspiration library creators when scraping that it should be
 *      default 14 days"
 *   2. "if youre that creator connected to ripple you dont want views to be
 *      refreshed on old videos but if youre trying to refresh that creator in
 *      inspo library then it would be useful to see up to date views on more
 *      older videos"
 *
 * The reconciliation, asserted below: 14 days bounds DISCOVERY (how far back
 * we go to find posts we do not have), never REFRESH (a video already in the
 * library is re-read at any age). `PlatformPost` keeps its view freeze — that
 * is accounting — and `PublicCreatorVideo` gets the live number, because they
 * are two different tables.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DAY = 24 * 60 * 60 * 1000;

function source(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../../${relative}`, import.meta.url)),
    "utf8",
  );
}

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() => vi.fn());
const upsertVideo = vi.hoisted(() =>
  vi.fn<(arg: unknown) => Promise<{ id: string }>>(async () => ({ id: "row" })),
);
const platformPostWrites = vi.hoisted(() => ({
  update: vi.fn(),
  updateMany: vi.fn(),
  upsert: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: { findUnique: findUniqueMock, update: updateMock },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
    },
    connectedAccount: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      findFirst: vi.fn(async () => null),
    },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      ...platformPostWrites,
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const igCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: vi.fn(),
  scrapeInstagramViaRapidApi: vi.fn(),
  fetchInstagramCreatorPostsViaRapidApi: vi.fn(),
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCutoff,
}));

const tiktokScrape = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<unknown[]>>(async () => []),
);
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...a: unknown[]) => tiktokScrape(...a),
}));

const ytFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/youtube-inspiration", () => ({
  fetchYouTubeCreatorVideos: (...a: unknown[]) => ytFetch(...a),
  youtubeChannelCreatorFields: () => ({}),
}));

const pfmAttempt = vi.hoisted(() => vi.fn());
// PARTIAL mock — lib/popular-creator-sync.ts (imported transitively) reads
// PFM_SOURCED_CREATOR_WHERE at module scope, so the real exports must survive.
vi.mock("@/lib/scrape/pfm-preferred", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scrape/pfm-preferred")>()),
  tryPfmPreferredRefresh: (...a: unknown[]) => pfmAttempt(...a),
}));

vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
    eval: async () => 1,
  }),
}));
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;
let incremental: typeof import("@/lib/scrape/incremental-sync");

beforeEach(async () => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "k";
  tiktokScrape.mockResolvedValue([]);
  pfmAttempt.mockResolvedValue({
    usedPfm: false,
    videos: [],
    reason: "no-linked-account",
    frozenVideoIds: new Set<string>(),
  });
  refreshPublicCreator = (await import("@/lib/scrape/refresh-public-creator"))
    .refreshPublicCreator;
  incremental = await import("@/lib/scrape/incremental-sync");
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

function video(id: string, ageDays: number, viewCount = 0) {
  return {
    platformVideoId: id,
    caption: null,
    thumbnailUrl: null,
    mediaUrl: null,
    postUrl: `https://x/${id}`,
    viewCount,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date(Date.now() - ageDays * DAY),
  };
}

function creatorRow(platform: string, username = "u") {
  return { id: "c1", platform, username, graphApiUnavailable: false };
}

/** platformVideoId -> the viewCount the refresh actually wrote. */
function upsertedViews(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const call of upsertVideo.mock.calls) {
    const arg = call[0] as unknown as {
      create: { platformVideoId: string };
      update: { viewCount: number };
    };
    out[arg.create.platformVideoId] = arg.update.viewCount;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────

describe("the window is one named constant, separate from the own-posts one", () => {
  it("discovery is 14 days; the own-posts sync stays at 30", () => {
    expect(incremental.INSPIRATION_DISCOVERY_DAYS).toBe(14);
    expect(incremental.DEFAULT_CUTOFF_DAYS).toBe(30);
  });
});

describe("shouldTakeForInspiration — discovery is bounded, refresh is not", () => {
  const cutoff = new Date(Date.now() - 14 * DAY);
  // A BACKFILLED creator: at the 30-video target, so the 14-day rule applies.
  const known = new Set([
    "known-old",
    "known-new",
    ...Array.from({ length: 28 }, (_, i) => `filler-${i}`),
  ]);
  const take = (id: string, ageDays: number, set = known) =>
    incremental.shouldTakeForInspiration(
      new Date(Date.now() - ageDays * DAY),
      id,
      set,
      cutoff,
    );

  it("refreshes a video we already have at ANY age", () => {
    expect(take("known-old", 90)).toBe(true);
  });

  it("discovers a new video inside the window", () => {
    expect(take("brand-new", 3)).toBe(true);
  });

  it("does NOT discover a new video older than the window", () => {
    expect(take("brand-new", 90)).toBe(false);
  });

  it("first scrape of an unknown creator takes everything", () => {
    expect(take("brand-new", 400, new Set<string>())).toBe(true);
  });

  it("a creator under the 30-video target is still backfilling: one seeded video does not end it (owner 2026-10-17)", () => {
    expect(incremental.INSPIRATION_BACKFILL_TARGET).toBe(30);
    expect(take("brand-new", 400, new Set(["pasted-ref"]))).toBe(true);
    const twentyNine = new Set(Array.from({ length: 29 }, (_, i) => `k${i}`));
    expect(take("brand-new", 400, twentyNine)).toBe(true);
    expect(take("brand-new", 400, new Set([...twentyNine, "k29"]))).toBe(false);
  });

  it("keeps a post whose postedAt is unparseable rather than dropping it", () => {
    expect(
      incremental.shouldTakeForInspiration(
        new Date(NaN),
        "brand-new",
        known,
        cutoff,
      ),
    ).toBe(true);
  });
});

describe("INSTAGRAM — the source is told never to skip a post for its age", () => {
  it("passes cutoffDays: null so known old posts still get refreshed", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("INSTAGRAM"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "old" }]);
    igCutoff.mockResolvedValueOnce({
      videos: [video("old", 90, 9000)],
      cutoffApplied: false,
    });

    await refreshPublicCreator("c1");

    const opts = igCutoff.mock.calls[0][2] as {
      cutoffDays: number | null;
      knownPlatformPostIds: Set<string>;
    };
    expect(opts.cutoffDays).toBeNull();
    expect(opts.knownPlatformPostIds.has("old")).toBe(true);
    expect(upsertedViews()).toEqual({ old: 9000 });
  });
});

describe("TIKTOK — window applied on the way out of a date-blind provider", () => {
  async function run(known: string[], scraped: ReturnType<typeof video>[]) {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK"));
    findManyVideos.mockResolvedValueOnce(
      known.map((platformVideoId) => ({ platformVideoId })),
    );
    tiktokScrape.mockResolvedValueOnce(scraped);
    await refreshPublicCreator("c1");
    return Object.keys(upsertedViews());
  }

  it("refreshes a known 90-day-old video and adds a new recent one", async () => {
    const ids = await run(
      ["known-old"],
      [video("known-old", 90), video("fresh", 2)],
    );
    expect(ids.sort()).toEqual(["fresh", "known-old"]);
  });

  const backfilled = [
    "known-old",
    ...Array.from({ length: 29 }, (_, i) => `filler-${i}`),
  ];

  it("does not add a NEW post older than 14 days on a routine re-scrape", async () => {
    const ids = await run(backfilled, [video("known-old", 90), video("ancient", 90)]);
    expect(ids).not.toContain("ancient");
    // A backfilled creator keeps the one default page — routine cost unchanged.
    expect(tiktokScrape.mock.calls[0][1]).toBeUndefined();
  });

  it("first scrape of an unknown creator takes everything", async () => {
    const ids = await run([], [video("a", 2), video("b", 400)]);
    expect(ids.sort()).toEqual(["a", "b"]);
  });

  it("a creator added from ONE pasted video gets its whole first page of old posts on the next scrape, at the backfill size", async () => {
    const scraped = Array.from({ length: 40 }, (_, i) => video(`p${i}`, 30 + i * 10));
    const ids = await run(["pasted-ref"], scraped);
    expect(ids).toHaveLength(40);
    expect(tiktokScrape.mock.calls[0][1]).toBe(incremental.INSPIRATION_BACKFILL_FETCH);
  });

  it("a re-scrape never deletes: old rows missing from the page are left alone", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK"));
    findManyVideos.mockResolvedValueOnce(backfilled.map((platformVideoId) => ({ platformVideoId })));
    tiktokScrape.mockResolvedValueOnce([video("fresh", 1)]);
    const result = await refreshPublicCreator("c1");
    // The prisma mock has no delete/deleteMany/update on publicCreatorVideo, so
    // any prune would throw and surface as `error`. Upsert-only.
    expect(result.error).toBeUndefined();
    expect(Object.keys(upsertedViews())).toEqual(["fresh"]);
  });
});

describe("YOUTUBE — no publishedAfter bound, so old uploads keep refreshing", () => {
  it("hydrates the whole page (3 units) instead of denying old videos", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("YOUTUBE"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "known-old" }]);
    ytFetch.mockResolvedValueOnce({
      videos: [video("known-old", 120, 4242)],
      channel: { channelId: "UC1" },
      skipped: null,
      unitsSpent: 3,
    });

    await refreshPublicCreator("c1");

    // No third `scan` argument at all — a publishedAfter here would leave every
    // library video past 14 days permanently stale.
    expect(ytFetch.mock.calls[0][2]).toBeUndefined();
    expect(upsertedViews()).toEqual({ "known-old": 4242 });
  });
});

describe("connected creator — frozen PlatformPost views must not reach the library", () => {
  const FROZEN_PFM_VIEWS = 100;
  const LIVE_SCRAPED_VIEWS = 58_000;

  it("a 90-day-old library video shows a CURRENT view count, not the frozen one", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "connected"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-old" }]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-old", 90, FROZEN_PFM_VIEWS)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set(["v-old"]),
    });
    tiktokScrape.mockResolvedValueOnce([video("v-old", 90, LIVE_SCRAPED_VIEWS)]);

    await refreshPublicCreator("c1");

    expect(tiktokScrape).toHaveBeenCalledTimes(1);
    expect(upsertedViews()).toEqual({ "v-old": LIVE_SCRAPED_VIEWS });
  });

  it("PlatformPost is never written by a library refresh (the freeze is accounting)", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "connected"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-old" }]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-old", 90, FROZEN_PFM_VIEWS)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set(["v-old"]),
    });
    tiktokScrape.mockResolvedValueOnce([video("v-old", 90, LIVE_SCRAPED_VIEWS)]);

    await refreshPublicCreator("c1");

    for (const writer of Object.values(platformPostWrites)) {
      expect(writer).not.toHaveBeenCalled();
    }
  });

  it("an in-window PFM video still takes the FREE path — no extra fetch", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "connected"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-recent" }]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-recent", 3, 700)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set<string>(),
    });

    await refreshPublicCreator("c1");

    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(upsertedViews()).toEqual({ "v-recent": 700 });
  });

  it("PFM rows the live scrape did not return are still kept", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "connected"));
    findManyVideos.mockResolvedValueOnce([
      { platformVideoId: "v-old" },
      { platformVideoId: "v-older" },
    ]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-old", 90, FROZEN_PFM_VIEWS), video("v-older", 300, 12)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set(["v-old", "v-older"]),
    });
    tiktokScrape.mockResolvedValueOnce([video("v-old", 90, LIVE_SCRAPED_VIEWS)]);

    await refreshPublicCreator("c1");

    expect(upsertedViews()).toEqual({
      "v-old": LIVE_SCRAPED_VIEWS,
      "v-older": 12,
    });
  });

  it("a TikTok row with an unscrapable spc_ handle keeps the free PFM data", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "spc_abc123"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-old" }]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-old", 90, FROZEN_PFM_VIEWS)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set(["v-old"]),
    });

    await refreshPublicCreator("c1");

    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(upsertedViews()).toEqual({ "v-old": FROZEN_PFM_VIEWS });
  });

  // 2026-11-04: the shared PFM-id SHAPE predicate (lib/platform-display.ts),
  // not a bare spc_ prefix. A real handle that starts with spc_ is scraped for
  // live metrics like any other; a PFM sa_ id is not.
  it("a real handle that merely STARTS with spc_ is scraped for live metrics", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "spc_studio"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-old" }]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-old", 90, FROZEN_PFM_VIEWS)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set(["v-old"]),
    });
    tiktokScrape.mockResolvedValueOnce([video("v-old", 90, LIVE_SCRAPED_VIEWS)]);

    await refreshPublicCreator("c1");

    expect(tiktokScrape).toHaveBeenCalled();
    expect(upsertedViews()).toEqual({ "v-old": LIVE_SCRAPED_VIEWS });
  });

  it("a PFM sa_ id keeps the free PFM data, like an spc_ id", async () => {
    findUniqueMock.mockResolvedValueOnce(creatorRow("TIKTOK", "sa_1AbCdEfGhIjKl"));
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-old" }]);
    pfmAttempt.mockResolvedValueOnce({
      usedPfm: true,
      videos: [video("v-old", 90, FROZEN_PFM_VIEWS)],
      connectedAccountId: "acct1",
      frozenVideoIds: new Set(["v-old"]),
    });

    await refreshPublicCreator("c1");

    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(upsertedViews()).toEqual({ "v-old": FROZEN_PFM_VIEWS });
  });
});

describe("REGRESSION GUARDS — do not unify these two windows", () => {
  it("the own-posts sync still uses the 30-day DEFAULT_CUTOFF_DAYS", () => {
    const src = source("lib/providers/post-for-me.ts");
    expect(src).toContain("DEFAULT_CUTOFF_DAYS");
    expect(src).not.toContain("INSPIRATION_DISCOVERY_DAYS");
  });

  it("14 is not scattered — only incremental-sync.ts names the window", () => {
    const src = source("lib/scrape/refresh-public-creator.ts");
    expect(src).toContain("INSPIRATION_DISCOVERY_DAYS");
    expect(src).not.toMatch(/=\s*14\b/);
  });
});
