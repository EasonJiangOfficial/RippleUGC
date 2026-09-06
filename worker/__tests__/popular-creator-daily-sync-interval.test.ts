/**
 * SYNC_INTERVAL_MS default/override behavior for the popular-creator daily
 * sync worker's repeatable-job registration.
 *
 * Owner decision (2026-07-11): the daily script-drop pipeline needs
 * popular-creator metadata refreshed daily, so the default cadence moved
 * from ~3 days back to 24h (worker/popular-creator-daily-sync.ts). These
 * tests pin that default and confirm the env override + malformed-env
 * fallback still behave as documented.
 *
 * SYNC_INTERVAL_MS is a module-level `const` computed once at import time,
 * so each scenario needs its own fresh module instance: set the env var,
 * `vi.resetModules()`, then dynamically re-import the worker. We assert via
 * the same seam popular-creator-daily-sync-budget.test.ts uses — the
 * `repeat.every` argument passed to the (mocked) BullMQ queue's `add()` call
 * during the module's repeatable-registration IIFE.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
    add: vi.fn(async () => ({ id: "j1" })),
  },
  upsertBatchMock: vi.fn<(arg: unknown) => Promise<undefined>>(
    async () => undefined,
  ),
}));

// BullMQ worker registration is an import side effect — stub it out.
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
// The boot registration now runs under a Redis cron lock so two replicas
// cannot remove-then-add concurrently (a replica dying mid-swap used to leave
// the queue with ZERO repeatables). No Redis here — run the body inline.
vi.mock("@/lib/cron-lock", () => ({
  withCronLock: async (
    _name: string,
    _ttlMs: number,
    fn: () => Promise<unknown>,
  ) => ({ ran: true, result: await fn() }),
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

const ORIGINAL_ENV = process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS;

beforeEach(() => {
  vi.clearAllMocks();
  dailySyncQueueMock.getRepeatableJobs.mockResolvedValue([]);
  dailySyncQueueMock.removeRepeatableByKey.mockResolvedValue(undefined);
  dailySyncQueueMock.add.mockResolvedValue({ id: "tick" });
});

afterEach(() => {
  if (ORIGINAL_ENV === undefined) {
    delete process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS;
  } else {
    process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS = ORIGINAL_ENV;
  }
  vi.resetModules();
});

/** Import a fresh instance of the worker module and let its async
 * repeatable-registration IIFE settle before returning. */
async function loadWorkerModule(): Promise<void> {
  vi.resetModules();
  await import("../popular-creator-daily-sync");
  // The registration IIFE does two awaited queue calls before `add()` — flush
  // microtasks so it has run by the time we inspect the mock.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("popular-creator daily sync — SYNC_INTERVAL_MS registration", () => {
  it("defaults to 24h (86,400,000ms) when the env var is unset", async () => {
    delete process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS;

    await loadWorkerModule();

    expect(dailySyncQueueMock.add).toHaveBeenCalledWith(
      "daily-tick",
      {},
      expect.objectContaining({ repeat: { every: 86_400_000 } }),
    );
  });

  it("honors POPULAR_CREATOR_SYNC_INTERVAL_MS when set to a valid number", async () => {
    process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS = "3600000"; // 1h override

    await loadWorkerModule();

    expect(dailySyncQueueMock.add).toHaveBeenCalledWith(
      "daily-tick",
      {},
      expect.objectContaining({ repeat: { every: 3_600_000 } }),
    );
  });

  it("falls back to the 24h default when the env var is non-numeric", async () => {
    process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS = "not-a-number";

    await loadWorkerModule();

    expect(dailySyncQueueMock.add).toHaveBeenCalledWith(
      "daily-tick",
      {},
      expect.objectContaining({ repeat: { every: 86_400_000 } }),
    );
  });

  it("falls back to the 24h default when the env var is an empty string", async () => {
    process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS = "";

    await loadWorkerModule();

    expect(dailySyncQueueMock.add).toHaveBeenCalledWith(
      "daily-tick",
      {},
      expect.objectContaining({ repeat: { every: 86_400_000 } }),
    );
  });
});
