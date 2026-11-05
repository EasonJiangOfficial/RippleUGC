import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
/**
 * Regression proof for the LANE SPLIT in worker/refresh-orchestrator-tick.ts.
 *
 * THE INCIDENT (production, 2026-07-26/27): the stray-creator rotation and the
 * all-user view sync shared ONE cron lock, ONE tick body and ONE heartbeat.
 * The view sync ran FIRST and took 2,946,427 ms (49 minutes), so:
 *   - the rotation could not enqueue anything for 49 minutes;
 *   - any throw from the view sync skipped the rotation ENTIRELY, while still
 *     stamping the shared heartbeat "ran today" — which suppressed the
 *     rotation for the rest of the UTC day;
 *   - all three heartbeats carried the same timestamp and the same
 *     `lastDurationMs`, so a stall could not be attributed to either lane.
 *
 * Every test below fails if the lanes are re-coupled in any of those ways.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
const deferAccountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh/account-retry", () => ({ deferFailedAccount: deferAccountMock }));
import type { SiteSettings } from "@prisma/client";
import type { ServiceHeartbeat } from "@/lib/worker-heartbeat";

interface MinimalPublicCreator {
  id: string;
  username: string;
  platform: string;
}

interface MinimalUser {
  id: string;
  connectedAccounts: {
    id: string;
    platform: string;
    username: string;
    campaignId?: string | null;
    provider?: string;
    accessToken?: string;
    refreshToken?: string | null;
    tokenExpiresAt?: Date | null;
  }[];
}

const {
  cronLockMock,
  tokenRefreshMock,
  heartbeatMock,
  prismaMock,
  queueMock,
  alertMock,
  siteSettingsMock,
  providersMock,
  matchingMock,
} = vi.hoisted(() => ({
  tokenRefreshMock: vi.fn(async (account: MinimalUser["connectedAccounts"][number]) => account),
  cronLockMock: {
    readDailyProgress: vi.fn(async (_name: string, _day: string) => new Set<string>()),
    addDailyProgress: vi.fn(async (_name: string, _day: string, _id: string) => undefined),
    isCronLockShuttingDown: vi.fn(() => false),
    withCronLock: vi.fn(
      async (_name: string, _ttl: number, fn: () => Promise<unknown>, _options?: { releaseOnShutdown?: boolean }) => ({
        ran: true,
        result: await fn(),
      }),
    ),
  },
  heartbeatMock: {
    readHeartbeat: vi.fn<(service: string) => Promise<ServiceHeartbeat | null>>(
      async () => null,
    ),
    writeHeartbeat: vi.fn<(hb: ServiceHeartbeat) => Promise<void>>(
      async () => undefined,
    ),
  },
  prismaMock: {
    publicCreator: {
      findMany: vi.fn<() => Promise<MinimalPublicCreator[]>>(async () => []),
      count: vi.fn<() => Promise<number>>(async () => 0),
    },
    user: {
      findMany: vi.fn<(args?: unknown) => Promise<MinimalUser[]>>(async () => []),
    },
  },
  queueMock: {
    scrapeQueue: { add: vi.fn(async () => ({ id: "job-1" })) },
  },
  alertMock: {
    recordAlert: vi.fn<(alert: Record<string, unknown>) => Promise<void>>(
      async () => undefined,
    ),
  },
  siteSettingsMock: {
    getSiteSettings: vi.fn<(opts?: unknown) => Promise<SiteSettings>>(),
  },
  providersMock: {
    syncPostsForAccount: vi.fn<
      () => Promise<{ synced: number; errors: number }>
    >(async () => ({ synced: 1, errors: 0 })),
  },
  matchingMock: {
    generateHashes: vi.fn(async () => undefined),
    matchByCaption: vi.fn(async () => undefined),
    linkFromScheduledPosts: vi.fn(async () => undefined),
  },
}));

vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: tokenRefreshMock }));
vi.mock("@/lib/cron-lock", () => ({
  readDailyProgress: cronLockMock.readDailyProgress,
  isCronLockShuttingDown: cronLockMock.isCronLockShuttingDown,
  addDailyProgress: cronLockMock.addDailyProgress,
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
    recordAlert: (...a: Parameters<typeof alertMock.recordAlert>) =>
      alertMock.recordAlert(...a),
    resolveAlert: vi.fn().mockResolvedValue(0),
  }),
);
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (opts?: unknown) => siteSettingsMock.getSiteSettings(opts),
  SITE_SETTINGS_JOB_RETRIES: 3,
  SITE_SETTINGS_JOB_RETRY_DELAY_MS: 0,
}));
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (...a: unknown[]) =>
    providersMock.syncPostsForAccount(...(a as [])),
}));
vi.mock("@/lib/matching/hash", () => ({
  generateHashes: (...a: unknown[]) => matchingMock.generateHashes(...(a as [])),
}));
vi.mock("@/lib/matching/caption-match", () => ({
  matchByCaption: (...a: unknown[]) => matchingMock.matchByCaption(...(a as [])),
}));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: (...a: unknown[]) =>
    matchingMock.linkFromScheduledPosts(...(a as [])),
}));

import {
  AUTO_REFRESH_VIEWS_DEADLINE_CEILING_MS,
  AUTO_REFRESH_VIEWS_DEADLINE_FLOOR_MS,
  AUTO_REFRESH_VIEWS_LOCK_NAME,
  AUTO_REFRESH_VIEWS_LOCK_TTL_MS,
  AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS,
  AUTO_REFRESH_VIEWS_MS_PER_USER,
  computeAutoRefreshViewsDeadlineMs,
  INSPIRATION_ROTATION_LOCK_NAME,
  INSPIRATION_ROTATION_LOCK_TTL_MS,
  rotateForDay,
  runAutoRefreshViewsTick,
  runInspirationRotationTick,
  runRefreshOrchestratorTick,
  worstCaseCoverageDays,
} from "../refresh-orchestrator-tick";

/**
 * The production measurement this whole PR is about: 2,946,427 ms for 55
 * users. Every arithmetic assertion below is anchored to it rather than to a
 * hand-copied constant.
 */
