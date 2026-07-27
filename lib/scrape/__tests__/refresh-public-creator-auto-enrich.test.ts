/**
 * refreshPublicCreator — automatic enrichment after the scrape write.
 *
 * This path ALREADY enqueued; what this suite pins is the behaviour the
 * automatic-enrichment work is responsible for and that nothing asserted
 * before:
 *   - re-scraping videos we already hold enqueues NOTHING (idempotency);
 *   - the phase-1 fast fields (`hook`, `format`) are written in the same
 *     statement as the row, and ONLY on the create branch;
 *   - a Redis outage that makes the enqueue HANG cannot stall the scrape
 *     (the producer connection leaves ioredis's offline queue enabled, so a
 *     bare `add()` never rejects — it just never settles).
 *
 * The jobId SHAPE is covered by refresh-public-creator-jobid-hash.test.ts and
 * is deliberately unchanged by the refactor onto the shared enqueue helper.
 *
 * ORDERING PROOF: revert the `fastFields(...)` spread in the create branch and
 * the fast-path tests fail (hook/format undefined); revert the shared helper
 * back to a bare `await popularCreatorEnrichQueue.add(...)` and the hang test
 * fails (it never resolves and times out). Both confirmed red first.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
const upsertVideo = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: { findUnique: findUniqueMock, update: updateMock },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
    },
    connectedAccount: { findFirst: vi.fn(async () => null) },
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
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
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
  vi.fn(async () => ({ id: "job" })),
);
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: enrichQueueAddMock },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";

function tiktokVideo(id: string, caption = "grwm for leg day") {
  return {
    platformVideoId: id,
    caption,
    thumbnailUrl: `https://t/${id}.jpg`,
    mediaUrl: "https://t/clip.mp4",
    postUrl: `https://tiktok.com/@u/video/${id}`,
    viewCount: 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
  };
}

/** create branch of the Nth publicCreatorVideo.upsert call. */
function createBranch(n = 0): Record<string, unknown> {
  return upsertVideo.mock.calls[n][0].create as Record<string, unknown>;
}

beforeEach(() => {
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
  enrichQueueAddMock.mockResolvedValue({ id: "job" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("refreshPublicCreator — enqueue idempotency", () => {
  it("enqueues once for a scrape that discovered new videos", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);

    await refreshPublicCreator("c1");

    expect(enrichQueueAddMock).toHaveBeenCalledTimes(1);
  });

  it("enqueues NOTHING when a re-scrape found only videos we already hold", async () => {
    // The row is upserted (counts refresh) but it is not NEW, so there is
    // nothing to enrich — re-scraping must not re-queue work already done.
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    findManyVideos.mockResolvedValueOnce([{ platformVideoId: "v1" }]);
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);

    await refreshPublicCreator("c1");

    expect(upsertVideo).toHaveBeenCalledTimes(1);
    expect(enrichQueueAddMock).not.toHaveBeenCalled();
  });

  it("enqueues NOTHING for a YOUTUBE creator — the platform guard short-circuits before any scrape", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "mkbhd",
    });

    await refreshPublicCreator("c-yt");

    expect(enrichQueueAddMock).not.toHaveBeenCalled();
  });

  it("keeps the scrape successful when the enqueue HANGS (Redis unreachable)", async () => {
    vi.useFakeTimers();
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);
    // ioredis's offline queue keeps `add()` PENDING through an outage rather
    // than rejecting. Un-timed-out, this would stall the whole rotation loop.
    enrichQueueAddMock.mockImplementationOnce(() => new Promise(() => {}));

    const pending = refreshPublicCreator("c1");
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await pending;

    expect(res.error).toBeUndefined();
    expect(res.videosFound).toBe(1);
  });

  it("keeps the scrape successful when the enqueue REJECTS", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);
    enrichQueueAddMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const res = await refreshPublicCreator("c1");

    expect(res.error).toBeUndefined();
    expect(res.videosFound).toBe(1);
  });
});

describe("refreshPublicCreator — phase-1 fast fields", () => {
  it("writes hook + format in the same statement as the row", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    tiktokScrapeMock.mockResolvedValueOnce([
      tiktokVideo("v1", "storytime about my worst gym session"),
    ]);

    await refreshPublicCreator("c1");

    expect(createBranch().hook).toBe("storytime about my worst gym session");
    expect(createBranch().format).toBe("Storytime");
  });

  it("does NOT stamp enrichedAt — the row stays claimable for transcript + embedding", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);

    await refreshPublicCreator("c1");

    expect(createBranch()).not.toHaveProperty("enrichedAt");
  });

  it("does NOT write hook/format on the UPDATE branch — a re-scrape must not clobber a transcript-derived hook", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c1",
      platform: "TIKTOK",
      username: "u",
    });
    tiktokScrapeMock.mockResolvedValueOnce([tiktokVideo("v1")]);

    await refreshPublicCreator("c1");

    const update = upsertVideo.mock.calls[0][0].update as Record<
      string,
      unknown
    >;
    expect(update).not.toHaveProperty("hook");
    expect(update).not.toHaveProperty("format");
  });
});
