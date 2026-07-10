/**
 * Tests for lib/alerts/throttle.ts — distributed per-fingerprint throttle.
 *
 * Contract under test:
 *   - First call within a window → proceed=true, pendingIncrement=0.
 *   - Subsequent calls within the same window → proceed=false.
 *   - First call after the window expires → proceed=true again, with
 *     pendingIncrement = accumulated suppressions from the prior window.
 *   - Redis throws → fail-open (proceed=true, pendingIncrement=0) and
 *     console.error is invoked.
 *
 * Strategy: we mock `ioredis` with an in-memory client that emulates INCR /
 * EXPIRE / GETDEL / GET / DEL semantics, including TTL-based expiry. Each
 * test resets the throttle module's cached client so a fresh mock applies.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── In-memory Redis mock ───────────────────────────────────────────────────

interface MockEntry {
  value: number;
  /** Epoch ms when the key should be considered expired, or null. */
  expiresAt: number | null;
}

const { mockState, ioRedisCtor } = vi.hoisted(() => {
  type State = {
    store: Map<string, { value: number; expiresAt: number | null }>;
    now: number;
    throwOnNextCall: boolean;
    callLog: string[];
    /**
     * Handlers registered via `client.on("error", handler)`. The real
     * ioredis client invokes these when the socket errors (e.g. ECONNREFUSED
     * during an outage); this in-memory mock never emits real socket
     * errors, so tests that want to exercise the handler itself must fetch
     * it from here and invoke it directly.
     */
    errorHandlers: Array<(err: Error) => void>;
  };
  const state: State = {
    store: new Map(),
    now: 1_700_000_000_000,
    throwOnNextCall: false,
    callLog: [],
    errorHandlers: [],
  };

  function reapExpired(): void {
    const t = state.now;
    for (const [k, v] of state.store) {
      if (v.expiresAt !== null && v.expiresAt <= t) state.store.delete(k);
    }
  }

  function maybeThrow(): void {
    if (state.throwOnNextCall) {
      state.throwOnNextCall = false;
      throw new Error("redis-down");
    }
  }

  class MockRedis {
    on(event: string, handler: (...args: unknown[]) => void): this {
      if (event === "error") {
        state.errorHandlers.push(handler as (err: Error) => void);
      }
      return this;
    }
    async connect(): Promise<void> {
      // no-op
    }
    async quit(): Promise<"OK"> {
      return "OK";
    }
    async incr(key: string): Promise<number> {
      maybeThrow();
      state.callLog.push(`incr:${key}`);
      reapExpired();
      const existing = state.store.get(key);
      const next = (existing?.value ?? 0) + 1;
      state.store.set(key, {
        value: next,
        expiresAt: existing?.expiresAt ?? null,
      });
      return next;
    }
    async expire(key: string, seconds: number): Promise<number> {
      maybeThrow();
      state.callLog.push(`expire:${key}:${seconds}`);
      reapExpired();
      const e = state.store.get(key);
      if (!e) return 0;
      e.expiresAt = state.now + seconds * 1000;
      state.store.set(key, e);
      return 1;
    }
    async get(key: string): Promise<string | null> {
      maybeThrow();
      state.callLog.push(`get:${key}`);
      reapExpired();
      const e = state.store.get(key);
      return e ? String(e.value) : null;
    }
    async del(key: string): Promise<number> {
      maybeThrow();
      state.callLog.push(`del:${key}`);
      reapExpired();
      return state.store.delete(key) ? 1 : 0;
    }
    async getdel(key: string): Promise<string | null> {
      maybeThrow();
      state.callLog.push(`getdel:${key}`);
      reapExpired();
      const e = state.store.get(key);
      if (!e) return null;
      state.store.delete(key);
      return String(e.value);
    }
  }

  return {
    mockState: state,
    ioRedisCtor: MockRedis,
  };
});

vi.mock("ioredis", () => ({
  __esModule: true,
  default: ioRedisCtor,
}));