const MEASURED_RUN_MS = 2_946_427;
const MEASURED_USERS = 55;
const MEASURED_MS_PER_USER = MEASURED_RUN_MS / MEASURED_USERS; // ≈ 53,571 ms

function settings(overrides: Partial<SiteSettings> = {}): SiteSettings {
  return {
    inspirationAutoRefresh: true,
    inspirationRefreshHour: 6,
    inspirationMaxScrapePerRun: 50,
    autoRefreshEnabled: true,
    autoRefreshHour: 6,
    refreshOrchestratorHour: null,
    viewFreezeDays: 30,
    ...overrides,
  } as SiteSettings;
}

function writesFor(service: string): ServiceHeartbeat[] {
  return heartbeatMock.writeHeartbeat.mock.calls
    .map((c) => c[0])
    .filter((hb) => hb.service === service);
}

function lockNames(): string[] {
  return cronLockMock.withCronLock.mock.calls.map((c) => c[0] as string);
}

function user(id: string, accounts = 1): MinimalUser {
  return {
    id,
    connectedAccounts: Array.from({ length: accounts }, (_, i) => ({
      id: `${id}-acc-${i}`,
      platform: "INSTAGRAM",
      username: `${id}-user-${i}`,
    })),
  };
}

const noopSleep = async (): Promise<void> => undefined;

/**
 * Drain the microtask queue. Every await in both lanes is promise-based (all
 * IO is mocked), so this settles everything that CAN settle without touching
 * timers — which matters because these tests run on fake timers.
 */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-26T09:00:00.000Z"));
  vi.clearAllMocks();
  cronLockMock.withCronLock.mockImplementation(
    async (_name: string, _ttl: number, fn: () => Promise<unknown>) => ({
      ran: true,
      result: await fn(),
    }),
  );
  cronLockMock.readDailyProgress.mockResolvedValue(new Set());
  cronLockMock.isCronLockShuttingDown.mockReset().mockReturnValue(false);
  cronLockMock.addDailyProgress.mockResolvedValue(undefined);
  tokenRefreshMock.mockReset().mockImplementation(async account => account);
  heartbeatMock.writeHeartbeat.mockResolvedValue(undefined);
  heartbeatMock.readHeartbeat.mockResolvedValue(null);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.count.mockResolvedValue(0);
  prismaMock.user.findMany.mockResolvedValue([]);
  providersMock.syncPostsForAccount.mockResolvedValue({ synced: 1, errors: 0 });
  siteSettingsMock.getSiteSettings.mockResolvedValue(settings());
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── 1. Independence of the two lanes ───────────────────────────────────────

