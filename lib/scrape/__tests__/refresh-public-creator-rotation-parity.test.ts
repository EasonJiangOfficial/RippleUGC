/**
 * Tests for PR-A items 2 + 6 in lib/scrape/refresh-public-creator.ts:
 *
 *   Item 2 (Facebook starvation fix) — the unsupported-platform early-return
 *   (FACEBOOK, YOUTUBE, or any future platform besides INSTAGRAM/TIKTOK)
 *   must stamp `lastScrapedAt` (and NOTHING else) so it eventually rotates
 *   out of any `orderBy: lastScrapedAt asc` selection instead of sorting
 *   oldest-first forever.
 *
 *   Item 6 (rotation write parity) — the video upsert's `update` block must
 *   clear `retiredAt` (matching lib/popular-creator-sync.ts's own upsert),
 *   and a successful scrape that inserts brand-new PublicCreatorVideo rows
 *   must enqueue enrichment for exactly those new rows via the same
 *   explicit-videoIds job shape daily-sync uses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() =>
  vi.fn<
    (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>
  >(async () => ({})),
);
const findManyVideos = vi.hoisted(() => vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []));
const upsertVideo = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      // Auto-popularity recompute (2026-07-24): refreshPublicCreator now
      // folds recomputeAutoPopularity's MAX(viewCount) aggregate into its
      // success write, so a rotation-scraped stray's maxVideoViews stops
      // going stale. Default to "no videos" — these tests assert scrape
      // behavior, not the popularity derivation (see
      // refresh-public-creator-auto-popularity.test.ts for that).
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
    },
    // PR-B: refreshPublicCreator now probes for a PFM-connected account
    // before scraping/skipping. Default to "no PFM data" so this
    // pre-existing test keeps exercising the scrape/skip path unchanged.
    connectedAccount: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: vi.fn(),
}));

const tiktokScrapeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the video-scrape/rotation path, not profile sync;
// see lib/scrape/__tests__/public-creator-profile-sync.test.ts for that).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));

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

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

const enrichQueueAddMock = vi.hoisted(() =>
  vi.fn<
    (
      name: string,
      data: { videoIds: string[] },
      opts: { jobId: string },
    ) => Promise<{ id: string }>
  >(async () => ({ id: "job" })),
);
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: {
    add: (name: string, data: { videoIds: string[] }, opts: { jobId: string }) =>
      enrichQueueAddMock(name, data, opts),
  },
}));

const upsertEnrichmentBatchMock = vi.hoisted(() =>
  vi.fn<(videoIds: string[]) => Promise<undefined>>(async () => undefined),
);
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: (videoIds: string[]) => upsertEnrichmentBatchMock(videoIds),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

function tiktokVideo(id: string) {
  return {
    platformVideoId: id,
    caption: "caption",
    thumbnailUrl: `https://t/${id}.jpg`,
    mediaUrl: "https://t/clip.mp4",
    postUrl: `https://tiktok.com/@u/video/${id}`,
    viewCount: 1000,
    likeCount: 50,
    commentCount: 5,
    // Relative, not the frozen "2026-06-01" this used to hard-code (changed
    // 2026-09-03). The inspiration library now bounds DISCOVERY to 14 days
    // (lib/scrape/incremental-sync.ts#INSPIRATION_DISCOVERY_DAYS), so a
    // wall-clock date silently aged out of the window and made this fixture
    // a brand-new 3-month-old post. Neither this test nor the ones below
    // are about post age, so the fixture is kept recent; the window itself
    // is asserted in inspiration-window.test.ts.
    postedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  // The rotation skip fixture has no YouTube API quota. A synthetic QA key
  // must not silently turn this local test into a provider integration test.
  vi.stubEnv("GOOGLE_API_KEY", undefined);
  process.env.RAPIDAPI_KEY = "test-key";
  findManyVideos.mockResolvedValue([]);
  upsertVideo.mockImplementation(
    async ({
      where,
    }: {
      where: { creatorId_platformVideoId: { platformVideoId: string } };
    }) => ({ id: `row-${where.creatorId_platformVideoId.platformVideoId}` }),
  );
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
});
afterEach(() => vi.unstubAllEnvs());

// ─── Item 2 — Facebook starvation fix ──────────────────────────────────────

describe("refreshPublicCreator — unsupported-platform stamps lastScrapedAt (PR-A item 2)", () => {
  it("FACEBOOK: stamps lastScrapedAt on the skip path, writes NOTHING else", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-fb",
      platform: "FACEBOOK",
      username: "fbcreator",
    });

    const result = await refreshPublicCreator("c-fb");

    expect(result.videosFound).toBe(0);
    expect(result.error).toBeUndefined();
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-fb" },
      data: { lastScrapedAt: expect.any(Date) },
    });
    // Never writes scrapeError on this path (clean skip).
    const callArgs = updateMock.mock.calls[0][0];
    expect(callArgs.data).not.toHaveProperty("scrapeError");
    expect(upsertVideo).not.toHaveBeenCalled();
  });

  it("YOUTUBE: same stamp-and-skip behavior (the branch is platform-generic)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "ytcreator",
    });

    await refreshPublicCreator("c-yt");

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-yt" },
      data: { lastScrapedAt: expect.any(Date) },
    });
  });

  it("MUTATION SMOKE: if the stamp write were removed, this assertion goes red", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-fb2",
      platform: "FACEBOOK",
      username: "fb2",
    });
    await refreshPublicCreator("c-fb2");
    expect(updateMock).toHaveBeenCalled(); // would be 0 calls if the fix were reverted
  });

  it("a failed stamp write is swallowed — the skip result is still returned cleanly", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-fb3",
      platform: "FACEBOOK",
      username: "fb3",
    });
    updateMock.mockRejectedValueOnce(new Error("db hiccup"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await refreshPublicCreator("c-fb3");
    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(0);
    warnSpy.mockRestore();
  });
});

// ─── Item 6 — rotation write parity ────────────────────────────────────────

describe("refreshPublicCreator — video upsert clears retiredAt (PR-A item 6)", () => {
  it("the update block includes retiredAt: null, matching popular-creator-sync's revive behavior", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "creator",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);

    await refreshPublicCreator("c1");

    expect(upsertVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ retiredAt: null }),
      }),
    );
  });

  it("MUTATION SMOKE: dropping retiredAt: null from the update block would fail the assertion above", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1b",
      platform: "TIKTOK",
      username: "creator",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1b")]);
    await refreshPublicCreator("c1b");
    const call = upsertVideo.mock.calls[0][0];
    expect(Object.keys(call.update)).toContain("retiredAt");
  });
});

describe("refreshPublicCreator — enqueues enrichment for newly-created videos (PR-A item 6)", () => {
  it("enqueues ONLY the brand-new video ids (not already-existing ones) via the videoIds job shape", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c2",
      platform: "TIKTOK",
      username: "creator2",
    });
    // v-existing was already known before this scrape; v-new was not.
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-existing" }]);
    tiktokScrapeMock.mockResolvedValueOnce([
      tiktokVideo("v-existing"),
      tiktokVideo("v-new"),
    ]);

    await refreshPublicCreator("c2");

    expect(upsertEnrichmentBatchMock).toHaveBeenCalledWith(["row-v-new"]);
    expect(enrichQueueAddMock).toHaveBeenCalledWith(
      "rotation-enrich",
      { videoIds: ["row-v-new"] },
      expect.objectContaining({
        // verifier round 1, item 2: jobId now carries a trailing 12-hex-char
        // content hash of the sorted new videoIds — see
        // refresh-public-creator-jobid-hash.test.ts for dedicated coverage.
        jobId: expect.stringMatching(
          /^rotation-enrich-c2-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/,
        ),
      }),
    );
  });

  it("does NOT enqueue anything when every scraped video already existed", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c3",
      platform: "TIKTOK",
      username: "creator3",
    });
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v-old" }]);
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v-old")]);

    await refreshPublicCreator("c3");

    expect(upsertEnrichmentBatchMock).not.toHaveBeenCalled();
    expect(enrichQueueAddMock).not.toHaveBeenCalled();
  });

  it("an enqueue failure is best-effort — the successful scrape result is still returned", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c4",
      platform: "TIKTOK",
      username: "creator4",
    });
    findManyVideos.mockResolvedValueOnce([]);
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v-new4")]);
    enrichQueueAddMock.mockRejectedValueOnce(new Error("queue down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await refreshPublicCreator("c4");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(1);
    warnSpy.mockRestore();
  });
});
