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
const { mockSet, mockEval, mockQuit, mockDisconnect, mockConnect, mockOn } =
  vi.hoisted(() => ({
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
  closeCronLock,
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