describe("lane split — the rotation cannot be blocked by the view sync", () => {
  it("each lane takes its OWN cron lock, never a shared one", async () => {
    await runRefreshOrchestratorTick();

    const names = lockNames();
    expect(names).toContain(INSPIRATION_ROTATION_LOCK_NAME);
    expect(names).toContain(AUTO_REFRESH_VIEWS_LOCK_NAME);
    // The whole point: two DISTINCT keys. One shared key means the view
    // sync's 49-minute hold blocks the rotation for 49 minutes.
    expect(INSPIRATION_ROTATION_LOCK_NAME).not.toBe(
      AUTO_REFRESH_VIEWS_LOCK_NAME,
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it("THE BUG, reproduced then fixed: the rotation still runs when the view sync THROWS", async () => {
    // Before the split, `await runAutoRefreshViewsJob(...)` sat un-guarded
    // ahead of the rotation inside one try block: an un-caught throw from it
    // (the un-guarded `prisma.user.findMany` being the obvious one) jumped to
    // the tick-wide catch and the rotation block below NEVER EXECUTED.
    prismaMock.user.findMany.mockRejectedValue(new Error("view sync exploded"));
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { id: "pc-1", username: "creator1", platform: "INSTAGRAM" },
    ]);

    await runRefreshOrchestratorTick();

    expect(queueMock.scrapeQueue.add).toHaveBeenCalledTimes(1);
    expect(writesFor("inspiration-scraper")).toHaveLength(1);
    expect(writesFor("inspiration-scraper")[0]).toMatchObject({ status: "ok" });
    // ...and the failure is attributed to the lane that actually failed.
    expect(writesFor("auto-refresh-views")).toHaveLength(1);
    expect(writesFor("auto-refresh-views")[0]).toMatchObject({
      status: "error",
    });
  });

  it("the rotation finishes WITHOUT waiting for a slow view sync to complete", async () => {
    let releaseViewSync!: () => void;
    prismaMock.user.findMany.mockImplementation(
      () =>
        new Promise<MinimalUser[]>((resolve) => {
          releaseViewSync = () => resolve([]);
        }),
    );
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { id: "pc-1", username: "creator1", platform: "INSTAGRAM" },
    ]);

    const inFlight = runRefreshOrchestratorTick();

    // Let every already-resolvable promise settle. The view lane is still
    // parked on its un-resolved findMany.
    await flushMicrotasks();

    expect(writesFor("auto-refresh-views")).toHaveLength(0); // still running
    expect(queueMock.scrapeQueue.add).toHaveBeenCalledTimes(1); // already done
    expect(writesFor("inspiration-scraper")).toHaveLength(1);

    releaseViewSync();
    await inFlight;
  });

  it("a view-sync failure does NOT suppress the rotation's own day gate", async () => {
    // The original coupling: the tick-wide catch stamped the SHARED
    // `refresh-orchestrator` heartbeat with today's date, so
    // `shouldRunAutoRefresh` answered "already-ran-today" for every later tick
    // and the rotation never got another chance that day. FIX 4 could not
    // rescue it either — it needs a SAME-DAY `inspiration-scraper` error, and
    // the rotation had never run.
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) => {
      if (service === "refresh-orchestrator") {
        // The 49-minute view sync blew up at 06:49 and the tick-wide catch
        // stamped the SHARED heartbeat with today's date.
        return {
          service: "refresh-orchestrator",
          status: "error",
          lastRunAt: "2026-07-26T06:49:00.000Z",
        } as ServiceHeartbeat;
      }
      if (service === "inspiration-scraper") {
        // The rotation's own last run is YESTERDAY's — it never got to run
        // today, which is precisely why FIX 4's same-day error-retry cannot
        // rescue it (`not-errored-today`). Only reading the rotation's OWN
        // heartbeat for the day gate does.
        return {
          service: "inspiration-scraper",
          status: "ok",
          lastRunAt: "2026-07-25T06:00:00.000Z",
          errorRetryCount: 0,
        } as ServiceHeartbeat;
      }
      return null;
    });
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { id: "pc-1", username: "creator1", platform: "INSTAGRAM" },
    ]);

    await runInspirationRotationTick();

    expect(queueMock.scrapeQueue.add).toHaveBeenCalledTimes(1);
    expect(writesFor("inspiration-scraper")[0]).toMatchObject({
      status: "ok",
      // Yesterday's counter must NOT carry into today.
      errorRetryCount: 0,
    });
  });
});

// ─── 2. Attributable heartbeats ─────────────────────────────────────────────

describe("lane split — each lane owns its own heartbeat", () => {
  it("writes distinct heartbeats with independently-measured durations", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { id: "pc-1", username: "c1", platform: "INSTAGRAM" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([user("u1")]);

    await runInspirationRotationTick();
    await runAutoRefreshViewsTick({ sleep: noopSleep });

    expect(writesFor("inspiration-scraper")).toHaveLength(1);
    expect(writesFor("auto-refresh-views")).toHaveLength(1);
    // Each lane reports its own duration rather than one shared number.
    expect(writesFor("inspiration-scraper")[0]).toHaveProperty(
      "lastDurationMs",
    );
    expect(writesFor("auto-refresh-views")[0]).toHaveProperty("lastDurationMs");
  });

  it("the umbrella refresh-orchestrator heartbeat is stamped on EVERY tick, including a skip", async () => {
    // Before: the umbrella was written once per UTC DAY at the end of a
    // 49-minute body, so "20 hours stale" was the normal steady state and a
    // genuinely dead cron looked identical to a healthy one. It is now a
    // liveness marker written by the cheap rotation lane every hour.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T09:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockImplementation(async (service: string) =>
      service === "inspiration-scraper"
        ? ({
            service: "inspiration-scraper",
            status: "ok",
            lastRunAt: "2026-07-26T06:00:00.000Z",
          } as ServiceHeartbeat)
        : null,
    );

    await runInspirationRotationTick();

    // Skipped (already ran today) — no rotation work, no queue adds...
    expect(queueMock.scrapeQueue.add).not.toHaveBeenCalled();
    expect(writesFor("inspiration-scraper")).toHaveLength(0);
    // ...but the umbrella STILL proves the cron fired.
    const umbrella = writesFor("refresh-orchestrator");
    expect(umbrella).toHaveLength(1);
    expect(umbrella[0].status).toBe("ok");
    expect(umbrella[0].message).toContain("skipped");
  });
});

// ─── 3. The heavy lane is bounded ───────────────────────────────────────────

