/**
 * Tests for lib/worker-heartbeat.ts's staleness computation, focused on
 * health-sweep finding 4's threshold adjustment: `va-trend-alerts` runs
 * exactly ONCE/24h (cron "0 6 * * *") behind a distributed cron-lock across 3
 * replicas. The OLD 25h threshold gave only a 1h margin over that exact 24h
 * cadence — ordinary node-cron drift, a replica restart shortly after a run,
 * or lock contention on a given day tripped a false CRITICAL "worker down"
 * (measured occurrenceCount 92) even though the process was fine. Widened to
 * 27h (a 3h margin) so normal scheduling jitter doesn't false-positive while
 * a genuine outage still alerts promptly.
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

describe("readAllHeartbeats — va-trend-alerts staleness threshold (health-sweep finding 4)", () => {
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

  it("a va-trend-alerts heartbeat 26h old is NOT stale (would have been stale under the old 25h threshold)", async () => {
    const lastRunAt = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
    mockHgetall.mockResolvedValue({
      "va-trend-alerts": JSON.stringify(hb({ service: "va-trend-alerts", lastRunAt })),
    });
    const { services } = await readAllHeartbeats();
    expect(services["va-trend-alerts"].stale).toBe(false);
  });

  it("a va-trend-alerts heartbeat exactly at the 27h boundary is NOT yet stale", async () => {
    const lastRunAt = new Date(Date.now() - 27 * 60 * 60 * 1000).toISOString();
    mockHgetall.mockResolvedValue({
      "va-trend-alerts": JSON.stringify(hb({ service: "va-trend-alerts", lastRunAt })),
    });
    const { services } = await readAllHeartbeats();
    // age === threshold, and the check is strictly `>` — boundary is fresh.
    expect(services["va-trend-alerts"].stale).toBe(false);
  });

  it("a va-trend-alerts heartbeat past 27h IS stale — a genuine outage still alerts", async () => {
    const lastRunAt = new Date(Date.now() - (27 * 60 * 60 * 1000 + 60_000)).toISOString();
    mockHgetall.mockResolvedValue({
      "va-trend-alerts": JSON.stringify(hb({ service: "va-trend-alerts", lastRunAt })),
    });
    const { services } = await readAllHeartbeats();
    expect(services["va-trend-alerts"].stale).toBe(true);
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
