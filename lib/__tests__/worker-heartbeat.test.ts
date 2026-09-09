/**
 * Tests for lib/worker-heartbeat.ts's staleness computation, focused on
 * health-sweep finding 4's threshold adjustment: a once/24h cron behind a
 * distributed cron-lock across 3 replicas needs a 3h margin, not 1h. The OLD
 * 25h threshold gave only a 1h margin over an exact 24h cadence — ordinary
 * node-cron drift, a replica restart shortly after a run, or lock contention on
 * a given day tripped a false CRITICAL "worker down" (measured occurrenceCount
 * 92) even though the process was fine. Widened to 27h so normal scheduling
 * jitter doesn't false-positive while a genuine outage still alerts promptly.
 *
 * TOMBSTONE (2026-08-08): the finding, and this suite, were originally written
 * against `va-trend-alerts` (cron "0 6 * * *"). That cron evaluated four
 * `WarmupTask`-derived alert types and was DELETED with the in-app warmup
 * product, taking its ServiceName with it. The 27h threshold and the lesson are
 * NOT warmup-specific, so the assertions are REPOINTED to
 * `campaign-pace-alerts` — the cron that explicitly inherited this margin
 * ("same once/24h + safeWithCronLock-across-replicas shape") and still exists.
 * Do NOT delete these: the tight-margin bug is what they exist to prevent.
 *
 * No real Redis connection — ioredis is mocked so `readAllHeartbeats` reads a
 * fixture hash directly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// A real in-memory hash backs hset/hgetall/hget so the end-to-end idle-alive
// scenario test below can actually round-trip writeHeartbeat → readAllHeartbeats
// across simulated time, not just assert mock call shapes.
const { mockStore, mockHgetall } = vi.hoisted(() => ({
  mockStore: new Map<string, string>(),
  mockHgetall: vi.fn(),
}));

vi.mock("ioredis", () => {
  class FakeIORedis {
    hgetall = mockHgetall;
    hset = vi.fn((_key: string, field: string, value: string) => {
      mockStore.set(field, value);
      return Promise.resolve(1);
    });
    expire = vi.fn(() => Promise.resolve(1));
    hget = vi.fn((_key: string, field: string) =>
      Promise.resolve(mockStore.get(field) ?? null),
    );
  }
  return { default: FakeIORedis };
});

import {
  readAllHeartbeats,
  readHeartbeat,
  writeHeartbeat,
  shouldWriteIdleHeartbeat,
  IDLE_HEARTBEAT_INTERVAL_MS,
  type ServiceHeartbeat,
} from "@/lib/worker-heartbeat";

function hb(overrides: Partial<ServiceHeartbeat> & { service: ServiceHeartbeat["service"] }): ServiceHeartbeat {
  return {
    status: "ok",
    lastRunAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStore.clear();
});

describe("readAllHeartbeats — 27h once-daily staleness threshold (health-sweep finding 4)", () => {
  it("ignores retained retired heartbeats while preserving unknown and active stale services", async () => {
    const lastRunAt = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    mockHgetall.mockResolvedValue({
      "va-trend-alerts": JSON.stringify({ service: "va-trend-alerts", lastRunAt, status: "ok" }),
      "future-worker": JSON.stringify({ service: "future-worker", lastRunAt, status: "ok" }),
      "posting-bot": JSON.stringify({ service: "posting-bot", lastRunAt, status: "ok" }),
    });
    const result = await readAllHeartbeats();
    expect(result.services["va-trend-alerts"]).toBeUndefined();
    expect(result.services["future-worker"].stale).toBe(true);
    expect(result.services["posting-bot"].stale).toBe(true);
  });
  // Pin the clock so the fixture's `Date.now() - Nh` (computed here) and
  // readAllHeartbeats's OWN internal `Date.now()` call (computed later, inside
  // the function under test) land on the exact same instant. Without this,
  // any wall-clock time that elapses between the two calls pushes `age` past
  // the boundary and flips the strict `>` comparison to stale=true on slower
  // machines/CI runners — this bit CI run 29188677758 (passed locally on fast
  // hardware where the window between the two Date.now() calls was sub-ms).
  // Scoped to `toFake: ["Date"]` (not the full fake-timer surface) since
  // nothing else in this describe block touches setTimeout/setInterval.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-12T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a campaign-pace-alerts heartbeat 26h old is NOT stale (would have been stale under the old 25h threshold)", async () => {
    const lastRunAt = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
    mockHgetall.mockResolvedValue({
      "campaign-pace-alerts": JSON.stringify(
        hb({ service: "campaign-pace-alerts", lastRunAt }),
      ),
    });
    const { services } = await readAllHeartbeats();
    expect(services["campaign-pace-alerts"].stale).toBe(false);
  });

  it("a campaign-pace-alerts heartbeat exactly at the 27h boundary is NOT yet stale", async () => {
    const lastRunAt = new Date(Date.now() - 27 * 60 * 60 * 1000).toISOString();
    mockHgetall.mockResolvedValue({
      "campaign-pace-alerts": JSON.stringify(
        hb({ service: "campaign-pace-alerts", lastRunAt }),
      ),
    });
    const { services } = await readAllHeartbeats();
    // age === threshold, and the check is strictly `>` — boundary is fresh.
    expect(services["campaign-pace-alerts"].stale).toBe(false);
  });

  it("a campaign-pace-alerts heartbeat past 27h IS stale — a genuine outage still alerts", async () => {
    const lastRunAt = new Date(Date.now() - (27 * 60 * 60 * 1000 + 60_000)).toISOString();
    mockHgetall.mockResolvedValue({
      "campaign-pace-alerts": JSON.stringify(
        hb({ service: "campaign-pace-alerts", lastRunAt }),
      ),
    });
    const { services } = await readAllHeartbeats();
    expect(services["campaign-pace-alerts"].stale).toBe(true);
  });

  it("posting-bot's 6h threshold is unchanged by this fix", async () => {
    const fresh = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();
    const stale = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    mockHgetall.mockResolvedValue({
      "posting-bot-fresh": JSON.stringify(hb({ service: "posting-bot", lastRunAt: fresh })),
    });
    let result = await readAllHeartbeats();
    expect(result.services["posting-bot-fresh"].stale).toBe(false);

    mockHgetall.mockResolvedValue({
      "posting-bot-stale": JSON.stringify(hb({ service: "posting-bot", lastRunAt: stale })),
    });
    result = await readAllHeartbeats();
    expect(result.services["posting-bot-stale"].stale).toBe(true);
  });
});

describe("readAllHeartbeats — refresh-lane thresholds after the lane split", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-26T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function staleness(
    service: ServiceHeartbeat["service"],
    ageMs: number,
  ): Promise<boolean> {
    const lastRunAt = new Date(Date.now() - ageMs).toISOString();
    mockHgetall.mockResolvedValue({
      [service]: JSON.stringify(hb({ service, lastRunAt })),
    });
    const { services } = await readAllHeartbeats();
    return services[service].stale;
  }

  const HOUR = 60 * 60 * 1000;

  it("refresh-orchestrator is stale within HOURS, not a day — it is stamped every hourly tick now", async () => {
    // The umbrella heartbeat used to move once per UTC DAY, so 25h was the
    // only workable threshold — and it meant a dead enrich worker went
    // unnoticed for a day. It is now stamped on EVERY hourly tick INCLUDING
    // skips, precisely so a stale one means "the cron is not firing"; a 25h
    // threshold would leave that observability win unrealized in the alerting
    // path (lib/alerts/heartbeat-staleness.ts).
    expect(await staleness("refresh-orchestrator", 2 * HOUR)).toBe(false);
    expect(await staleness("refresh-orchestrator", 3 * HOUR)).toBe(false);
    expect(await staleness("refresh-orchestrator", 4 * HOUR)).toBe(true);
    // The regression guard: a 25h threshold would call this FRESH.
    expect(await staleness("refresh-orchestrator", 24 * HOUR)).toBe(true);
  });

  it("auto-refresh-views tolerates a fast day followed by a long one", async () => {
    // The heartbeat is written at the END of the run, and the run is now
    // budgeted per eligible user up to a 4h ceiling (+15m lock slack). So two
    // consecutive lastRunAt values can legitimately sit 24h + (today's
    // duration − yesterday's) apart. Under a 25h threshold the first fast-day
    // → long-day transition fires a false CRITICAL.
    expect(await staleness("auto-refresh-views", 28 * HOUR)).toBe(false);
    expect(await staleness("auto-refresh-views", 30 * HOUR)).toBe(false);
    // A genuine outage still alerts.
    expect(await staleness("auto-refresh-views", 31 * HOUR)).toBe(true);
  });

  it("inspiration-scraper keeps a 3h margin over its once-daily cadence", async () => {
    // Same once/24h + cross-replica-lock shape whose 1h margin produced 92
    // false CRITICALs (health-sweep finding 4).
    expect(await staleness("inspiration-scraper", 26 * HOUR)).toBe(false);
    expect(await staleness("inspiration-scraper", 27 * HOUR)).toBe(false);
    expect(await staleness("inspiration-scraper", 28 * HOUR)).toBe(true);
  });
});

describe("shouldWriteIdleHeartbeat — main-loop idle-alive throttle (health-sweep finding 4)", () => {
  it("writes on the very first tick (lastWriteAt = 0, i.e. never written)", () => {
    expect(shouldWriteIdleHeartbeat(0, Date.now())).toBe(true);
  });

  it("does NOT write again before the interval elapses — a naturally quiet queue must NOT hammer Redis every 60s", () => {
    const t0 = 1_000_000;
    expect(shouldWriteIdleHeartbeat(t0, t0 + 60_000)).toBe(false); // 60s later
    expect(shouldWriteIdleHeartbeat(t0, t0 + IDLE_HEARTBEAT_INTERVAL_MS - 1)).toBe(false);
  });

  it("writes again once the interval has fully elapsed", () => {
    const t0 = 1_000_000;
    expect(shouldWriteIdleHeartbeat(t0, t0 + IDLE_HEARTBEAT_INTERVAL_MS)).toBe(true);
    expect(shouldWriteIdleHeartbeat(t0, t0 + IDLE_HEARTBEAT_INTERVAL_MS + 60_000)).toBe(true);
  });

  it("the interval is comfortably inside posting-bot's 6h staleness threshold — a quiet queue never goes stale on its own", () => {
    const POSTING_BOT_THRESHOLD_MS = 6 * 60 * 60 * 1000;
    expect(IDLE_HEARTBEAT_INTERVAL_MS).toBeLessThan(POSTING_BOT_THRESHOLD_MS / 4);
  });
});

describe("idle-alive heartbeat — end-to-end main-loop simulation (health-sweep finding 4)", () => {
  // Mirrors exactly what worker/index.ts's scheduled-overdue-recovery cron
  // does every 60s tick — worker/index.ts itself can't be imported in tests
  // (cron/BullMQ/Redis side effects at import time), so this drives the SAME
  // shouldWriteIdleHeartbeat + writeHeartbeat calls the real cron makes.
  async function simulateMainLoopTicks(opts: {
    startAt: number;
    tickCount: number;
    tickIntervalMs: number;
  }): Promise<number> {
    let lastIdleHeartbeatWriteAt = 0;
    let t = opts.startAt;
    for (let i = 0; i < opts.tickCount; i++) {
      if (shouldWriteIdleHeartbeat(lastIdleHeartbeatWriteAt, t)) {
        lastIdleHeartbeatWriteAt = t;
        await writeHeartbeat({
          service: "posting-bot",
          status: "ok",
          lastRunAt: new Date(t).toISOString(),
          message: "Worker alive (idle main-loop tick — no publish activity required)",
        });
      }
      t += opts.tickIntervalMs;
    }
    return t;
  }

  it("a QUIET queue (no publish jobs) with a LIVE process ticking every 60s for 8h produces NO staleness — the idle writes alone keep it fresh", async () => {
    const start = Date.parse("2026-07-11T00:00:00.000Z");
    // 8 hours of 60s ticks — past posting-bot's 6h threshold if idle writes
    // were NOT happening (the exact bug this fix removes).
    const endAt = await simulateMainLoopTicks({
      startAt: start,
      tickCount: 8 * 60, // 8h @ 60s/tick
      tickIntervalMs: 60_000,
    });

    mockHgetall.mockImplementation(() =>
      Promise.resolve(Object.fromEntries(mockStore)),
    );
    // "Now" for the staleness check is the end of the simulated window.
    vi.spyOn(Date, "now").mockReturnValue(endAt);
    try {
      const { services } = await readAllHeartbeats();
      expect(services["posting-bot"]).toBeDefined();
      expect(services["posting-bot"].stale).toBe(false);
    } finally {
      vi.mocked(Date.now).mockRestore?.();
    }
  });

  it("the process GENUINELY stopping (no more ticks at all) still alerts once the 6h threshold passes — this fix does not mask a real outage", async () => {
    const start = Date.parse("2026-07-11T00:00:00.000Z");
    // Only 1 hour of ticks, then the process dies (no more writes at all).
    await simulateMainLoopTicks({
      startAt: start,
      tickCount: 60, // 1h @ 60s/tick
      tickIntervalMs: 60_000,
    });

    mockHgetall.mockImplementation(() =>
      Promise.resolve(Object.fromEntries(mockStore)),
    );
    // Advance "now" 7h past the LAST write with no further ticks — simulates
    // the process having crashed / the replica being gone.
    const sevenHoursLater = start + 60 * 60_000 + 7 * 60 * 60 * 1000;
    vi.spyOn(Date, "now").mockReturnValue(sevenHoursLater);
    try {
      const { services } = await readAllHeartbeats();
      expect(services["posting-bot"].stale).toBe(true);
    } finally {
      vi.mocked(Date.now).mockRestore?.();
    }
  });
});


describe("legacy partial auto refresh is normalized on read only", () => {
  it("shows existing7613/37 as error to both monitor and admin without rewriting Redis", async () => {
    const legacy=hb({service:"auto-refresh-views",message:"76 users, 7613 posts synced, 37 errors"});
    const raw=JSON.stringify(legacy);mockStore.set(legacy.service,raw);mockHgetall.mockResolvedValue({[legacy.service]:raw});
    expect(await readHeartbeat("auto-refresh-views")).toEqual({...legacy,status:"error"});
    expect((await readAllHeartbeats()).services[legacy.service]).toMatchObject({...legacy,status:"error"});
    expect(mockStore.get(legacy.service)).toBe(raw);
  });
  it.each([
    ["auto-refresh-views","76 users, 7613 posts synced, 0 errors"],
    ["auto-refresh-views","unrelated 37 errors in old log"],
    ["inspiration-scraper","76 users, 7613 posts synced, 37 errors"],
  ] as const)("does not reinterpret other messages/services %s %s",async(service,message)=>{
    const value=hb({service,message});mockStore.set(service,JSON.stringify(value));
    expect(await readHeartbeat(service)).toEqual(value);
  });
});

 it("normalization requires the matching hash key and preserves running",async()=>{
   const partial=hb({service:"auto-refresh-views",message:"76 users, 7613 posts synced, 37 errors"});
   mockStore.set("inspiration-scraper",JSON.stringify(partial));
   expect((await readHeartbeat("inspiration-scraper"))?.status).toBe("ok");
   mockStore.set("auto-refresh-views",JSON.stringify({...partial,status:"running"}));
   expect((await readHeartbeat("auto-refresh-views"))?.status).toBe("running");
 });
