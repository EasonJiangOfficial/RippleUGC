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
  // vi.hoisted runs before the file's imports are bound.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require("node:events") as typeof import("node:events");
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
    /**
     * How `connect()` behaves. The mock follows real ioredis 5's connection
     * lifecycle (`wait` -> `connecting` -> `ready`) and its offline-queue
     * guard: with `enableOfflineQueue: false` a command issued while the
     * client is not `ready`, or while its socket is no longer writable, is
     * REJECTED with the exact production message
     * (node_modules/ioredis/built/Redis.js, `sendCommand`). "async" (the
     * default) is ready 5 ms later, like a real handshake; "manual" waits for
     * `becomeReady()`; "fail" rejects the connect like ECONNREFUSED.
     */
    connectMode: "async" | "manual" | "fail";
    /** Every client constructed, with the options it was given. */
    clients: Array<{
      options: Record<string, unknown>;
      instance: {
        status: string;
        becomeReady(): void;
        dropSocket(): void;
        listenerCount(event: string): number;
      };
    }>;
  };
  const state: State = {
    store: new Map(),
    now: 1_700_000_000_000,
    throwOnNextCall: false,
    callLog: [],
    errorHandlers: [],
    connectMode: "async",
    clients: [],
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

  class MockRedis extends EventEmitter {
    status = "wait";
    stream: { writable: boolean } | null = null;
    readonly options: Record<string, unknown>;
    constructor(options: Record<string, unknown> = {}) {
      super();
      this.options = options;
      state.clients.push({ options, instance: this });
    }
    on(event: string | symbol, handler: (...args: unknown[]) => void): this {
      if (event === "error") {
        state.errorHandlers.push(handler as (err: Error) => void);
      }
      return super.on(event, handler);
    }
    /** Finish the handshake: the socket is writable and `ready` fires. */
    becomeReady(): void {
      this.stream = { writable: true };
      this.status = "ready";
      this.emit("ready");
    }
    /**
     * The socket died under a `ready` client (a Vercel instance thawed after
     * its idle TCP connection was dropped). ioredis keeps reporting `ready`
     * until its close handler runs, then reconnects (`reconnecting` -> `ready`).
     */
    dropSocket(): void {
      if (this.stream) this.stream.writable = false;
      setTimeout(() => {
        this.status = "reconnecting";
        this.stream = null;
        setTimeout(() => this.becomeReady(), 50);
      }, 0);
    }
    async connect(): Promise<void> {
      if (this.status !== "wait" && this.status !== "end") {
        throw new Error("Redis is already connecting/connected");
      }
      this.status = "connecting";
      if (state.connectMode === "fail") {
        this.status = "reconnecting";
        throw new Error("connect ECONNREFUSED 127.0.0.1:6379");
      }
      if (state.connectMode === "manual") return;
      await new Promise((r) => setTimeout(r, 5));
      this.becomeReady();
    }
    async quit(): Promise<"OK"> {
      this.status = "end";
      return "OK";
    }
    /** ioredis `sendCommand`'s writability check under `enableOfflineQueue: false`. */
    private guard(): void {
      const writable =
        this.status === "ready" && this.stream !== null && this.stream.writable;
      if (!writable && this.options.enableOfflineQueue === false) {
        throw new Error(
          "Stream isn't writeable and enableOfflineQueue options is false",
        );
      }
    }
    async incr(key: string): Promise<number> {
      this.guard();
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
      this.guard();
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
      this.guard();
      maybeThrow();
      state.callLog.push(`get:${key}`);
      reapExpired();
      const e = state.store.get(key);
      return e ? String(e.value) : null;
    }
    async del(key: string): Promise<number> {
      this.guard();
      maybeThrow();
      state.callLog.push(`del:${key}`);
      reapExpired();
      return state.store.delete(key) ? 1 : 0;
    }
    async getdel(key: string): Promise<string | null> {
      this.guard();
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
  THROTTLE_REDIS_TIMEOUT_MS,
  THROTTLE_NOT_READY_COOLDOWN_MS,
} from "../throttle";

beforeEach(() => {
  mockState.store.clear();
  mockState.now = 1_700_000_000_000;
  mockState.throwOnNextCall = false;
  mockState.callLog = [];
  mockState.errorHandlers = [];
  mockState.connectMode = "async";
  mockState.clients = [];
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

// ─── Connection not ready (production: Vercel /api/cron/worker-observer) ────
//
// Regression for the recurring Vercel runtime error
//   "[alerts/throttle] Redis error for fp=…: Stream isn't writeable and
//    enableOfflineQueue options is false"
// The throttle client runs with `enableOfflineQueue: false`, and ioredis
// REJECTS a command issued before the handshake finishes or after the socket
// died. Every cold serverless instance issued its first INCR while the client
// was still `connecting`, so its first alert skipped the throttle (fail-open:
// an unthrottled DB write, the window never opened, the pending count never
// drained) and logged the error above. A thawed instance whose idle socket
// had been dropped hit the same rejection. The client must wait, bounded, for
// a writable connection before issuing a command.
describe("shouldRecordAlert — connection not ready yet", () => {
  it("a cold client's first call waits for the handshake and reaches Redis, with no error logged", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await shouldRecordAlert("fp_cold");
    expect(first).toEqual({ proceed: true, pendingIncrement: 0 });
    expect(mockState.callLog).toContain(`incr:${THROTTLE_KEY_PREFIX}fp_cold`);
    expect(mockState.callLog).toContain(`expire:${THROTTLE_KEY_PREFIX}fp_cold:${WINDOW_SECONDS}`);
    // The first call opened the window, so the second is throttled.
    expect((await shouldRecordAlert("fp_cold")).proceed).toBe(false);
    expect(consoleErr).not.toHaveBeenCalled();
    consoleErr.mockRestore();
  });

  it("a burst on a fresh instance is throttled: concurrent first calls write once", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    const decisions = await Promise.all(
      Array.from({ length: 5 }, () => shouldRecordAlert("fp_burst")),
    );
    const allowed = decisions.filter((d) => d.proceed);
    expect(allowed).toHaveLength(1);
    // Every suppressed occurrence is counted once: either folded into the
    // allowed write (its GETDEL ran after some of the INCRs) or still pending.
    const stillPending = mockState.store.get(`${PENDING_KEY_PREFIX}fp_burst`)?.value ?? 0;
    expect(allowed[0].pendingIncrement + stillPending).toBe(4);
    expect(mockState.clients).toHaveLength(1);
    expect(consoleErr).not.toHaveBeenCalled();
    expect(mockState.clients[0].instance.listenerCount("ready")).toBe(0);
    expect(mockState.clients[0].instance.listenerCount("end")).toBe(0);
    consoleErr.mockRestore();
  });

  it("a socket dropped under a 'ready' client (thawed instance) waits for the reconnect instead of failing open", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    await shouldRecordAlert("fp_thaw"); // warm the client
    const client = mockState.clients[0].instance;
    expect(client.status).toBe("ready");
    mockState.now += WINDOW_SECONDS * 1000 + 1;

    client.dropSocket();
    const decision = await shouldRecordAlert("fp_thaw");
    expect(decision).toEqual({ proceed: true, pendingIncrement: 0 });
    expect(client.status).toBe("ready");
    expect((await shouldRecordAlert("fp_thaw")).proceed).toBe(false);
    expect(consoleErr).not.toHaveBeenCalled();
    consoleErr.mockRestore();
  });

  it("a client that never becomes ready fails open within the bound, logs once, issues no command and leaves no listeners", async () => {
    vi.useFakeTimers();
    try {
      const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
      mockState.connectMode = "manual";
      const pending = shouldRecordAlert("fp_hung");
      await vi.advanceTimersByTimeAsync(THROTTLE_REDIS_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ proceed: true, pendingIncrement: 0 });
      expect(consoleErr).toHaveBeenCalledTimes(1);
      expect(consoleErr.mock.calls[0]?.[0]).toContain("[alerts/throttle]");
      expect(consoleErr.mock.calls[0]?.[0]).toContain("readiness timed out");
      expect(mockState.callLog).toEqual([]);
      const client = mockState.clients[0].instance;
      expect(client.listenerCount("ready")).toBe(0);
      expect(client.listenerCount("end")).toBe(0);
      consoleErr.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("after a failed wait, calls inside the cooldown fail open at once; after it, the recovered client throttles again", async () => {
    vi.useFakeTimers();
    try {
      const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
      mockState.connectMode = "manual";
      const first = shouldRecordAlert("fp_outage");
      await vi.advanceTimersByTimeAsync(THROTTLE_REDIS_TIMEOUT_MS);
      await first;

      // Inside the cooldown: no second bounded wait per alert during an outage.
      let settled = false;
      const second = shouldRecordAlert("fp_outage").then((d) => {
        settled = true;
        return d;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      expect(await second).toEqual({ proceed: true, pendingIncrement: 0 });
      expect(mockState.callLog).toEqual([]);

      // Redis comes back; past the cooldown the throttle works again.
      mockState.clients[0].instance.becomeReady();
      await vi.advanceTimersByTimeAsync(THROTTLE_NOT_READY_COOLDOWN_MS);
      expect((await shouldRecordAlert("fp_outage")).proceed).toBe(true);
      expect((await shouldRecordAlert("fp_outage")).proceed).toBe(false);
      consoleErr.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a refused connect fails open with no unhandled rejection", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      mockState.connectMode = "fail";
      const decision = await shouldRecordAlert("fp_refused");
      expect(decision).toEqual({ proceed: true, pendingIncrement: 0 });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(consoleErr).toHaveBeenCalledTimes(1);
      expect(mockState.callLog).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      consoleErr.mockRestore();
    }
  });

  it("keeps the offline queue off, connects lazily and bounds every command", async () => {
    await shouldRecordAlert("fp_options");
    expect(mockState.clients).toHaveLength(1);
    expect(mockState.clients[0].options).toEqual(
      expect.objectContaining({
        enableOfflineQueue: false,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        commandTimeout: THROTTLE_REDIS_TIMEOUT_MS,
      }),
    );
  });
});