// Import AFTER vi.mock so the throttle module picks up the mock.
import {
  shouldRecordAlert,
  __resetThrottleClientForTests,
  MAX_WRITES_PER_WINDOW,
  WINDOW_SECONDS,
  THROTTLE_KEY_PREFIX,
  PENDING_KEY_PREFIX,
} from "../throttle";

beforeEach(() => {
  mockState.store.clear();
  mockState.now = 1_700_000_000_000;
  mockState.throwOnNextCall = false;
  mockState.callLog = [];
  mockState.errorHandlers = [];
  __resetThrottleClientForTests();
});

afterEach(() => {
  __resetThrottleClientForTests();
});

// ─── Constants sanity ───────────────────────────────────────────────────────

describe("throttle constants", () => {
  it("MAX_WRITES_PER_WINDOW is 1 (one write per window per fingerprint)", () => {
    expect(MAX_WRITES_PER_WINDOW).toBe(1);
  });
  it("WINDOW_SECONDS is 5 seconds", () => {
    expect(WINDOW_SECONDS).toBe(5);
  });
});

// ─── Happy-path semantics ───────────────────────────────────────────────────

describe("shouldRecordAlert — happy path", () => {
  it("first call for an empty key → proceed=true, pendingIncrement=0", async () => {
    const decision = await shouldRecordAlert("fp_one");
    expect(decision).toEqual({ proceed: true, pendingIncrement: 0 });
  });

  it("second call within the window → proceed=false", async () => {
    await shouldRecordAlert("fp_two");
    const decision = await shouldRecordAlert("fp_two");
    expect(decision.proceed).toBe(false);
    expect(decision.pendingIncrement).toBe(0);
  });

  it("Nth call within window → proceed=false; pending counter accumulates", async () => {
    await shouldRecordAlert("fp_three"); // write 1 (allowed)
    await shouldRecordAlert("fp_three"); // write 2 (suppressed, pending=1)
    await shouldRecordAlert("fp_three"); // write 3 (suppressed, pending=2)
    await shouldRecordAlert("fp_three"); // write 4 (suppressed, pending=3)

    // Now expire the window — the next call should proceed AND surface
    // pendingIncrement=3 (the three suppressed occurrences).
    mockState.now += WINDOW_SECONDS * 1000 + 1;

    const decision = await shouldRecordAlert("fp_three");
    expect(decision.proceed).toBe(true);
    expect(decision.pendingIncrement).toBe(3);
  });

  it("after the window TTL expires, the next call proceeds again", async () => {
    await shouldRecordAlert("fp_four");
    expect((await shouldRecordAlert("fp_four")).proceed).toBe(false);

    // Advance past the window — Redis would have evicted the throttle key.
    mockState.now += WINDOW_SECONDS * 1000 + 1;

    const decision = await shouldRecordAlert("fp_four");
    expect(decision.proceed).toBe(true);
  });

  it("isolates throttle state per fingerprint", async () => {
    await shouldRecordAlert("fp_a");
    const a2 = await shouldRecordAlert("fp_a");
    expect(a2.proceed).toBe(false);
    // Different fingerprint should start fresh.
    const b1 = await shouldRecordAlert("fp_b");
    expect(b1.proceed).toBe(true);
  });

  it("sets a TTL on the throttle key on the first call", async () => {
    await shouldRecordAlert("fp_ttl");
    const expireCalls = mockState.callLog.filter((c) =>
      c.startsWith(`expire:${THROTTLE_KEY_PREFIX}fp_ttl`),
    );
    expect(expireCalls.length).toBe(1);
    expect(expireCalls[0]).toContain(`:${WINDOW_SECONDS}`);
  });

  it("empty fingerprint always proceeds (no Redis call)", async () => {
    mockState.callLog = [];
    const decision = await shouldRecordAlert("");
    expect(decision).toEqual({ proceed: true, pendingIncrement: 0 });
    // Should NOT have hit Redis at all for an empty fp.
    expect(mockState.callLog.length).toBe(0);
  });
});

// ─── Pending counter semantics ──────────────────────────────────────────────

