/**
 * Budget-exhaustion behavior of the popular-creator daily sync tick.
 *
 * Unlike popular-creator-daily-sync.test.ts (which replicates the loop in a
 * driver), these tests import the REAL `runDailySync` — the BullMQ surface is
 * mocked at the module boundary — because the behavior under test lives in
 * the worker's own catch block:
 *
 *   - a Looter2BudgetExhaustedError from syncCreator STOPS the tick (no
 *     per-remaining-creator gate hammering),
 *   - the deferral count is logged + returned (`deferred`),
 *   - it is NOT counted as a creator error and writes NO scrapeError,
 *   - videos collected BEFORE the stop are still enqueued for enrichment,
 *   - the typed error short-circuits scrapeInstagramForSync immediately
 *     (there is no fallback strategy to skip anymore).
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

// Imports AFTER mocks. looter2-budget is intentionally REAL — the worker and
// lib/popular-creator-sync must agree on the same error class identity.
import { runDailySync,
  popularCreatorDailySyncRepeatableRegistration,
} from "../popular-creator-daily-sync";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";

function creator(id: string, username: string) {
  return {
    id,
    platform: "INSTAGRAM" as const,
    username,
    isPopular: true,
    lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    // syncCreator's coverage guard (popular OR campaign-linked) selects this
    // field; these fixtures are all isPopular=true so an empty relation is
    // inert here — see popular-creator-daily-sync-selection.test.ts for the
    // linked-only-creator coverage.
    refreshTargets: [] as Array<{ campaignLinks: Array<{ id: string }> }>,
  };
}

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
  // Subsequent sync (already-ingested) so the budget tests stay on the normal
  // 7-day path. Age-out queries default to inert (no stale rows, no retire).
  prismaMock.publicCreatorVideo.count.mockResolvedValue(40); // backfilled (>= INSPIRATION_BACKFILL_TARGET)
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
  delete process.env.RAPIDAPI_KEY;
});

describe("runDailySync — looter2 budget exhaustion", () => {
  it("stops the tick mid-loop, defers the rest, and still enqueues earlier finds", async () => {
    const c1 = creator("c1", "alice");
    const c2 = creator("c2", "bob");
    const c3 = creator("c3", "carol");
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([c1, c2, c3]);

    // c1 → healthy sync with 1 new video.
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c1);
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    // c2 → the gate reports the bulk budget as spent.
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c2);
    igScrapeMock.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 360, 450),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
    const tick = runDailySync();
    await vi.advanceTimersByTimeAsync(10_000); // covers the 2s inter-creator pace
    const result = await tick;
    vi.useRealTimers();

    expect(result).toEqual({
      creatorsSynced: 1,
      newVideos: 1,
      updatedVideos: 0,
      retiredVideos: 0,
      errors: 0, // budget deferral is NOT a creator error
      deferred: 2, // c2 (blocked) + c3 (never attempted)
      // Reconcile is best-effort against this test's prisma mock (no
      // `connectedAccount` surface) — it throws internally, is caught, and
      // contributes 0 either way.
      reconciledCreated: 0,
      // Added 2026-07-26 — the DB-only popularity reconcile's promotion count.
      // 0 here: this suite's prisma mock has no publicCreatorVideo.groupBy, so
      // the reconcile throws and is swallowed by the tick's best-effort
      // try/catch, which is itself the behaviour under test (a reconcile
      // hiccup must never block the scrape tick).
      autoPromoted: 0,
    });

    // The loop stopped: c3's syncCreator never ran.
    expect(prismaMock.publicCreator.findUnique).toHaveBeenCalledTimes(2);
    expect(igScrapeMock).toHaveBeenCalledTimes(2);

    // No scrapeError written for the budget-blocked creator.
    const c2ErrorWrites = prismaMock.publicCreator.update.mock.calls.filter(
      (call) =>
        (call[0] as { where: { id: string }; data: Record<string, unknown> })
          .where.id === "c2",
    );
    expect(c2ErrorWrites).toHaveLength(0);

    // Deferral is logged for the operator.
    expect(
      warnSpy.mock.calls.some(
        (args) =>
          typeof args[0] === "string" &&
          args[0].includes("2 creator(s) deferred"),
      ),
    ).toBe(true);
    warnSpy.mockRestore();

    // c1's pre-stop find still flows into same-day enrichment.
    expect(upsertBatchMock).toHaveBeenCalledWith(["row-v1"]);
    expect(enrichQueueMock.add).toHaveBeenCalledTimes(1);
    expect(enrichQueueMock.add).toHaveBeenCalledWith(
      "daily-sync-enrich",
      { videoIds: ["row-v1"] },
      expect.anything(),
    );
  });

  it("defers ALL creators when the first one trips the gate (no enrich enqueue)", async () => {
    const c1 = creator("c1", "alice");
    const c2 = creator("c2", "bob");
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([c1, c2]);

    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(c1);
    igScrapeMock.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 412, 450),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await runDailySync(); // breaks on i=0 → no pacing timer
    warnSpy.mockRestore();

    expect(result).toEqual({
      creatorsSynced: 0,
      newVideos: 0,
      updatedVideos: 0,
      retiredVideos: 0,
      errors: 0,
      deferred: 2,
      reconciledCreated: 0,
      // Added 2026-07-26 — the DB-only popularity reconcile's promotion count.
      // 0 here: this suite's prisma mock has no publicCreatorVideo.groupBy, so
      // the reconcile throws and is swallowed by the tick's best-effort
      // try/catch, which is itself the behaviour under test (a reconcile
      // hiccup must never block the scrape tick).
      autoPromoted: 0,
    });
    expect(enrichQueueMock.add).not.toHaveBeenCalled();
    expect(upsertBatchMock).not.toHaveBeenCalled();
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
