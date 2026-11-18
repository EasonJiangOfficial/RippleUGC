/**
 * trend-ingest silent-zero watchdog (worker/trend-ingest.ts
 * `checkIngestFreshness`).
 *
 * Regression origin: niche trend ingestion produced ~nothing for weeks while
 * every health signal stayed green. `discoverTikTokByHashtag` swallows
 * provider failures and returns `[]`, and `ingestNiche` collects per-hashtag
 * failures into `result.errors` and RESOLVES — so `withWorkerAlerts`, which
 * only fires on a THROW, recorded a clean success on every tick and the alert
 * feed showed nothing at all. This watchdog is the only thing that turns
 * "produced zero rows" into a signal, so its decision table is pinned here.
 *
 * Freshness is read from TrendVideoMetric (the table lib/inspiration/ingest.ts
 * exclusively writes) rather than TrendVideo, so the admin seed tool — which
 * mints TrendVideo rows with no metric sample — cannot make a dead cron look
 * alive. That choice is asserted below too.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";

const mockFindFirst = vi.hoisted(() => vi.fn());
const mockAggregate = vi.hoisted(() => vi.fn());
const mockRecordAlert = vi.hoisted(() => vi.fn());
const mockResolveAlert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideoMetric: {
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      aggregate: (...a: unknown[]) => mockAggregate(...a),
    },
    niche: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: (...a: unknown[]) => mockResolveAlert(...a),
  }),
);

// The module constructs a BullMQ Worker and registers a repeatable job at
// import time; neither is under test here, so both are stubbed to no-ops.
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/queue", () => ({
  trendIngestQueue: {
    add: vi.fn().mockResolvedValue(undefined),
    getRepeatableJobs: vi.fn().mockResolvedValue([]),
    removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
}));
vi.mock("@/lib/inspiration/ingest", () => ({ ingestNiche: vi.fn() }));

import {
  checkIngestFreshness,
  trendIngestRepeatableRegistration,
} from "@/worker/trend-ingest";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

const HOUR = 60 * 60 * 1000;
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR);

/**
 * One corpus whose newest sample, on every platform, is `at`. `findFirst` is
 * the newest-row read and honours the `capturedAt >= cutoff` bound the
 * per-platform read carries; `aggregate` is that read's fallback.
 */
function newestSample(at: Date | null) {
  mockFindFirst.mockImplementation(
    async (args: { where?: { capturedAt?: { gte?: Date } } }) => {
      const cutoff = args?.where?.capturedAt?.gte;
      return at && (!cutoff || at >= cutoff) ? { capturedAt: at } : null;
    },
  );
  mockAggregate.mockResolvedValue({ _max: { capturedAt: at } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveAlert.mockResolvedValue(0);
  mockRecordAlert.mockResolvedValue(undefined);
});

describe("checkIngestFreshness", () => {
  it("stays silent when no metric sample has ever been written", async () => {
    // A brand-new environment has nothing to be stale relative to. Alerting
    // here would page on day one of every deployment.
    newestSample(null);

    await checkIngestFreshness(15);

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("resolves any open incident while ingestion is fresh", async () => {
    // Closing on recovery is load-bearing: recordAlert dedupes on the
    // (source, code) fingerprint, so without this a LATER stall would fold
    // into the stale row instead of reopening as a fresh incident.
    newestSample(hoursAgo(3));

    await checkIngestFreshness(15);

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockResolveAlert).toHaveBeenCalledWith({
      source: ALERT_SOURCES.TREND_INGEST,
      code: ALERT_CODES.TREND_INGEST_STALLED,
    });
  });

  it("files a WARN once the corpus is past the staleness threshold", async () => {
    newestSample(hoursAgo(60));

    await checkIngestFreshness(15);

    expect(mockResolveAlert).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const arg = mockRecordAlert.mock.calls[0][0];
    expect(arg.severity).toBe("WARN");
    expect(arg.source).toBe(ALERT_SOURCES.TREND_INGEST);
    expect(arg.code).toBe(ALERT_CODES.TREND_INGEST_STALLED);
    expect(arg.context).toMatchObject({ ageHours: 60, niches: 15 });
  });

  it("escalates to ERROR after a full week of nothing", async () => {
    // The reported incident was 17 straight days at zero.
    newestSample(hoursAgo(17 * 24));

    await checkIngestFreshness(15);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0].severity).toBe("ERROR");
  });

  it("measures TrendVideoMetric, so an admin TrendVideo seed cannot mask it", async () => {
    // POST /api/admin/inspiration/seed-trend-from-creators creates TrendVideo
    // rows with NO metric sample. Reading TrendVideo's own timestamps would
    // let a manual seed reset the clock on a dead cron.
    newestSample(hoursAgo(200));

    await checkIngestFreshness(15);

    // The newest row by capturedAt, with no filter: one row through
    // @@index([capturedAt]). `aggregate({ _max })` read all 47,694 rows for the
    // same answer (2026-11-16 audit), so the corpus-wide probe must not use it.
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: undefined,
      orderBy: { capturedAt: "desc" },
      select: { capturedAt: true },
    });
    expect(mockAggregate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("never propagates a probe failure into the fan-out", async () => {
    // A watchdog that can break the job it watches is worse than none.
    mockFindFirst.mockRejectedValue(new Error("db down"));

    await expect(checkIngestFreshness(15)).resolves.toBeUndefined();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing `@/worker/trend-ingest` starts its repeatable registration, which
 * console.logs when it settles. Unawaited, that log can land while vitest is
 * closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — ZERO failed tests and exit 1, which the push gate correctly refuses. It is
 * a race, so it surfaces on whichever importing file loses it; that is why
 * every importer gets this, not just the one that happened to fail. These two
 * files were MISSED by the first pass because they import via the `@/worker/…`
 * alias rather than a relative path, and the fix scanned only relative imports.
 *
 * Not a sleep: the promise IS the work, so awaiting it is deterministic.
 */
beforeAll(async () => {
  await trendIngestRepeatableRegistration;
});