describe("view-sync lane — the tick cannot exceed its bound", () => {
  it("stops at the budget and reports the users it did not reach", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T06:00:00.000Z"));
    // Base order u1..u5; the day-rotation is a pure permutation, so the count
    // of processed/remaining users is what this test asserts on.
    prismaMock.user.findMany.mockResolvedValue([
      user("u1"),
      user("u2"),
      user("u3"),
      user("u4"),
      user("u5"),
    ]);
    // Each user's sync burns 20 minutes of wall clock.
    providersMock.syncPostsForAccount.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + 20 * 60 * 1000));
      return { synced: 1, errors: 0 };
    });

    await runAutoRefreshViewsTick({
      deadlineMs: 50 * 60 * 1000,
      sleep: noopSleep,
    });

    // t=0 → u1 (→20m), t=20 → u2 (→40m), t=40 → u3 (→60m), t=60 ≥ 50 → stop.
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(3);
    const hb = writesFor("auto-refresh-views");
    expect(hb).toHaveLength(1);
    expect(hb[0].message).toContain("2 of 5 user(s) deferred");
  });

  it("does not truncate — and reports no remainder — when the work fits", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T06:00:00.000Z"));
    prismaMock.user.findMany.mockResolvedValue([user("u1"), user("u2")]);

    await runAutoRefreshViewsTick({
      deadlineMs: 50 * 60 * 1000,
      sleep: noopSleep,
    });

    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(2);
    const hb = writesFor("auto-refresh-views");
    expect(hb[0].status).toBe("ok");
    expect(hb[0].message).not.toContain("BOUNDED");
    expect(hb[0].message).not.toContain("TRUNCATED");
  });

  it("bounds dead-holder blocking to 30 minutes while live holders renew every 10", () => {
    expect(AUTO_REFRESH_VIEWS_LOCK_TTL_MS).toBe(30 * 60_000);
    expect(AUTO_REFRESH_VIEWS_LOCK_TTL_MS / 3).toBe(10 * 60_000);
    expect(INSPIRATION_ROTATION_LOCK_TTL_MS).toBeGreaterThan(60_000);
  });

  it("passes the correct TTL to withCronLock for each lane", async () => {
    await runRefreshOrchestratorTick();
    const calls = cronLockMock.withCronLock.mock.calls;
    const rotation = calls.find((c) => c[0] === INSPIRATION_ROTATION_LOCK_NAME);
    const views = calls.find((c) => c[0] === AUTO_REFRESH_VIEWS_LOCK_NAME);
    expect(rotation?.[1]).toBe(INSPIRATION_ROTATION_LOCK_TTL_MS);
    expect(views?.[1]).toBe(AUTO_REFRESH_VIEWS_LOCK_TTL_MS);
    // Only the idempotent, resumable view sync is freed at SIGTERM.
    expect(views?.[3]).toEqual({ releaseOnShutdown: true });
    expect(rotation?.[3]).toBeUndefined();
  });
});

// ─── 3b. The bound must not trip on ordinary fleet growth ───────────────────

describe("view-sync budget — fleet growth must not be a scheduled outage", () => {
  it("THE REGRESSION: the budget clears the measured per-user cost at every plausible fleet size", () => {
    // The first cut of this bound was a flat 50 min — only ~1.8% above the
    // 2,946,427 ms / 55-user run it was meant to protect. The deadline is
    // checked at the TOP of iteration i, where i users have already run, so a
    // fleet of n truncates iff (n - 1) × per-user cost ≥ the bound.
    const fixed50Min = 50 * 60 * 1000;
    const truncatesUnderFixedBound = (n: number): boolean =>
      (n - 1) * MEASURED_MS_PER_USER >= fixed50Min;

    let firstTruncatingFleetSize = 0;
    for (let n = 1; n <= 1000; n++) {
      if (truncatesUnderFixedBound(n)) {
        firstTruncatingFleetSize = n;
        break;
      }
    }
    // THREE more creators connecting an account is all it took. (The exact
    // figure is 58, not the 57 a 53.6 s/user rounding suggests: 56 × 53,571.4
    // = 2,999,998.4 ms clears 3,000,000 ms by 1.6 ms. The margin being
    // measurable in MILLISECONDS is the finding, not a reprieve.)
    expect(firstTruncatingFleetSize).toBe(58);
    expect(firstTruncatingFleetSize - MEASURED_USERS).toBeLessThanOrEqual(3);

    // The fleet-sized budget cannot be crossed by headcount alone. Below the
    // ceiling it is a flat ~3.4x the measured per-user cost, at any size.
    for (const users of [55, 57, 58, 60, 80]) {
      const budget = computeAutoRefreshViewsDeadlineMs(users);
      expect(budget).toBeGreaterThan(users * MEASURED_MS_PER_USER);
      expect(budget / (users * MEASURED_MS_PER_USER)).toBeGreaterThan(3);
    }
    // Above ~80 users the CEILING takes over — deliberately, since it is the
    // pathology bound — but it still clears the whole fleet's measured cost
    // well past 4x today's headcount. Beyond that the answer is the per-user
    // BullMQ queue this PR flags as its follow-up, not a bigger number.
    for (const users of [120, 200, 250]) {
      expect(computeAutoRefreshViewsDeadlineMs(users)).toBeGreaterThan(
        users * MEASURED_MS_PER_USER,
      );
    }
  });

  it("is clamped by a floor for tiny fleets and a ceiling for huge ones", () => {
    expect(computeAutoRefreshViewsDeadlineMs(0)).toBe(
      AUTO_REFRESH_VIEWS_DEADLINE_FLOOR_MS,
    );
    expect(computeAutoRefreshViewsDeadlineMs(1)).toBe(
      AUTO_REFRESH_VIEWS_DEADLINE_FLOOR_MS,
    );
    expect(computeAutoRefreshViewsDeadlineMs(100_000)).toBe(
      AUTO_REFRESH_VIEWS_DEADLINE_CEILING_MS,
    );
    // In between it is linear in the fleet size.
    const mid = Math.ceil(
      AUTO_REFRESH_VIEWS_DEADLINE_FLOOR_MS / AUTO_REFRESH_VIEWS_MS_PER_USER,
    );
    expect(computeAutoRefreshViewsDeadlineMs(mid + 1)).toBe(
      (mid + 1) * AUTO_REFRESH_VIEWS_MS_PER_USER,
    );
    // Monotonic — growth never SHRINKS the budget.
    for (let n = 1; n < 200; n++) {
      expect(computeAutoRefreshViewsDeadlineMs(n + 1)).toBeGreaterThanOrEqual(
        computeAutoRefreshViewsDeadlineMs(n),
      );
    }
  });

  it("58 users at the MEASURED per-user cost complete without truncating", async () => {
    // End-to-end reproduction of the finding: three more creators connect an
    // account and the fleet reaches 58, the first size at which the old flat
    // 50-minute bound truncates (see the arithmetic above). Under the
    // fleet-sized budget the same pass finishes clean.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T06:00:00.000Z"));
    const perUserMs = Math.round(MEASURED_MS_PER_USER);
    prismaMock.user.findMany.mockResolvedValue(
      Array.from({ length: 58 }, (_, i) => user(`u${i}`)),
    );
    providersMock.syncPostsForAccount.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + perUserMs));
      return { synced: 1, errors: 0 };
    });

    await runAutoRefreshViewsTick({ sleep: noopSleep });

    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(58);
    const hb = writesFor("auto-refresh-views");
    expect(hb).toHaveLength(1);
    expect(hb[0].status).toBe("ok");
    expect(hb[0].message).not.toContain("TRUNCATED");
    expect(hb[0].message).not.toContain("BOUNDED");
  });
});

