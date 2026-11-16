/**
 * trend-ingest PER-PLATFORM silent-zero watchdog
 * (worker/trend-ingest.ts `checkPlatformFreshness`).
 *
 * The corpus-wide probe (`checkIngestFreshness`, pinned in
 * ./trend-ingest-freshness.test.ts) reads ONE number — the newest sample
 * anywhere in TrendVideoMetric — so the freshest platform speaks for all of
 * them. Since #1096 restored TikTok discovery, that number is refreshed hourly
 * by TikTok alone, and a second platform returning zero on every tick forever is
 * completely invisible. Production measurement, 2026-07-26: TIKTOK last sample
 * 0.7h old, INSTAGRAM 1,924 TrendVideo rows and ZERO metric samples ever, global
 * watchdog green.
 *
 * The two silences below are as load-bearing as the alert. A per-platform alert
 * that also fires during a total outage is the same incident three times, and
 * one that fires forever for a platform whose discovery is deliberately unwired
 * (Instagram — see lib/scrape/hashtag-discovery.ts's probe evidence) is noise
 * nobody can action, which is how alert feeds get ignored.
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
  checkPlatformFreshness,
  trendIngestRepeatableRegistration,
} from "@/worker/trend-ingest";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing `@/worker/trend-ingest` starts its repeatable registration, which
 * console.logs when it settles. Nothing used to await it, so on a slow or
 * loaded box that log landed while vitest was closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — the "#745 class" CLAUDE.md names: ZERO failed tests and exit 1. The
 * post-merge canary calls that `teardown` and does not page, but the push gate
 * decides on the real child exit code, so a push was REFUSED on a run where
 * `Tests 42848 passed | 0 failed`. This file was named as the origin in both
 * runs that hit it.
 *
 * Awaiting the handle makes the log land HERE, inside a live worker, instead of
 * during teardown. It is not a sleep and not a retry: the promise is the actual
 * work, so this is deterministic rather than a timing guess.
 */
beforeAll(async () => {
  await trendIngestRepeatableRegistration;
});

const HOUR = 60 * 60 * 1000;
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR);

/**
 * Answer each per-platform aggregate from `byPlatform`, keyed off the relation
 * filter the call carries. A `null` value means "this platform has never written
 * a sample" — which is exactly Instagram's real production state.
 */
type SampleArgs = {
  where?: { capturedAt?: { gte?: Date }; trendVideo?: { platform?: string } };
};

function stubPlatformSamples(byPlatform: Record<string, Date | null>) {
  const newestFor = (platform?: string): Date | null => {
    if (platform) return byPlatform[platform] ?? null;
    // The corpus-wide call: newest sample anywhere.
    const dates = Object.values(byPlatform).filter((d): d is Date => d !== null);
    return dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null;
  };
  // The newest-row read. It honours the `capturedAt >= cutoff` bound the
  // per-platform read carries, as Postgres would.
  mockFindFirst.mockImplementation(async (args: SampleArgs) => {
    const at = newestFor(args?.where?.trendVideo?.platform);
    const cutoff = args?.where?.capturedAt?.gte;
    return at && (!cutoff || at >= cutoff) ? { capturedAt: at } : null;
  });
  // The exact-time fallback for a platform with nothing inside the window.
  mockAggregate.mockImplementation(async (args: SampleArgs) => ({
    _max: { capturedAt: newestFor(args?.where?.trendVideo?.platform) },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveAlert.mockResolvedValue(0);
  mockRecordAlert.mockResolvedValue(undefined);
});

describe("checkPlatformFreshness", () => {
  it("alerts on the platform a fresh corpus is hiding, and names it", async () => {
    // The masking case: TikTok healthy, Instagram silent for weeks. The global
    // watchdog reports a perfectly fresh pipeline.
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: hoursAgo(21 * 24) });

    await checkPlatformFreshness();

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const arg = mockRecordAlert.mock.calls[0][0];
    expect(arg.code).toBe(ALERT_CODES.TREND_INGEST_PLATFORM_STALLED);
    expect(arg.source).toBe(ALERT_SOURCES.TREND_INGEST);
    expect(arg.severity).toBe("ERROR"); // 21 days is well past the 7d escalation
    expect(arg.entityType).toBe("platform");
    expect(arg.entityId).toBe("INSTAGRAM");
    expect(arg.context).toMatchObject({ platform: "INSTAGRAM" });
    expect(String(arg.message)).toContain("INSTAGRAM");
  });

  it("stays SILENT for a platform that has never ingested at all", async () => {
    // Instagram's actual production state: 1,924 TrendVideo rows, zero metric
    // samples, discovery deliberately unwired because every IG surface this repo
    // pays for returns photos. That is a documented absence, not a regression —
    // an hourly alert on it forever would train people to ignore the feed.
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: null });

    await checkPlatformFreshness();

    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("arms itself with no code change once a previously-dead platform starts writing", async () => {
    // The other half of the silence above: the moment IG discovery IS restored
    // and writes samples, a later silent drop to zero becomes an alert.
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: hoursAgo(60) });

    await checkPlatformFreshness();

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0].entityId).toBe("INSTAGRAM");
    expect(mockRecordAlert.mock.calls[0][0].severity).toBe("WARN");
  });

  it("closes each platform's own incident independently when it recovers", async () => {
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: hoursAgo(2) });

    await checkPlatformFreshness();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    // Entity-scoped both ways — recordAlert folds entityType/entityId into the
    // fingerprint, so a resolve that omitted them would close nothing.
    for (const platform of ["TIKTOK", "INSTAGRAM"]) {
      expect(mockResolveAlert).toHaveBeenCalledWith({
        source: ALERT_SOURCES.TREND_INGEST,
        code: ALERT_CODES.TREND_INGEST_PLATFORM_STALLED,
        entityType: "platform",
        entityId: platform,
      });
    }
  });

  it("keeps checking the other platforms when one probe throws", async () => {
    stubPlatformSamples({ TIKTOK: hoursAgo(60), INSTAGRAM: hoursAgo(60) });
    const answer = mockFindFirst.getMockImplementation()!;
    mockFindFirst.mockImplementation(async (args: SampleArgs) => {
      if (args?.where?.trendVideo?.platform === "TIKTOK") throw new Error("db down");
      return answer(args);
    });

    await expect(checkPlatformFreshness()).resolves.toBeUndefined();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0].entityId).toBe("INSTAGRAM");
  });
});

