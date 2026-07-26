/**
 * Verifier round 1, item 2 — lib/scrape/refresh-public-creator.ts:262.
 *
 * The rotation-enrich jobId `rotation-enrich-${creator.id}-${dateKey}` used
 * to be static per (creator, day). BullMQ's `add()` is a silent no-op when
 * the jobId matches a job it's still retaining (default retention keeps
 * completed jobs around) — so a stray creator scraped TWICE in the same day
 * (no other consumer covers strays — see PR-A item 3 in
 * worker/popular-creator-enrich.ts) would have its SECOND batch of newly
 * discovered videos silently dropped from enrichment forever, because the
 * jobId collided with the already-completed first job.
 *
 * The fix folds a short deterministic content hash of the sorted new
 * videoIds into the jobId. This suite proves the two directions that
 * matter:
 *   - different videoIds (same creator, same day) -> different jobIds
 *   - same videoIds (same creator, same day) -> same jobId (so a genuine
 *     duplicate/retry with identical content still dedupes as intended)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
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
    // before scraping. Default to "no PFM data" so this pre-existing test
    // keeps exercising the scrape path unchanged.
    connectedAccount: {
      findFirst: vi.fn(async () => null),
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
// call (its own concern is the enrichment jobId hash, not profile sync).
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
    add: (
      name: string,
      data: { videoIds: string[] },
      opts: { jobId: string },
    ) => enrichQueueAddMock(name, data, opts),
  },
}));

vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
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
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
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

function jobIdFromCall(callIndex = 0): string {
  const call = enrichQueueAddMock.mock.calls[callIndex];
  if (!call) throw new Error("enrichQueueAddMock was not called");
  return call[2].jobId;
}

describe("refreshPublicCreator — rotation-enrich jobId content hash (verifier round 1, item 2)", () => {
  it("appends a 12-hex-char content hash suffix to the jobId", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "creatorA",
      platform: "TIKTOK",
      username: "a",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);

    await refreshPublicCreator("creatorA");

    expect(jobIdFromCall()).toMatch(
      /^rotation-enrich-creatorA-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/,
    );
  });

  it("two same-day enqueues with DIFFERENT videoIds produce DIFFERENT jobIds", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "creatorB",
      platform: "TIKTOK",
      username: "b",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v-batch-1")]);
    await refreshPublicCreator("creatorB");
    const firstJobId = jobIdFromCall(0);

    findUniqueMock.mockResolvedValueOnce({
      id: "creatorB",
      platform: "TIKTOK",
      username: "b",
    });
    // Second scrape the SAME day for the SAME creator finds a DIFFERENT new
    // video (the row ids differ from the first call's new rows).
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v-batch-2")]);
    await refreshPublicCreator("creatorB");
    const secondJobId = jobIdFromCall(1);

    expect(secondJobId).not.toBe(firstJobId);
    // Same creator + same day prefix, only the hash suffix differs — proves
    // this isn't accidentally passing because of an unrelated jobId change.
    const prefix = (id: string) => id.replace(/-[0-9a-f]{12}$/, "");
    expect(prefix(firstJobId)).toBe(prefix(secondJobId));
  });

  it("two same-day enqueues with the SAME videoIds produce the SAME jobId (duplicate/retry still dedupes)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "creatorC",
      platform: "TIKTOK",
      username: "c",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v-same")]);
    await refreshPublicCreator("creatorC");
    const firstJobId = jobIdFromCall(0);

    // Same creator, same "new" row id (findManyVideos still reports nothing
    // known, so v-same is treated as new again) -> identical content.
    findUniqueMock.mockResolvedValueOnce({
      id: "creatorC",
      platform: "TIKTOK",
      username: "c",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v-same")]);
    await refreshPublicCreator("creatorC");
    const secondJobId = jobIdFromCall(1);

    expect(secondJobId).toBe(firstJobId);
  });

  it("the hash is order-independent — the same SET of videoIds in a different order still produces the same jobId", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "creatorD",
      platform: "TIKTOK",
      username: "d",
    });
    tiktokScrapeMock.mockResolvedValueOnce([
      tiktokVideo("v-x"),
      tiktokVideo("v-y"),
    ]);
    await refreshPublicCreator("creatorD");
    const firstJobId = jobIdFromCall(0);

    findUniqueMock.mockResolvedValueOnce({
      id: "creatorD",
      platform: "TIKTOK",
      username: "d",
    });
    tiktokScrapeMock.mockResolvedValueOnce([
      tiktokVideo("v-y"),
      tiktokVideo("v-x"),
    ]);
    await refreshPublicCreator("creatorD");
    const secondJobId = jobIdFromCall(1);

    expect(secondJobId).toBe(firstJobId);
  });
});