// ─── 3c. A bounded pass must not read as a failure ──────────────────────────

describe("worstCaseCoverageDays — how long the day-rotation takes to come round", () => {
  it("is 1 day when the pass covers everyone", () => {
    expect(worstCaseCoverageDays(5, 5)).toBe(1);
    expect(worstCaseCoverageDays(9, 5)).toBe(1);
    expect(worstCaseCoverageDays(0, 0)).toBe(1);
  });

  it("is `total - covered + 1` when the pass is bounded", () => {
    // The offset advances by exactly one user per UTC day, so day d covers
    // [d, d + covered) and the least-served user waits total - covered + 1.
    expect(worstCaseCoverageDays(56, 57)).toBe(2);
    expect(worstCaseCoverageDays(3, 5)).toBe(3);
    expect(worstCaseCoverageDays(56, 200)).toBe(145);
  });

  it("is Infinity when nothing is covered — nothing ever comes round", () => {
    expect(worstCaseCoverageDays(0, 10)).toBe(Infinity);
  });
});

describe("view-sync lane — truncation severity drives the admin tile", () => {
  it("a bounded pass INSIDE the coverage guarantee reports ok, not error", async () => {
    // The permanently-red tile is the second half of the regression: a run
    // that defers 2 of 5 users comes back round in 3 days, well inside the
    // guarantee. Reporting that as `error` trains operators to ignore the
    // tile, which is worse than no tile.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T06:00:00.000Z"));
    prismaMock.user.findMany.mockResolvedValue([
      user("u1"),
      user("u2"),
      user("u3"),
      user("u4"),
      user("u5"),
    ]);
    providersMock.syncPostsForAccount.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + 20 * 60 * 1000));
      return { synced: 1, errors: 0 };
    });

    await runAutoRefreshViewsTick({
      deadlineMs: 50 * 60 * 1000,
      sleep: noopSleep,
    });

    const hb = writesFor("auto-refresh-views");
    expect(hb).toHaveLength(1);
    expect(worstCaseCoverageDays(3, 5)).toBeLessThanOrEqual(
      AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS,
    );
    expect(hb[0].status).toBe("ok");
    expect(hb[0].message).toContain("BOUNDED");
    expect(hb[0].message).not.toContain("TRUNCATED");
    expect(hb[0].message).toContain("worst case 3 day(s)");
  });

  it("a bounded pass BEYOND the coverage guarantee reports error", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T06:00:00.000Z"));
    prismaMock.user.findMany.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => user(`u${i}`)),
    );
    providersMock.syncPostsForAccount.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + 20 * 60 * 1000));
      return { synced: 1, errors: 0 };
    });

    // t=0 → u0 (→20m), t=20 → u1 (→40m), t=40 ≥ 40 → stop. 2 of 12 covered,
    // so the least-served user waits 12 - 2 + 1 = 11 days > the guarantee.
    await runAutoRefreshViewsTick({
      deadlineMs: 40 * 60 * 1000,
      sleep: noopSleep,
    });

    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(2);
    expect(worstCaseCoverageDays(2, 12)).toBeGreaterThan(
      AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS,
    );
    const hb = writesFor("auto-refresh-views");
    expect(hb).toHaveLength(1);
    expect(hb[0].status).toBe("error");
    expect(hb[0].message).toContain("TRUNCATED");
    expect(hb[0].message).toContain("10 of 12 user(s) not refreshed");
    expect(hb[0].message).toContain("11 day(s)");
  });

  it("a pass where every sync errored is still an error, truncated or not", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-26T06:00:00.000Z"));
    prismaMock.user.findMany.mockResolvedValue([user("u1")]);
    providersMock.syncPostsForAccount.mockRejectedValue(new Error("provider down"));

    await runAutoRefreshViewsTick({ sleep: noopSleep });

    const hb = writesFor("auto-refresh-views");
    expect(hb[0].status).toBe("error");
  });
});

