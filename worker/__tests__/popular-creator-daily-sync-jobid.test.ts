/**
 * Tests for worker/popular-creator-daily-sync.ts's enrich-enqueue jobId —
 * PR-A item 7 (date-keyed job ids). Same import/mock pattern as
 * popular-creator-daily-sync-selection.test.ts: imports the REAL
 * `runDailySync` (BullMQ surface mocked at the module boundary) so a
 * revert of the actual jobId shape makes these assertions fail.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from "vitest";

const {
  prismaMock,
  igScrapeMock,
  tiktokScrapeMock,
  dailySyncQueueMock,
  enrichQueueMock,
  upsertBatchMock,
} = vi.hoisted(() => ({
  prismaMock: {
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
      aggregate: vi.fn(),
    },
    scheduledPost: {
      findMany: vi.fn(),
    },
  },
  igScrapeMock: vi.fn(),
  tiktokScrapeMock: vi.fn(),
  dailySyncQueueMock: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: vi.fn(async () => ({ id: "tick" })),
  },
  enrichQueueMock: {
    add: vi.fn<
      (
        name: string,
        data: unknown,
        opts: { jobId: string },
      ) => Promise<{ id: string }>
    >(async () => ({ id: "j1" })),
  },
  upsertBatchMock: vi.fn<(arg: unknown) => Promise<undefined>>(
    async () => undefined,
  ),
}));

vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/queue", () => ({
  popularCreatorDailySyncQueue: dailySyncQueueMock,
  popularCreatorEnrichQueue: enrichQueueMock,
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: (...args: unknown[]) => igScrapeMock(...args),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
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
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: (arg: unknown) => upsertBatchMock(arg),
}));

import { runDailySync,
  popularCreatorDailySyncRepeatableRegistration,
} from "../popular-creator-daily-sync";

function video(id: string) {
  return {
    platformVideoId: id,
    caption: `caption ${id}`,
    thumbnailUrl: `https://cdn/${id}.jpg`,
    mediaUrl: `https://cdn/${id}.mp4`,
    postUrl: `https://example.com/${id}`,
    viewCount: 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date(Date.now() - 60 * 60 * 1000),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreatorVideo.upsert.mockImplementation(
    async ({
      where,
    }: {
      where: {
        creatorId_platformVideoId: { creatorId: string; platformVideoId: string };
      };
    }) => ({ id: `row-${where.creatorId_platformVideoId.platformVideoId}` }),
  );
  prismaMock.publicCreator.update.mockResolvedValue({ id: "x" });
  prismaMock.publicCreatorVideo.count.mockResolvedValue(0);
  prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
    _max: { viewCount: 0 },
  });
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  process.env.RAPIDAPI_KEY = "test-key";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runDailySync — enrich-enqueue jobId is UTC-date-keyed (PR-A item 7)", () => {
  it("is stable across two syncs within the same UTC day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-12T04:00:00Z"));

    const creator1 = {
      id: "pop-1",
      platform: "INSTAGRAM" as const,
      username: "alice",
      isPopular: true,
      lastScrapedAt: new Date(0),
      refreshTargets: [],
    };
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator1]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator1);
    igScrapeMock.mockResolvedValueOnce([video("v1")]);

    await runDailySync();
    const firstJobId = enrichQueueMock.add.mock.calls[0][2].jobId;
    expect(firstJobId).toBe("daily-sync-enrich-2026-07-12");

    vi.setSystemTime(new Date("2026-07-12T20:00:00Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator1]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator1);
    igScrapeMock.mockResolvedValueOnce([video("v2")]);

    await runDailySync();
    const secondJobId = enrichQueueMock.add.mock.calls[1][2].jobId;
    expect(secondJobId).toBe(firstJobId);
  });

  it("differs across UTC days", async () => {
    vi.useFakeTimers();
    const creator1 = {
      id: "pop-1",
      platform: "INSTAGRAM" as const,
      username: "alice",
      isPopular: true,
      lastScrapedAt: new Date(0),
      refreshTargets: [],
    };

    vi.setSystemTime(new Date("2026-07-12T23:59:59Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator1]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator1);
    igScrapeMock.mockResolvedValueOnce([video("v3")]);
    await runDailySync();
    const day1 = enrichQueueMock.add.mock.calls[0][2].jobId;

    vi.setSystemTime(new Date("2026-07-13T00:00:01Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator1]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(creator1);
    igScrapeMock.mockResolvedValueOnce([video("v4")]);
    await runDailySync();
    const day2 = enrichQueueMock.add.mock.calls[1][2].jobId;

    expect(day1).not.toBe(day2);
    expect(day1).toBe("daily-sync-enrich-2026-07-12");
    expect(day2).toBe("daily-sync-enrich-2026-07-13");
  });
});

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing this worker module starts its repeatable registration, which
 * console.logs when it settles. Unawaited, that log can land while vitest is
 * closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — ZERO failed tests and exit 1, which the push gate correctly refuses. It is
 * a race, so it surfaces on whichever importing file loses it on a busy box;
 * that is why every importer gets this, not just the one that happened to fail.
 *
 * Not a sleep and not a retry: the promise IS the work, so awaiting it is
 * deterministic.
 */
beforeAll(async () => {
  await popularCreatorDailySyncRepeatableRegistration;
});
