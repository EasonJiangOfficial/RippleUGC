/**
 * Tests for the connected-account reconciler wiring in
 * worker/popular-creator-daily-sync.ts's runDailySync (owner ruling
 * 2026-07-23) — reuses the daily-sync's cadence: reconcile runs FIRST, on
 * every non-scoped tick, best-effort (never blocks the scrape tick that
 * follows it).
 *
 * The reconciler's own correctness (upsert/dedupe/niche/churn) is covered by
 * lib/inspiration/__tests__/connected-account-popular-sync.test.ts — this
 * file only tests the WIRING: is it called, when, and does its result
 * surface on runDailySync's return value.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";

const {
  prismaMock,
  reconcileMock,
  dailySyncQueueMock,
  enrichQueueMock,
  upsertBatchMock,
} = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: {
      findUnique: vi.fn(),
      findMany: vi.fn(async () => []),
      update: vi.fn(),
    },
    publicCreatorVideo: {
      count: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
      aggregate: vi.fn(),
    },
    scheduledPost: { findMany: vi.fn() },
  },
  reconcileMock: vi.fn(),
  dailySyncQueueMock: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: vi.fn(async () => ({ id: "tick" })),
  },
  enrichQueueMock: { add: vi.fn(async () => ({ id: "j1" })) },
  upsertBatchMock: vi.fn(async (_arg: unknown) => undefined),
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
vi.mock("@/lib/redis-connection", () => ({ getQueuePrefix: () => "bull-test", getWorkerConnection: () => ({}) }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: vi.fn(async () => []),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(async () => []),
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
vi.mock("@/lib/inspiration/connected-account-popular-sync", () => ({
  reconcileConnectedAccountsIntoPopularCreators: (...args: unknown[]) =>
    reconcileMock(...args),
}));

import { runDailySync,
  popularCreatorDailySyncRepeatableRegistration,
} from "../popular-creator-daily-sync";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  reconcileMock.mockResolvedValue({
    scannedAccounts: 0,
    created: 0,
    updated: 0,
    skippedAdminOwned: 0,
    churned: 0,
    nicheless: 0,
  });
});

describe("runDailySync — connected-account reconcile wiring", () => {
  it("runs the reconciler exactly once on a non-scoped tick, BEFORE the creator selection query", async () => {
    const callOrder: string[] = [];
    reconcileMock.mockImplementation(async () => {
      callOrder.push("reconcile");
      return {
        scannedAccounts: 5,
        created: 2,
        updated: 1,
        skippedAdminOwned: 0,
        churned: 0,
        nicheless: 0,
      };
    });
    prismaMock.publicCreator.findMany.mockImplementation(async () => {
      callOrder.push("selection");
      return [];
    });

    await runDailySync();

    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).toHaveBeenCalledWith();
    expect(callOrder).toEqual(["reconcile", "selection"]);
  });

  it("surfaces the reconciler's `created` count as reconciledCreated on the result", async () => {
    reconcileMock.mockResolvedValue({
      scannedAccounts: 10,
      created: 4,
      updated: 3,
      skippedAdminOwned: 1,
      churned: 0,
      nicheless: 2,
    });

    const result = await runDailySync();

    expect(result.reconciledCreated).toBe(4);
  });

  it("does NOT run the reconciler on a scoped (admin single-creator) tick", async () => {
    await runDailySync("some-creator-id");

    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it("is best-effort — a reconciler throw does not block the scrape tick", async () => {
    reconcileMock.mockRejectedValue(new Error("reconcile boom"));

    const result = await runDailySync();

    expect(result.reconciledCreated).toBe(0);
    // The tick still completed normally (no throw escaping runDailySync).
    expect(result.errors).toBe(0);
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