// ─── 4. Truncation fairness ─────────────────────────────────────────────────

describe("rotateForDay — a bounded pass must walk the pool, not restart at 0", () => {
  const pool = ["a", "b", "c", "d", "e"];

  it("starts at a different position on consecutive UTC days", () => {
    const day1 = rotateForDay(pool, new Date("2026-07-26T06:00:00.000Z"));
    const day2 = rotateForDay(pool, new Date("2026-07-27T06:00:00.000Z"));
    expect(day1[0]).not.toBe(day2[0]);
  });

  it("is stable within a single UTC day", () => {
    const early = rotateForDay(pool, new Date("2026-07-26T00:00:01.000Z"));
    const late = rotateForDay(pool, new Date("2026-07-26T23:59:59.000Z"));
    expect(early).toEqual(late);
  });

  it("covers every element within `length` days — no structural starvation", () => {
    const seenFirst = new Set<string>();
    for (let d = 0; d < pool.length; d++) {
      const at = new Date(Date.UTC(2026, 6, 26 + d, 6, 0, 0));
      seenFirst.add(rotateForDay(pool, at)[0]);
    }
    expect(seenFirst.size).toBe(pool.length);
  });

  it("is a permutation — it never drops or duplicates work", () => {
    const rotated = rotateForDay(pool, new Date("2026-07-28T06:00:00.000Z"));
    expect([...rotated].sort()).toEqual([...pool].sort());
    expect(rotated).toHaveLength(pool.length);
  });

  it("is a no-op for 0- and 1-element pools", () => {
    expect(rotateForDay([], new Date())).toEqual([]);
    expect(rotateForDay(["only"], new Date())).toEqual(["only"]);
  });
});

describe("view-sync lane — settings-load failure can retry the same day", () => {
  const productionBanner =
    "\nInvalid `prisma.siteSettings.findUnique()` invocation in\n" +
    "/app/lib/site-settings.ts:128:41\n";

  it("asks getSiteSettings to retry transient pooler errors", async () => {
    vi.setSystemTime(new Date("2026-08-24T06:00:00.000Z"));
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(siteSettingsMock.getSiteSettings).toHaveBeenCalledWith({
      retries: 3,
      retryDelayMs: 0,
    });
  });

  it("retries when today's heartbeat is the production findUnique banner", async () => {
    vi.setSystemTime(new Date("2026-08-24T06:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockResolvedValue({
      service: "auto-refresh-views",
      status: "error",
      lastRunAt: "2026-08-24T05:00:22.566Z",
      lastDurationMs: 22560,
      message: productionBanner,
    });
    prismaMock.user.findMany.mockResolvedValue([user("u1")]);

    await runAutoRefreshViewsTick({ sleep: noopSleep });

    expect(providersMock.syncPostsForAccount).toHaveBeenCalled();
    expect(writesFor("auto-refresh-views")[0].status).toBe("ok");
  });

  it("does NOT retry a mid-sync error (rate-limit rule still holds)", async () => {
    vi.setSystemTime(new Date("2026-08-24T07:00:00.000Z"));
    heartbeatMock.readHeartbeat.mockResolvedValue({
      service: "auto-refresh-views",
      status: "error",
      lastRunAt: "2026-08-24T06:10:00.000Z",
      lastDurationMs: 600_000,
      message: "failed after 12 users, 40 synced: provider down",
    });

    await runAutoRefreshViewsTick({ sleep: noopSleep });

    expect(providersMock.syncPostsForAccount).not.toHaveBeenCalled();
    expect(writesFor("auto-refresh-views")).toHaveLength(0);
  });
});

 it("refresh observation grace covers its own lease and the next hourly recovery tick", () => {
  const gap = CRON_REGISTRY["auto-refresh-views"].maxGapMs;
  expect(gap).toBeGreaterThanOrEqual(AUTO_REFRESH_VIEWS_LOCK_TTL_MS + 60 * 60 * 1000);
  expect(gap).toBeLessThan(30 * 60 * 60 * 1000);
 });


describe("partial view refresh remains a completed daily run", () => {
  it("queues only the deferred failed account, not the successful sibling", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("mixed", 2)]);
    providersMock.syncPostsForAccount.mockResolvedValueOnce({ synced: 8, errors: 0 }).mockRejectedValueOnce(new PfmFeedRetryDeferred(Date.now() + 60_000));
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(deferAccountMock).toHaveBeenCalledTimes(1);
    expect(deferAccountMock.mock.calls[0][0].id).toBe("mixed-acc-1");
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(2);
  });
  it("7613 successful posts and37 errors are not Healthy and do not replay the fleet", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("mixed", 2)]);
    providersMock.syncPostsForAccount.mockResolvedValueOnce({ synced: 7613, errors: 0 }).mockResolvedValueOnce({ synced: 0, errors: 37 });
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    const completed = writesFor("auto-refresh-views")[0];
    expect(completed).toMatchObject({ status: "error", lastRunAt: "2026-07-26T09:00:00.000Z" });
    expect(completed.message).toBe("Completed with errors: 1 users, 7613 posts synced, 37 errors");
    heartbeatMock.readHeartbeat.mockResolvedValue(completed);
    providersMock.syncPostsForAccount.mockClear();
    vi.setSystemTime(new Date("2026-07-26T10:00:00.000Z"));
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(providersMock.syncPostsForAccount).not.toHaveBeenCalled();
    expect(writesFor("auto-refresh-views")).toHaveLength(1);
  });
});


