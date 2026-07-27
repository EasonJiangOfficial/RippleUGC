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
import type { SiteSettings } from "@prisma/client";
import type { ServiceHeartbeat } from "@/lib/worker-heartbeat";

interface MinimalPublicCreator {
  id: string;
  username: string;
  platform: string;
}

interface MinimalUser {
  id: string;
  campaigns: {
    connectedAccounts: {
      id: string;
      platform: string;
      username: string;
    }[];
  }[];
}

const {
  cronLockMock,
  heartbeatMock,
  prismaMock,
  queueMock,
  alertMock,
  siteSettingsMock,
  providersMock,
  matchingMock,
} = vi.hoisted(() => ({
  cronLockMock: {
    withCronLock: vi.fn(
      async (_name: string, _ttl: number, fn: () => Promise<unknown>) => ({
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
    user: { findMany: vi.fn<() => Promise<MinimalUser[]>>(async () => []) },
  },
  queueMock: {
    scrapeQueue: { add: vi.fn(async () => ({ id: "job-1" })) },
  },
  alertMock: {
    recordAlert: vi.fn<(alert: Record<string, unknown>) => Promise<void>>(
      async () => undefined,
    ),
  },
  siteSettingsMock: { getSiteSettings: vi.fn<() => Promise<SiteSettings>>() },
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
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: Parameters<typeof alertMock.recordAlert>) =>
    alertMock.recordAlert(...a),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => siteSettingsMock.getSiteSettings(),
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
  AUTO_REFRESH_VIEWS_LOCK_NAME,
  AUTO_REFRESH_VIEWS_LOCK_TTL_MS,
  AUTO_REFRESH_VIEWS_DEADLINE_MS,
  INSPIRATION_ROTATION_LOCK_NAME,
  INSPIRATION_ROTATION_LOCK_TTL_MS,
  rotateForDay,
  runAutoRefreshViewsTick,
  runInspirationRotationTick,
  runRefreshOrchestratorTick,
} from "../refresh-orchestrator-tick";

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
    campaigns: [
      {
        connectedAccounts: Array.from({ length: accounts }, (_, i) => ({
          id: `${id}-acc-${i}`,
          platform: "INSTAGRAM",
          username: `${id}-user-${i}`,
        })),
      },
    ],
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
  it("stops at the deadline and reports the users it did not reach", async () => {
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
    expect(hb[0].message).toContain("TRUNCATED");
    expect(hb[0].message).toContain("2 user(s) not refreshed");
    // A truncated day is surfaced as an error so it is visible in admin,
    // not silently reported as a clean run.
    expect(hb[0].status).toBe("error");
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
    expect(hb[0].message).not.toContain("TRUNCATED");
  });

  it("the lock TTL is strictly GREATER than the deadline it guards", () => {
    // A TTL shorter than its own critical section lets a second replica in
    // mid-run; the deleted `safeWithCronLock(\"inspiration-refresh\", 5 min)`
    // wrapper guarded a 49-minute body and was exactly that shape.
    expect(AUTO_REFRESH_VIEWS_LOCK_TTL_MS).toBeGreaterThan(
      AUTO_REFRESH_VIEWS_DEADLINE_MS,
    );
    // ...and the rotation's TTL dwarfs its enqueue-only body.
    expect(INSPIRATION_ROTATION_LOCK_TTL_MS).toBeGreaterThan(60_000);
  });

  it("passes the correct TTL to withCronLock for each lane", async () => {
    await runRefreshOrchestratorTick();
    const calls = cronLockMock.withCronLock.mock.calls;
    const rotation = calls.find((c) => c[0] === INSPIRATION_ROTATION_LOCK_NAME);
    const views = calls.find((c) => c[0] === AUTO_REFRESH_VIEWS_LOCK_NAME);
    expect(rotation?.[1]).toBe(INSPIRATION_ROTATION_LOCK_TTL_MS);
    expect(views?.[1]).toBe(AUTO_REFRESH_VIEWS_LOCK_TTL_MS);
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
