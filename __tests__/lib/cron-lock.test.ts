/**
 * Unit tests for lib/cron-lock.ts
 *
 * Covers:
 *  - Fail-CLOSED on Redis acquisition error (job NOT run, { ran: false } returned)
 *  - Normal "held by another replica" skip (null from SET NX → { ran: false })
 *  - Successful acquire → job runs → token-checked release via Lua
 *  - Heartbeat renewal: RENEW_SCRIPT called while fn() runs; heartbeat stopped on finish
 *  - Token-checked release: Lua RELEASE_SCRIPT called with correct key + token
 *  - Invalid TTL still throws regardless of Redis state
 *
 * No real Redis connection is needed — all ioredis calls are mocked via vi.mock.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── Mock ioredis ────────────────────────────────────────────────────────────
// IORedis is used as `new IORedis(...)`, so the mock must export a class
// (constructor). We stash the inner method stubs at module scope so each test
// can re-configure them via mockResolvedValue / mockRejectedValue.
//
// All mocks use variadic `...args: unknown[]` so TypeScript allows indexing
// into mock.calls[n] as `unknown[]` without tuple-length errors.

// vi.hoisted runs BEFORE the hoisted vi.mock factory, so these stubs are
// initialized when the factory closure executes (avoids the TDZ hazard of
// referencing top-level `const`s from inside a hoisted mock factory).
const { mockSmembers, mockSet, mockEval, mockQuit, mockDisconnect, mockConnect, mockOn } =
  vi.hoisted(() => ({
    mockSmembers: vi.fn((..._args: unknown[]) => Promise.resolve<string[]>([])),
    mockSet: vi.fn((..._args: unknown[]) => Promise.resolve<string | null>(null)),
    mockEval: vi.fn((..._args: unknown[]) => Promise.resolve<unknown>(1)),
    mockQuit: vi.fn(() => Promise.resolve("OK" as string)),
    mockDisconnect: vi.fn(() => undefined),
    mockConnect: vi.fn(() => Promise.resolve(undefined as void)),
    mockOn: vi.fn((_event: string, _cb: unknown) => undefined),
  }));

vi.mock("ioredis", () => {
  class FakeIORedis {
    set = mockSet;
    smembers = mockSmembers;
    eval = mockEval;
    quit = mockQuit;
    disconnect = mockDisconnect;
    connect = mockConnect;
    on = mockOn;
  }
  return { default: FakeIORedis };
});

// Import AFTER mocking so the module picks up our fake client.
// closeCronLock resets the module-level `client` singleton, which lets each
// test start fresh without re-importing.
import {
  withCronLock,
  releaseHeldCronLocks,
  addDailyProgress,
  readDailyProgress,
  closeCronLock,
  markCronLockShuttingDown,
  __resetCronLockShutdownForTests,
  __resetCronLockSkipLogForTests,
} from "@/lib/cron-lock";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Default mock responses for a "happy path" acquire + release cycle. */
function setupHappyPath() {
  mockConnect.mockResolvedValue(undefined);
  mockSet.mockResolvedValue("OK"); // acquired
  mockEval.mockResolvedValue(1); // eval calls (renewal + release) succeed
}

// ─── Setup / teardown ────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  // Use fake timers so setInterval inside startRenewalHeartbeat is controllable.
  vi.useFakeTimers();
  // Default connect/on stubs so getLockClient() doesn't throw.
  mockConnect.mockResolvedValue(undefined);
  mockOn.mockReturnValue(undefined);
  // Fresh skip-log sample state per test — otherwise a prior test's "held by
  // another replica" log would suppress this test's first log too.
  __resetCronLockSkipLogForTests();
  __resetCronLockShutdownForTests();
});