// ─── Selection: every live login account, on a UGC deal or not ──────────────

describe("view-sync lane — selects live login accounts, not deal-bound ones", () => {
  /** The `findMany` args the job actually sent to Prisma. */
  function findManyArgs(): {
    where: { connectedAccounts: { some: Record<string, unknown> } };
    include: { connectedAccounts: { where: Record<string, unknown> } };
  } {
    expect(prismaMock.user.findMany).toHaveBeenCalledTimes(1);
    return prismaMock.user.findMany.mock.calls[0][0] as ReturnType<typeof findManyArgs>;
  }

  it("syncs a user whose only live account is attached to no UGC deal", async () => {
    // The 2026-10-24 detach: campaignId NULL on every account, nothing else changed.
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "meer",
        connectedAccounts: [
          { id: "yt-1", platform: "YOUTUBE", username: "meer", campaignId: null },
        ],
      },
    ]);

    await runAutoRefreshViewsTick({ sleep: noopSleep });

    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(1);
    expect(
      (providersMock.syncPostsForAccount.mock.calls[0] as unknown[])[0],
    ).toMatchObject({ id: "yt-1" });
    expect(matchingMock.generateHashes).toHaveBeenCalledWith("meer");
    // And the query itself never routes through campaigns.
    const args = findManyArgs();
    expect(JSON.stringify(args)).not.toContain("campaign");
  });

  it("selects users AND accounts with the same live, API-rail where clause", async () => {
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    const args = findManyArgs();
    const some = args.where.connectedAccounts.some;
    const included = args.include.connectedAccounts.where;
    for (const where of [some, included]) {
      // Token-less rows (PARTNER handles, public-handle tracking) are excluded.
      expect(where.accessToken).toEqual({ not: "" });
      // A disconnected row is excluded.
      expect(where.disconnectedAt).toBeNull();
      // Expired tokens require a non-empty refresh token.
      expect(where.OR).toEqual([
        { tokenExpiresAt: { gt: new Date("2026-07-26T09:00:00.000Z") } },
        { tokenExpiresAt: null },
        { AND: [{ refreshToken: { not: null } }, { refreshToken: { not: "" } }] },
      ]);
    }
    expect(included).toEqual(some);
  });

  it("syncs one account only once per user", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "dup",
        connectedAccounts: [
          { id: "acc-a", platform: "TIKTOK", username: "a" },
          { id: "acc-a", platform: "TIKTOK", username: "a" },
          { id: "acc-b", platform: "INSTAGRAM", username: "b" },
        ],
      },
    ]);

    await runAutoRefreshViewsTick({ sleep: noopSleep });

    const ids = providersMock.syncPostsForAccount.mock.calls.map(
      (c) => ((c as unknown[])[0] as { id: string }).id,
    );
    expect(ids).toEqual(["acc-a", "acc-b"]);
  });
});