describe("shouldRecordAlert — pending counter", () => {
  it("pending counter is drained (GETDEL) on the next allowed write", async () => {
    await shouldRecordAlert("fp_drain"); // allowed; no pending yet
    await shouldRecordAlert("fp_drain"); // suppressed → pending=1
    await shouldRecordAlert("fp_drain"); // suppressed → pending=2

    // Confirm pending key exists with value 2.
    const pendingKey = `${PENDING_KEY_PREFIX}fp_drain`;
    expect(mockState.store.get(pendingKey)?.value).toBe(2);

    // Roll to next window — the next allowed write drains pending=2.
    mockState.now += WINDOW_SECONDS * 1000 + 1;
    const decision = await shouldRecordAlert("fp_drain");
    expect(decision.proceed).toBe(true);
    expect(decision.pendingIncrement).toBe(2);

    // Pending key should be deleted after the drain.
    expect(mockState.store.get(pendingKey)).toBeUndefined();
  });

  it("second allowed write after drain has pendingIncrement=0", async () => {
    await shouldRecordAlert("fp_after"); // allowed
    await shouldRecordAlert("fp_after"); // suppressed → pending=1
    mockState.now += WINDOW_SECONDS * 1000 + 1;
    await shouldRecordAlert("fp_after"); // allowed, drains pending
    // Stay in the same new window — next call is suppressed again, but
    // the pending counter starts fresh at 1.
    const decision = await shouldRecordAlert("fp_after");
    expect(decision.proceed).toBe(false);
    expect(decision.pendingIncrement).toBe(0);
  });
});

// ─── Fail-open on Redis error ───────────────────────────────────────────────

describe("shouldRecordAlert — Redis failure (fail-open)", () => {
  it("returns proceed=true, pendingIncrement=0 and logs to console.error", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    mockState.throwOnNextCall = true;

    const decision = await shouldRecordAlert("fp_redis_down");
    expect(decision).toEqual({ proceed: true, pendingIncrement: 0 });
    expect(consoleErr).toHaveBeenCalled();
    const logMsg = consoleErr.mock.calls[0]?.[0] as string | undefined;
    expect(logMsg).toContain("[alerts/throttle]");
    consoleErr.mockRestore();
  });

  it("does NOT throw on Redis error", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    mockState.throwOnNextCall = true;
    await expect(shouldRecordAlert("fp_no_throw")).resolves.toBeDefined();
    consoleErr.mockRestore();
  });
});

// ─── client.on("error", ...) handler — must be genuinely silent ────────────
//
// Regression guard: the handler's comment claimed "don't log every single
// blip" while the code logged EVERY blip via console.error. On a long-lived
// client during a real Redis outage, ioredis re-emits the 'error' event on
// every retry — unbounded console spam. shouldRecordAlert's own catch block
// (covered above) already logs the user-facing failure once per call; the
// `client.on("error", ...)` handler exists ONLY to stop the unhandled-'error'
// event from crashing the process (Node's default behavior for an
// unhandled 'error' event is to throw). It must never itself log.
describe("throttle client's on('error', ...) handler", () => {
  it("is registered and does not throw when the client emits 'error'", async () => {
    // Force client construction (the handler is registered inside
    // getThrottleClient(), which is called from shouldRecordAlert).
    await shouldRecordAlert("fp_construct_client");
    expect(mockState.errorHandlers.length).toBeGreaterThan(0);

    expect(() => {
      for (const handler of mockState.errorHandlers) {
        handler(new Error("ECONNREFUSED 127.0.0.1:6379"));
      }
    }).not.toThrow();
  });

  it("does NOT call console.error when the client emits 'error' (genuinely silent, not just non-throwing)", async () => {
    await shouldRecordAlert("fp_silent_handler");
    expect(mockState.errorHandlers.length).toBeGreaterThan(0);

    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const handler of mockState.errorHandlers) {
      handler(new Error("read ECONNRESET"));
    }
    expect(consoleErr).not.toHaveBeenCalled();
    consoleErr.mockRestore();
  });
});