afterEach(async () => {
  // Reset module-level singleton so the next test gets a fresh client.
  mockQuit.mockResolvedValue("OK");
  await closeCronLock();
  vi.useRealTimers();
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("withCronLock — fail-CLOSED on Redis acquisition error", () => {
  it("returns { ran: false } without calling fn when SET throws", async () => {
    mockSet.mockRejectedValue(new Error("ECONNREFUSED"));
    const fn = vi.fn(() => Promise.resolve("result" as string));

    const result = await withCronLock("test-job", 5_000, fn);

    expect(result).toEqual({ ran: false });
    expect(fn).not.toHaveBeenCalled();
  });

  it("does not propagate the Redis error to the caller", async () => {
    mockSet.mockRejectedValue(new Error("Redis timeout"));
    const fn = vi.fn(() => Promise.resolve(undefined as void));

    await expect(withCronLock("test-job", 5_000, fn)).resolves.not.toThrow();
  });

  it("returns { ran: false } when SET throws a non-Error (string thrown)", async () => {
    mockSet.mockRejectedValue("plain string error");
    const fn = vi.fn(() => Promise.resolve(undefined as void));

    const result = await withCronLock("another-job", 5_000, fn);

    expect(result).toEqual({ ran: false });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("withCronLock — held by another replica (normal skip)", () => {
  it("returns { ran: false } without calling fn when SET NX returns null", async () => {
    mockSet.mockResolvedValue(null); // null = lock already held
    const fn = vi.fn(() => Promise.resolve("result" as string));

    const result = await withCronLock("test-job", 5_000, fn);

    expect(result).toEqual({ ran: false });
    expect(fn).not.toHaveBeenCalled();
  });

  it("does not call EVAL (release/renew) when lock was not acquired", async () => {
    mockSet.mockResolvedValue(null);
    const fn = vi.fn(() => Promise.resolve(undefined as void));

    await withCronLock("test-job", 5_000, fn);

    expect(mockEval).not.toHaveBeenCalled();
  });
});

describe("withCronLock — skip-log sampling (health-sweep finding 5)", () => {
  // "held by another replica — skipping" is EXPECTED noise every tick with N
  // replicas (1,610 of 3,006 worker log lines measured in production).
  // Sampled to at most once per lock name per hour.
  it("logs the FIRST skip for a lock name", async () => {
    mockSet.mockResolvedValue(null);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withCronLock("sampled-job", 5_000, vi.fn());
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(String(logSpy.mock.calls[0][0])).toContain(
        '"sampled-job" held by another replica',
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it("SILENTLY skips a SECOND skip for the SAME lock name within the hour — no log line", async () => {
    mockSet.mockResolvedValue(null);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withCronLock("sampled-job", 5_000, vi.fn());
      logSpy.mockClear();
      // 5 minutes later — well within the 1hr sample window.
      vi.setSystemTime(new Date(Date.now() + 5 * 60 * 1000));
      await withCronLock("sampled-job", 5_000, vi.fn());
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it("logs AGAIN once the 1-hour sample window has elapsed", async () => {
    mockSet.mockResolvedValue(null);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withCronLock("sampled-job", 5_000, vi.fn());
      logSpy.mockClear();
      // 61 minutes later — past the 1hr window.
      vi.setSystemTime(new Date(Date.now() + 61 * 60 * 1000));
      await withCronLock("sampled-job", 5_000, vi.fn());
      expect(logSpy).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("samples INDEPENDENTLY per lock name — a fresh name always logs its own first skip", async () => {
    mockSet.mockResolvedValue(null);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withCronLock("job-a", 5_000, vi.fn());
      logSpy.mockClear();
      await withCronLock("job-b", 5_000, vi.fn());
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(String(logSpy.mock.calls[0][0])).toContain('"job-b"');
    } finally {
      logSpy.mockRestore();
    }
  });

  it("a SUCCESSFUL acquire never touches the skip-log sampler (only the not-acquired path logs)", async () => {
    setupHappyPath();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withCronLock("acquired-job", 5_000, vi.fn(() => Promise.resolve(undefined)));
      const skipLogs = logSpy.mock.calls.filter((c) =>
        String(c[0]).includes("held by another replica"),
      );
      expect(skipLogs).toHaveLength(0);
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe("withCronLock — successful acquire and run", () => {
  it("calls fn and returns { ran: true, result } on successful acquire", async () => {
    setupHappyPath();
    const fn = vi.fn(() => Promise.resolve("hello" as string));

    const result = await withCronLock("test-job", 5_000, fn);

    expect(fn).toHaveBeenCalledOnce();
    expect(result).toEqual({ ran: true, result: "hello" });
  });

  it("propagates fn errors to the caller", async () => {
    mockSet.mockResolvedValue("OK");
    mockEval.mockResolvedValue(1);
    const fn = vi.fn(() => Promise.reject(new Error("fn blew up")));

    await expect(withCronLock("test-job", 5_000, fn)).rejects.toThrow("fn blew up");
  });
});

describe("withCronLock — token-checked release (Lua compare-and-delete)", () => {
  it("calls EVAL with the correct key and the same token used for SET", async () => {
    setupHappyPath();
    const fn = vi.fn(() => Promise.resolve(undefined as void));

    await withCronLock("my-lock", 5_000, fn);

    // EVAL must have been called at least once (for the release).
    expect(mockEval).toHaveBeenCalled();

    // Release calls use 4 positional args after `this`: (script, numKeys, key, token).
    // Renewal calls use 5: (script, numKeys, key, token, ttlMs_string).
    // We identify them by argument count.
    const allEvalCalls = mockEval.mock.calls as unknown[][];
    const releaseCalls = allEvalCalls.filter((args) => args.length === 4);
    expect(releaseCalls.length).toBeGreaterThanOrEqual(1);

    const releaseArgs = releaseCalls[0] as unknown[];
    // Key must be "lock:cron:my-lock"
    expect(releaseArgs[2]).toBe("lock:cron:my-lock");

    // Token must match what was passed to SET.
    // set(key, token, "PX", ttlMs, "NX")
    const setArgs = mockSet.mock.calls[0] as unknown[];
    expect(releaseArgs[3]).toBe(setArgs[1]);
  });

  it("does not throw if EVAL (release) fails — lock auto-expires via TTL", async () => {
    mockSet.mockResolvedValue("OK");
    mockEval.mockRejectedValue(new Error("Redis gone"));
    const fn = vi.fn(() => Promise.resolve("done" as string));

    // Should resolve normally even though release failed
    await expect(withCronLock("my-lock", 5_000, fn)).resolves.toEqual({
      ran: true,
      result: "done",
    });
  });
});

describe("withCronLock — lock renewal heartbeat", () => {
  it("calls EVAL with RENEW_SCRIPT args (5 args) on the renewal interval", async () => {
    setupHappyPath();
    // Make fn() hold open until we advance fake timers
    let resolveFn!: () => void;
    const fnDone = new Promise<void>((resolve) => {
      resolveFn = resolve;
    });
    const fn = vi.fn(() => fnDone);

    const lockPromise = withCronLock("long-job", 9_000, fn);

    // Advance by one renewal interval (9000 / 3 = 3000 ms)
    await vi.advanceTimersByTimeAsync(3_100);

    // Renewal calls have 5 args: (script, numKeys, key, token, ttlMs_string)
    const allEvalCalls = mockEval.mock.calls as unknown[][];
    const renewalCalls = allEvalCalls.filter((args) => args.length === 5);
    expect(renewalCalls.length).toBeGreaterThanOrEqual(1);
    // The 5th arg should be the TTL as a string
    expect((renewalCalls[0] as unknown[])[4]).toBe("9000");

    // Finish fn() and wait for the lock to release
    resolveFn();
    await lockPromise;
  });

  it("stops the heartbeat after fn() completes (no new renewal calls after release)", async () => {
    setupHappyPath();
    const fn = vi.fn(() => Promise.resolve("fast" as string));

    await withCronLock("fast-job", 9_000, fn);
    const callsAfterRelease = mockEval.mock.calls.length;

    // Advance well past several renewal intervals — no new EVAL calls.
    await vi.advanceTimersByTimeAsync(30_000);

    expect(mockEval.mock.calls.length).toBe(callsAfterRelease);
  });

  it("stops renewing when the token is no longer ours (renewal returns 0)", async () => {
    mockSet.mockResolvedValue("OK");
    // Renewal (5-arg eval) returns 0; release (4-arg eval) returns 1.
    mockEval.mockImplementation(async (...args: unknown[]) => {
      if (args.length === 5) return 0; // renewal: lock no longer ours
      return 1; // release
    });

    let resolveFn!: () => void;
    const fnDone = new Promise<void>((resolve) => {
      resolveFn = resolve;
    });
    const fn = vi.fn(() => fnDone);

    const lockPromise = withCronLock("long-job", 9_000, fn);

    // Fire the first renewal interval
    await vi.advanceTimersByTimeAsync(3_100);
    // Fire several more intervals — heartbeat should have self-cancelled
    await vi.advanceTimersByTimeAsync(15_000);

    const renewalCalls = (mockEval.mock.calls as unknown[][]).filter(
      (args) => args.length === 5,
    );
    // Only one renewal call should have happened (the one that returned 0)
    expect(renewalCalls.length).toBe(1);

    resolveFn();
    await lockPromise;
  });
});

describe("withCronLock — invalid TTL", () => {
  it("throws for NaN TTL", async () => {
    await expect(withCronLock("x", NaN, async () => {})).rejects.toThrow(
      /invalid ttlMs/,
    );
  });

  it("throws for zero TTL", async () => {
    await expect(withCronLock("x", 0, async () => {})).rejects.toThrow(
      /invalid ttlMs/,
    );
  });

  it("throws for negative TTL", async () => {
    await expect(withCronLock("x", -1, async () => {})).rejects.toThrow(
      /invalid ttlMs/,
    );
  });
});


describe("held locks and daily progress", () => {
  const OPT_IN = { releaseOnShutdown: true };

  it("at shutdown releases only opted-in locks; others stay held until their TTL", async () => {
    setupHappyPath();
    let finishMoney!: () => void;
    let finishViews!: () => void;
    const money = withCronLock("escrow-disburse", 30_000, () => new Promise<void>(resolve => { finishMoney = resolve; }));
    const views = withCronLock("auto-refresh-views", 30_000, () => new Promise<void>(resolve => { finishViews = resolve; }), OPT_IN);
    await Promise.resolve();
    mockEval.mockClear();
    expect(await releaseHeldCronLocks()).toBe(1);
    expect(mockEval).toHaveBeenCalledTimes(1);
    expect(mockEval.mock.calls[0][2]).toBe("lock:cron:auto-refresh-views");
    finishMoney(); finishViews(); await Promise.all([money, views]);
  });

  it.each([false, true])("clears the held map when the body throws=%s", async throws => {
    setupHappyPath();
    const run = withCronLock("held-map", 30_000, async () => {
      if (throws) throw new Error("body failed");
      return 1;
    }, OPT_IN);
    if (throws) await expect(run).rejects.toThrow("body failed"); else await run;
    mockEval.mockClear();
    expect(await releaseHeldCronLocks()).toBe(0);
    expect(mockEval).not.toHaveBeenCalled();
  });

  it.each([false, true])("token-checks shutdown releases when ownership changed=%s", async changed => {
    setupHappyPath();
    let storedToken = "";
    mockSet.mockImplementation(async (...args) => { storedToken = String(args[1]); return "OK"; });
    mockEval.mockImplementation(async (...args) => {
      expect(args[0]).toContain('redis.call("GET", KEYS[1]) == ARGV[1]');
      expect(args[0]).toContain('redis.call("DEL", KEYS[1])');
      if (args[3] !== storedToken) return 0;
      storedToken = "";
      return 1;
    });
    let finish!: () => void;
    const run = withCronLock("held-map", 30_000, () => new Promise<void>(resolve => { finish = resolve; }), OPT_IN);
    await Promise.resolve();
    const acquiredToken = storedToken;
    if (changed) storedToken = "another-owner";
    expect(await releaseHeldCronLocks()).toBe(changed ? 0 : 1);
    expect(mockEval.mock.calls[0][2]).toBe("lock:cron:held-map");
    expect(mockEval.mock.calls[0][3]).toBe(acquiredToken);
    expect(storedToken).toBe(changed ? "another-owner" : "");
    expect(await releaseHeldCronLocks()).toBe(0);
    finish(); await run;
    expect(storedToken).toBe(changed ? "another-owner" : "");
  });

  it("releases all held locks concurrently and swallows command failures", async () => {
    setupHappyPath();
    let finishA!: () => void;
    let finishB!: () => void;
    const a = withCronLock("a", 30_000, () => new Promise<void>(resolve => { finishA = resolve; }), OPT_IN);
    const b = withCronLock("b", 30_000, () => new Promise<void>(resolve => { finishB = resolve; }), OPT_IN);
    await Promise.resolve();
    mockEval.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(1);
    await expect(releaseHeldCronLocks()).resolves.toBe(1);
    expect(mockEval).toHaveBeenCalledTimes(2);
    finishA(); finishB(); await Promise.all([a, b]);
  });

  it("does not forget a newer same-process owner when an older body finishes", async () => {
    setupHappyPath();
    let finishA!: () => void;
    let finishB!: () => void;
    const a = withCronLock("same", 30_000, () => new Promise<void>(resolve => { finishA = resolve; }), OPT_IN);
    await Promise.resolve();
    const b = withCronLock("same", 30_000, () => new Promise<void>(resolve => { finishB = resolve; }), OPT_IN);
    await Promise.resolve();
    const tokenB = mockSet.mock.calls[1][1];
    finishA(); await a;
    mockEval.mockClear();
    expect(await releaseHeldCronLocks()).toBe(1);
    expect(mockEval.mock.calls[0][3]).toBe(tokenB);
    finishB(); await b;
  });

  it("uses a separate daily SET with an atomic 36 hour expiry and the same key for reads", async () => {
    mockEval.mockResolvedValue(1);
    await addDailyProgress("views", "2026-11-05", "user-a");
    expect(mockEval).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('redis.call("SADD", KEYS[1], ARGV[1])'),
      1, "progress:cron:views:2026-11-05", "user-a", String(36 * 60 * 60),
    );
    expect(mockEval.mock.calls[0][0]).toContain('redis.call("EXPIRE", KEYS[1], ARGV[2])');
    mockSmembers.mockResolvedValueOnce(["user-a", "user-b"]);
    expect(await readDailyProgress("views", "2026-11-05")).toEqual(new Set(["user-a", "user-b"]));
    expect(mockSmembers).toHaveBeenCalledWith("progress:cron:views:2026-11-05");
  });

  it("fails open on progress read and write failures", async () => {
    mockSmembers.mockRejectedValueOnce(new Error("timeout"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await readDailyProgress("views", "2026-11-05")).toEqual(new Set());
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('readDailyProgress("views") failed'));
    } finally { warn.mockRestore(); }
    mockEval.mockRejectedValueOnce(new Error("timeout"));
    await expect(addDailyProgress("views", "2026-11-05", "user-a")).resolves.toBeUndefined();
  });

  it("after shutdown starts, skips new locks without SET but still releases a lock held before", async () => {
    setupHappyPath();
    let finish!: () => void;
    const held = withCronLock("before", 30_000, () => new Promise<void>(resolve => { finish = resolve; }), OPT_IN);
    await Promise.resolve();
    const heldToken = mockSet.mock.calls[0][1];
    markCronLockShuttingDown();
    mockSet.mockClear();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const fn = vi.fn(async () => 1);
      await expect(withCronLock("after", 30_000, fn)).resolves.toEqual({ ran: false });
      await expect(withCronLock("after-2", 30_000, fn)).resolves.toEqual({ ran: false });
      expect(fn).not.toHaveBeenCalled();
      expect(mockSet).not.toHaveBeenCalled();
      expect(log.mock.calls.filter(c => String(c[0]).includes("shutting down"))).toHaveLength(1);
    } finally { log.mockRestore(); }
    mockEval.mockClear();
    expect(await releaseHeldCronLocks()).toBe(1);
    expect(mockEval).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('redis.call("DEL", KEYS[1])'), 1, "lock:cron:before", heldToken);
    finish(); await held;
  });

  it("renews a 30 minute lease every ten minutes until the body completes", async () => {
    setupHappyPath();
    let finish!: () => void;
    const run = withCronLock("views", 30 * 60_000, () => new Promise<void>(resolve => { finish = resolve; }));
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(mockEval).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mockEval).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("PEXPIRE"), 1, "lock:cron:views", mockSet.mock.calls[0][1], String(30 * 60_000));
    finish(); await run;
  });
});