describe("view-sync recovery", () => {
  it("runs only one pass for concurrent ticks, then allows a later tick", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("a")]);
    await Promise.all([
      runAutoRefreshViewsTick({ sleep: noopSleep }),
      runAutoRefreshViewsTick({ sleep: noopSleep }),
    ]);
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(1);
    // The guard lives inside the lock callback (cron-registry invariant), so
    // both ticks reach withCronLock; only one runs the sync pass.
    expect(cronLockMock.withCronLock).toHaveBeenCalledTimes(2);
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(2);
  });

  it("clears the in-flight guard even when the locked body throws", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("a")]);
    // Both heartbeat writes fail, so the error escapes the callback's catch.
    heartbeatMock.writeHeartbeat
      .mockRejectedValueOnce(new Error("hb down"))
      .mockRejectedValueOnce(new Error("hb down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(runAutoRefreshViewsTick({ sleep: noopSleep })).rejects.toThrow("hb down");
    } finally { log.mockRestore(); }
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(1);
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(2);
  });

  it("starts no new user once shutdown begins and leaves the day open for catch-up", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("a"), user("b"), user("c")]);
    cronLockMock.isCronLockShuttingDown.mockReturnValueOnce(false).mockReturnValue(true);
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    // Day rotation picks the first user; exactly one user runs, then it stops.
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledTimes(1);
    expect(cronLockMock.addDailyProgress).toHaveBeenCalledTimes(1);
    const firstUser = cronLockMock.addDailyProgress.mock.calls[0][2];
    expect(providersMock.syncPostsForAccount.mock.calls[0][0]).toEqual(user(firstUser).connectedAccounts[0]);
    // A heartbeat would set lastRunAt and block the same-day catch-up.
    expect(writesFor("auto-refresh-views")).toHaveLength(0);
  });

  it("skips completed users on the same UTC day and reports only newly processed users", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("a"), user("b"), user("c")]);
    cronLockMock.readDailyProgress.mockResolvedValue(new Set(["a", "b", "deleted-user"]));
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(cronLockMock.readDailyProgress).toHaveBeenCalledWith(AUTO_REFRESH_VIEWS_LOCK_NAME, "2026-07-26");
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledExactlyOnceWith(user("c").connectedAccounts[0], { viewFreezeDays: 30 });
    expect(matchingMock.generateHashes).toHaveBeenCalledExactlyOnceWith("c");
    expect(matchingMock.matchByCaption).toHaveBeenCalledExactlyOnceWith("c");
    expect(matchingMock.linkFromScheduledPosts).toHaveBeenCalledExactlyOnceWith("c");
    expect(cronLockMock.addDailyProgress).toHaveBeenCalledExactlyOnceWith(AUTO_REFRESH_VIEWS_LOCK_NAME, "2026-07-26", "c");
    expect(cronLockMock.addDailyProgress.mock.invocationCallOrder[0]).toBeGreaterThan(matchingMock.linkFromScheduledPosts.mock.invocationCallOrder[0]);
    expect(writesFor("auto-refresh-views")[0].message).toContain("1 users, 1 posts synced");
    expect(writesFor("auto-refresh-views")[0].message).toContain("2 users already done today");
  });

  it("does not mark a user done before matching finishes, and pins progress to the run's UTC day", async () => {
    vi.setSystemTime(new Date("2026-07-26T23:59:59Z"));
    prismaMock.user.findMany.mockResolvedValue([user("a")]);
    let finish!: () => void;
    matchingMock.linkFromScheduledPosts.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
    const run = runAutoRefreshViewsTick({ sleep: noopSleep });
    await flushMicrotasks();
    expect(cronLockMock.addDailyProgress).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-07-27T00:00:01Z"));
    finish();
    await run;
    expect(cronLockMock.addDailyProgress).toHaveBeenCalledWith(AUTO_REFRESH_VIEWS_LOCK_NAME, "2026-07-26", "a");
  });

  it("passes the fresh direct-provider row to sync when its access token expired", async () => {
    const account = { id: "yt", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", username: "channel", accessToken: "old", refreshToken: "refresh", tokenExpiresAt: new Date("2026-07-26T03:00:00Z") };
    const fresh = { ...account, accessToken: "fresh", tokenExpiresAt: new Date("2026-07-26T10:00:00Z") };
    tokenRefreshMock.mockResolvedValueOnce(fresh);
    prismaMock.user.findMany.mockResolvedValue([{ id: "a", connectedAccounts: [account] }]);
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    expect(tokenRefreshMock).toHaveBeenCalledExactlyOnceWith(account);
    expect(providersMock.syncPostsForAccount).toHaveBeenCalledExactlyOnceWith(fresh, { viewFreezeDays: 30 });
  });

  it("counts a refresh failure once, logs only its message and syncs the next account", async () => {
    prismaMock.user.findMany.mockResolvedValue([user("a", 2)]);
    const err = Object.assign(new Error("refresh failed"), { config: { params: { refresh_token: "secret" } } });
    tokenRefreshMock.mockRejectedValueOnce(err);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runAutoRefreshViewsTick({ sleep: noopSleep });
      expect(providersMock.syncPostsForAccount).toHaveBeenCalledExactlyOnceWith(user("a", 2).connectedAccounts[1], { viewFreezeDays: 30 });
      expect(writesFor("auto-refresh-views")[0].message).toContain("1 errors");
      expect(log).toHaveBeenCalledExactlyOnceWith("[auto-refresh-views] Error syncing INSTAGRAM @a-user-0:", "refresh failed");
    } finally { log.mockRestore(); }
  });

  it("excludes expired accounts without a refresh token from the query", async () => {
    await runAutoRefreshViewsTick({ sleep: noopSleep });
    type Clause = {
      tokenExpiresAt?: { gt: Date } | null;
      AND?: { refreshToken: { not: string | null } }[];
    };
    const args = prismaMock.user.findMany.mock.calls[0][0] as {
      include: { connectedAccounts: { where: { OR: Clause[] } } };
    };
    const clauses = args.include.connectedAccounts.where.OR;
    // Postgres semantics: `col <> x` is NULL (not true) for a NULL column, and
    // the explicit `not: null` excludes NULL on its own.
    const notMatches = (value: string | null, not: string | null) =>
      not === null ? value !== null : value !== null && value !== not;
    const expiredAt = new Date("2026-07-26T03:00:00Z");
    const matches = (refreshToken: string | null) => clauses.some(clause => {
      if (clause.tokenExpiresAt === null) return false;
      if (clause.tokenExpiresAt) return expiredAt > clause.tokenExpiresAt.gt;
      return !!clause.AND?.length && clause.AND.every(c => notMatches(refreshToken, c.refreshToken.not));
    });
    expect(clauses).toContainEqual({
      AND: [{ refreshToken: { not: null } }, { refreshToken: { not: "" } }],
    });
    expect(matches(null)).toBe(false);
    expect(matches("")).toBe(false);
    expect(matches("refresh")).toBe(true);
  });
});