describe("checkIngestFreshness delegates to the per-platform arm", () => {
  it("runs the per-platform check exactly when the corpus looks FRESH", async () => {
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: hoursAgo(21 * 24) });

    await checkIngestFreshness(15);

    // The corpus-wide alert stays quiet (TikTok is 1h old) — which is the whole
    // problem — and the per-platform one names the dead leg.
    const codes = mockRecordAlert.mock.calls.map((c) => c[0].code);
    expect(codes).toEqual([ALERT_CODES.TREND_INGEST_PLATFORM_STALLED]);
  });

  it("does NOT duplicate a total stall into per-platform alerts", async () => {
    // Everything is dead. That is ONE incident (TREND_INGEST_STALLED), not one
    // per platform.
    stubPlatformSamples({ TIKTOK: hoursAgo(200), INSTAGRAM: hoursAgo(200) });

    await checkIngestFreshness(15);

    const codes = mockRecordAlert.mock.calls.map((c) => c[0].code);
    expect(codes).toEqual([ALERT_CODES.TREND_INGEST_STALLED]);
  });

  it("does not run the per-platform check when nothing has ever been ingested", async () => {
    stubPlatformSamples({ TIKTOK: null, INSTAGRAM: null });

    await checkIngestFreshness(15);

    expect(mockRecordAlert).not.toHaveBeenCalled();
    // Only the corpus-wide probe was issued — no per-platform queries at all.
    expect(mockFindFirst).toHaveBeenCalledTimes(1);
    expect(mockAggregate).not.toHaveBeenCalled();
  });
});

/**
 * How the newest sample is READ (2026-11-16 audit, finding S4). The decisions
 * above must not change; the cost must. A fresh platform is answered by one
 * bounded read through @@index([capturedAt]); only a platform with nothing in
 * the WARN window pays for the scan that gives the exact time.
 */
describe("checkPlatformFreshness reads the newest sample through the index", () => {
  it("a fresh platform costs one bounded newest-row read and no aggregate", async () => {
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: hoursAgo(2) });
    const before = Date.now();

    await checkPlatformFreshness();

    expect(mockAggregate).not.toHaveBeenCalled();
    expect(mockFindFirst).toHaveBeenCalledTimes(2);
    for (const [args] of mockFindFirst.mock.calls as [SampleArgs & { orderBy: unknown; select: unknown }][]) {
      expect(args.orderBy).toEqual({ capturedAt: "desc" });
      expect(args.select).toEqual({ capturedAt: true });
      // Bounded to the 48h WARN window, so a long silence is never walked.
      const cutoff = args.where!.capturedAt!.gte!.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 48 * HOUR);
      expect(cutoff).toBeLessThanOrEqual(Date.now() - 48 * HOUR);
    }
    expect(mockFindFirst.mock.calls.map(([a]) => (a as SampleArgs).where!.trendVideo!.platform)).toEqual([
      "TIKTOK",
      "INSTAGRAM",
    ]);
  });

  it("a stale platform still reports its exact last sample, from the fallback", async () => {
    const last = hoursAgo(60);
    stubPlatformSamples({ TIKTOK: hoursAgo(1), INSTAGRAM: last });

    await checkPlatformFreshness();

    // Only the stale platform pays for the aggregate.
    expect(mockAggregate).toHaveBeenCalledTimes(1);
    expect(mockAggregate).toHaveBeenCalledWith({
      _max: { capturedAt: true },
      where: { trendVideo: { platform: "INSTAGRAM" } },
    });
    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.entityId).toBe("INSTAGRAM");
    expect(alert.context).toMatchObject({ lastIngestAt: last.toISOString(), ageHours: 60 });
  });
});
