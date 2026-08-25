/**
 * Integration-level proof for FIX 4 (inspiration-scrape-retry branch):
 * `runRefreshOrchestratorTick` wiring for inspiration-refresh's same-day
 * ERROR-RETRY catch-up (lib/inspiration-error-retry.ts).
 *
 * THE BUG this reproduces + proves fixed: the unified orchestrator tick
 * shares ONE heartbeat (`refresh-orchestrator`) between auto-refresh-views
 * and inspiration-refresh. Before this fix, an errored inspiration-refresh
 * attempt still stamped that SHARED heartbeat's `lastRunAt` to today, so
 * `shouldRunAutoRefresh`'s "already ran today (ok OR error)" gate silently
 * blocked every LATER same-day tick — including a fresh attempt at
 * inspiration-refresh — until tomorrow, even though the failure was
 * transient and would have healed on the very next hourly tick.
 *
 * auto-refresh-views is deliberately left DISABLED in every scenario here so
 * these tests exercise inspiration-refresh's wiring in isolation without
 * needing to stub the all-user sync's own prisma surface — its unchanged
 * "no same-day retry on error" behavior is covered by
 * __tests__/lib/auto-refresh-schedule.test.ts and
 * __tests__/lib/refresh-orchestrator.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SiteSettings } from "@prisma/client";
import type { ServiceHeartbeat } from "@/lib/worker-heartbeat";

interface MinimalPublicCreator {
  id: string;
  username: string;
  platform: string;
}

const { cronLockMock, heartbeatMock, prismaMock, queueMock, alertMock, siteSettingsMock } =
  vi.hoisted(() => ({
    cronLockMock: {
      withCronLock: vi.fn(
        async (_name: string, _ttl: number, fn: () => Promise<unknown>) => ({
          ran: true,
          result: await fn(),
        }),
      ),
    },
    heartbeatMock: {
      readHeartbeat: vi.fn<
        (service: string) => Promise<ServiceHeartbeat | null>
      >(async () => null),
      writeHeartbeat: vi.fn<
        (hb: ServiceHeartbeat) => Promise<void>
      >(async () => undefined),
    },
    prismaMock: {
      publicCreator: {
        findMany: vi.fn<() => Promise<MinimalPublicCreator[]>>(async () => []),
        count: vi.fn<() => Promise<number>>(async () => 0),
      },
      user: { findMany: vi.fn<() => Promise<unknown[]>>(async () => []) },
    },
    queueMock: {
      scrapeQueue: { add: vi.fn(async () => ({ id: "job-1" })) },
    },
    alertMock: {
      recordAlert: vi.fn<
        (alert: {
          severity: string;
          source: string;
          code: string;
          message: string;
          context?: Record<string, unknown>;
          error?: unknown;
        }) => Promise<void>
      >(async () => undefined),
    },
    siteSettingsMock: {
      getSiteSettings: vi.fn<(opts?: unknown) => Promise<SiteSettings>>(),
    },
  }));

vi.mock("@/lib/cron-lock", () => ({
  withCronLock: (...a: Parameters<typeof cronLockMock.withCronLock>) =>
    cronLockMock.withCronLock(...a),
}));
vi.mock("@/lib/worker-heartbeat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/worker-heartbeat")>();
  return {
    ...actual,
    readHeartbeat: (...a: Parameters<typeof heartbeatMock.readHeartbeat>) =>
      heartbeatMock.readHeartbeat(...a),
    writeHeartbeat: (...a: Parameters<typeof heartbeatMock.writeHeartbeat>) =>
      heartbeatMock.writeHeartbeat(...a),
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => queueMock);
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: Parameters<typeof alertMock.recordAlert>) => alertMock.recordAlert(...a),
    resolveAlert: vi.fn().mockResolvedValue(0),
  }),
);
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (opts?: unknown) => siteSettingsMock.getSiteSettings(opts),
  SITE_SETTINGS_JOB_RETRIES: 3,
  SITE_SETTINGS_JOB_RETRY_DELAY_MS: 0,
}));

import { runRefreshOrchestratorTick } from "../refresh-orchestrator-tick";

function settings(overrides: Partial<SiteSettings> = {}): SiteSettings {
  return {
    inspirationAutoRefresh: true,
    inspirationRefreshHour: 6,
    inspirationMaxScrapePerRun: 50,
    autoRefreshEnabled: false, // isolate inspiration-refresh wiring (see file docstring)
    autoRefreshHour: 6,
    refreshOrchestratorHour: null,
    viewFreezeDays: 30,
    ...overrides,
  } as SiteSettings;
}

/** Find every writeHeartbeat({service: "inspiration-scraper", ...}) call. */
function inspirationHeartbeatWrites(): ServiceHeartbeat[] {
  return heartbeatMock.writeHeartbeat.mock.calls
    .map((c) => c[0])
    .filter((hb) => hb.service === "inspiration-scraper");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  cronLockMock.withCronLock.mockImplementation(
    async (_name: string, _ttl: number, fn: () => Promise<unknown>) => ({
      ran: true,
      result: await fn(),
    }),
  );
  heartbeatMock.writeHeartbeat.mockResolvedValue(undefined);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.count.mockResolvedValue(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runRefreshOrchestratorTick — inspiration same-day ERROR-RETRY (FIX 4)", () => {
  it("THE BUG, reproduced then fixed: an errored morning run is retried on a LATER same-day tick, not blocked until tomorrow", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue(settings());

    // ── Tick 1 — 06:00 UTC, the scheduled due run. Nothing has run today. ──
    vi.setSystemTime(new Date("2026-07-21T06:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) => {
      if (service === "refresh-orchestrator") return null;
      if (service === "inspiration-scraper") return null;
      return null;
    });
    // The enqueue itself fails this tick (e.g. a transient DB blip).
    prismaMock.publicCreator.findMany.mockRejectedValueOnce(new Error("DB blip"));

    await runRefreshOrchestratorTick();

    // The failure was recorded on inspiration-refresh's OWN heartbeat, not
    // silently lost — status error, first same-day attempt.
    const afterTick1 = inspirationHeartbeatWrites();
    expect(afterTick1).toHaveLength(1);
    expect(afterTick1[0]).toMatchObject({ status: "error", errorRetryCount: 1 });
    // The shared orchestrator heartbeat is ALSO stamped today (this is the
    // exact mechanism that used to permanently block inspiration too).
    expect(heartbeatMock.writeHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ service: "refresh-orchestrator", status: "error" }),
    );
    // No creators were queued — the enqueue itself threw.
    expect(queueMock.scrapeQueue.add).not.toHaveBeenCalled();

    // Isolate tick 2's assertions from tick 1's calls.
    heartbeatMock.writeHeartbeat.mockClear();
    queueMock.scrapeQueue.add.mockClear();

    // ── Tick 2 — 07:00 UTC, one hour later. The shared gate alone would say
    // "already ran today" (THE BUG). This proves it retries anyway. ──
    vi.setSystemTime(new Date("2026-07-21T07:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) => {
      if (service === "refresh-orchestrator") {
        return {
          service: "refresh-orchestrator",
          status: "error",
          lastRunAt: "2026-07-21T06:00:05.000Z",
        };
      }
      if (service === "inspiration-scraper") {
        return {
          service: "inspiration-scraper",
          status: "error",
          lastRunAt: "2026-07-21T06:00:05.000Z",
          errorRetryCount: 1,
        };
      }
      return null;
    });
    // This time the enqueue succeeds — the transient failure healed.
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      { id: "pc-1", username: "creator1", platform: "INSTAGRAM" },
    ]);

    await runRefreshOrchestratorTick();

    // THE FIX: inspiration-refresh actually ran again — the shared gate
    // being "already ran today" did NOT block it.
    expect(queueMock.scrapeQueue.add).toHaveBeenCalledTimes(1);
    const afterTick2 = inspirationHeartbeatWrites();
    expect(afterTick2).toHaveLength(1);
    expect(afterTick2[0]).toMatchObject({ status: "ok", errorRetryCount: 0 });
  });

  it("does NOT retry once inspiration-refresh already SUCCEEDED today (no double-run)", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue(settings());
    vi.setSystemTime(new Date("2026-07-21T09:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) => {
      if (service === "refresh-orchestrator") {
        return {
          service: "refresh-orchestrator",
          status: "ok",
          lastRunAt: "2026-07-21T06:00:05.000Z",
        };
      }
      if (service === "inspiration-scraper") {
        return {
          service: "inspiration-scraper",
          status: "ok",
          lastRunAt: "2026-07-21T06:00:05.000Z",
          errorRetryCount: 0,
        };
      }
      return null;
    });

    await runRefreshOrchestratorTick();

    expect(queueMock.scrapeQueue.add).not.toHaveBeenCalled();
    expect(inspirationHeartbeatWrites()).toHaveLength(0);
  });

  it("stops retrying once INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS is reached and fires a repeated-failure alert exactly once", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue(settings());
    vi.setSystemTime(new Date("2026-07-21T12:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) => {
      if (service === "refresh-orchestrator") {
        return {
          service: "refresh-orchestrator",
          status: "error",
          lastRunAt: "2026-07-21T06:00:05.000Z",
        };
      }
      if (service === "inspiration-scraper") {
        return {
          service: "inspiration-scraper",
          status: "error",
          lastRunAt: "2026-07-21T11:00:05.000Z",
          errorRetryCount: 3, // already at the cap
        };
      }
      return null;
    });

    await runRefreshOrchestratorTick();

    // Exhausted — no further attempt, no heartbeat write, no new alert (the
    // exhaustion alert already fired on the tick that CROSSED the cap).
    expect(queueMock.scrapeQueue.add).not.toHaveBeenCalled();
    expect(inspirationHeartbeatWrites()).toHaveLength(0);
    expect(alertMock.recordAlert).not.toHaveBeenCalled();
  });

  it("fires INSPIRATION_REFRESH_RETRY_EXHAUSTED on the exact tick that crosses the cap", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue(settings());
    vi.setSystemTime(new Date("2026-07-21T11:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) => {
      if (service === "refresh-orchestrator") {
        return {
          service: "refresh-orchestrator",
          status: "error",
          lastRunAt: "2026-07-21T06:00:05.000Z",
        };
      }
      if (service === "inspiration-scraper") {
        return {
          service: "inspiration-scraper",
          status: "error",
          lastRunAt: "2026-07-21T10:00:05.000Z",
          errorRetryCount: 2, // one more failure crosses the cap (3)
        };
      }
      return null;
    });
    prismaMock.publicCreator.findMany.mockRejectedValueOnce(new Error("still down"));

    await runRefreshOrchestratorTick();

    const exhaustedAlert = alertMock.recordAlert.mock.calls.find(
      (c) => c[0].code === "INSPIRATION_REFRESH_RETRY_EXHAUSTED",
    );
    expect(exhaustedAlert).toBeDefined();
    expect(exhaustedAlert![0]).toMatchObject({
      severity: "WARN",
      context: expect.objectContaining({ attempts: 3 }),
    });
    const writes = inspirationHeartbeatWrites();
    expect(writes[0]).toMatchObject({ status: "error", errorRetryCount: 3 });
  });

  it("an inspiration-refresh failure does NOT prevent the orchestrator from writing its own heartbeat this tick (no un-caught throw)", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue(settings());
    vi.setSystemTime(new Date("2026-07-21T06:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockResolvedValue(null);
    prismaMock.publicCreator.findMany.mockRejectedValueOnce(new Error("boom"));

    await expect(runRefreshOrchestratorTick()).resolves.toBeUndefined();

    expect(heartbeatMock.writeHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ service: "refresh-orchestrator" }),
    );
  });
});
