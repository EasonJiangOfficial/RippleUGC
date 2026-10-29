/**
 * Tests for lib/rate-limit.ts — Redis-backed sliding window rate limiter.
 *
 * The module exports:
 *   - checkRateLimit(key, { maxRequests, windowSec }) → { allowed, remaining, retryAfterSec }
 *   - getClientIp(req) → string
 */
import { describe, it, expect, beforeEach, vi, afterEach, beforeAll } from "vitest";

// Reset the module-local Redis client between fixtures and mocked siblings.

async function freshImport() {
  vi.resetModules();
  vi.useRealTimers();
  const mod = await import("@/lib/rate-limit");
  return mod;
}

// Explicit guarded opt-in: the default unit gate needs no Redis server.
const REAL_REDIS = process.env.QA_REAL_REDIS_TESTS === "1";
describe.skipIf(!REAL_REDIS)("checkRateLimit (real local Redis)", () => {
  let client: ReturnType<typeof import("@/lib/rate-limit").sharedRedis> | undefined;
  let prefix: string;
  const keys = new Set<string>();
  const key = (name: string) => { const value = `${prefix}:${name}`; keys.add(`rl:${value}`); return value; };
  beforeAll(() => {
    expect(process.env.QA_GUARD, "Requires the unchanged QA safety preload").toBeTruthy();
    const url = new URL(process.env.REDIS_URL!);
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(url.hostname);
    expect(url.port).toBe(process.env.QA_REDIS_PORT);
  });
  beforeEach(() => { prefix = `qa-rate-limit-${crypto.randomUUID()}`; keys.clear(); });
  async function realImport() {
    const mod = await freshImport();
    client = mod.sharedRedis();
    expect(await client.ping()).toBe("PONG");
    return mod;
  }
  afterEach(async () => {
    vi.restoreAllMocks();
    if (client) {
      try { if (keys.size) await client.del(...keys); }
      finally { await client.quit(); client = undefined; }
    }
    vi.useRealTimers();
    vi.resetModules();
  });

  it("allows the first request and reports remaining = maxRequests - 1", async () => {
    const { checkRateLimit } = await realImport();
    const result = await checkRateLimit(key("ip-1"), { maxRequests: 5, windowSec: 60 });
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(4);
    expect(result.retryAfterSec).toBe(0);
  });

  it("allows up to maxRequests in a window", async () => {
    const { checkRateLimit } = await realImport();
    const opts = { maxRequests: 3, windowSec: 60 };

    const r1 = await checkRateLimit(key("ip-2"), opts);
    const r2 = await checkRateLimit(key("ip-2"), opts);
    const r3 = await checkRateLimit(key("ip-2"), opts);

    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(2);
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(1);
    expect(r3.allowed).toBe(true);
    expect(r3.remaining).toBe(0);
  });

  it("rejects the N+1 request", async () => {
    const { checkRateLimit } = await realImport();
    const opts = { maxRequests: 2, windowSec: 60 };

    await checkRateLimit(key("ip-3"), opts);
    await checkRateLimit(key("ip-3"), opts);
    const r3 = await checkRateLimit(key("ip-3"), opts);

    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);
    expect(r3.retryAfterSec).toBeGreaterThan(0);
  });

  it("allows requests again after the window expires", async () => {
    const { checkRateLimit } = await realImport();
    const opts = { maxRequests: 1, windowSec: 10 };

    const r1 = await checkRateLimit(key("ip-4"), opts);
    expect(r1.allowed).toBe(true);

    const r2 = await checkRateLimit(key("ip-4"), opts);
    expect(r2.allowed).toBe(false);

    // Advance time past the window
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);

    const r3 = await checkRateLimit(key("ip-4"), opts);
    expect(r3.allowed).toBe(true);
    expect(r3.remaining).toBe(0); // maxRequests - 1 = 0
  });

  it("different keys have independent limits", async () => {
    const { checkRateLimit } = await realImport();
    const opts = { maxRequests: 1, windowSec: 60 };

    const rA = await checkRateLimit(key("ip-a"), opts);
    const rB = await checkRateLimit(key("ip-b"), opts);

    expect(rA.allowed).toBe(true);
    expect(rB.allowed).toBe(true);

    // Both are now exhausted
    const rA2 = await checkRateLimit(key("ip-a"), opts);
    const rB2 = await checkRateLimit(key("ip-b"), opts);
    expect(rA2.allowed).toBe(false);
    expect(rB2.allowed).toBe(false);
  });

  it("retryAfterSec is positive and <= windowSec when limited", async () => {
    const { checkRateLimit } = await realImport();
    const opts = { maxRequests: 1, windowSec: 30 };

    await checkRateLimit(key("ip-5"), opts);
    const r = await checkRateLimit(key("ip-5"), opts);

    expect(r.retryAfterSec).toBeGreaterThan(0);
    expect(r.retryAfterSec).toBeLessThanOrEqual(30);
  });
});

describe("peekRateLimit (non-consuming)", () => {
  // peek must report whether the key is already over its limit WITHOUT adding a
  // new entry — it's the read used by the 2FA continuation calls (/2fa/verify,
  // authorize) so one login isn't triple-counted, while still honouring a limit
  // already tripped by /2fa/start. We mock ioredis so it runs without a server.
  afterEach(() => {
    // Clear the ioredis mock registration AND the cached module graph so the
    // fake never leaks into sibling test files that import @/lib/rate-limit for
    // real (e.g. the credentials suite running in the same worker).
    vi.doUnmock("ioredis");
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  async function withFakeRedis(state: {
    zcard: number;
    oldestScore?: number;
    throws?: boolean;
  }) {
    vi.resetModules();
    const zadd = vi.fn();
    // A real class so `new IORedis(...)` in getRedis() constructs cleanly.
    class FakeRedis {
      on() {}
      async zremrangebyscore() {
        if (state.throws) throw new Error("redis down");
        return 0;
      }
      async zcard() {
        return state.zcard;
      }
      async zrange() {
        return state.oldestScore ? ["member", String(state.oldestScore)] : [];
      }
      zadd(...args: unknown[]) {
        return zadd(...args);
      }
      async eval() {
        return [1, 1, "0"];
      }
      async expire() {
        return 1;
      }
    }
    vi.doMock("ioredis", () => ({ default: FakeRedis }));
    const mod = await import("@/lib/rate-limit");
    return { mod, zadd };
  }

  it("allows when under the limit and never records a new entry (no zadd)", async () => {
    const { mod, zadd } = await withFakeRedis({ zcard: 3 });
    const r = await mod.peekRateLimit("login:a@b.com", {
      maxRequests: 10,
      windowSec: 900,
      failClosed: true,
    });
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(7);
    expect(zadd).not.toHaveBeenCalled();
  });

  // The coach play route's failure markers are 1-entry windows read by a peek
  // (lib/org/post-playback.ts): a key nothing ever wrote must read as NOT
  // blocked, or no Instagram post would ever be fetched (lane 6, 2026-10-29).
  it("a never-written 1-entry marker (zcard 0) peeks as allowed", async () => {
    const { mod, zadd } = await withFakeRedis({ zcard: 0 });
    const r = await mod.peekRateLimit("org-post-video-scrape-failed:pp-1", {
      maxRequests: 1,
      windowSec: 86_400,
    });
    expect(r).toEqual({ allowed: true, remaining: 1, retryAfterSec: 0 });
    expect(zadd).not.toHaveBeenCalled();
  });

  it("denies when already at/over the limit (honours a limit start tripped)", async () => {
    const { mod } = await withFakeRedis({
      zcard: 10,
      oldestScore: Date.now(),
    });
    const r = await mod.peekRateLimit("login:a@b.com", {
      maxRequests: 10,
      windowSec: 900,
      failClosed: true,
    });
    expect(r.allowed).toBe(false);
    expect(r.retryAfterSec).toBeGreaterThan(0);
  });

  it("fails CLOSED on a Redis error when failClosed is set", async () => {
    const { mod } = await withFakeRedis({ zcard: 0, throws: true });
    const r = await mod.peekRateLimit("login:a@b.com", {
      maxRequests: 10,
      windowSec: 900,
      failClosed: true,
    });
    expect(r.allowed).toBe(false);
  });

  it("fails OPEN on a Redis error when failClosed is not set", async () => {
    const { mod } = await withFakeRedis({ zcard: 0, throws: true });
    const r = await mod.peekRateLimit("login:a@b.com", {
      maxRequests: 10,
      windowSec: 900,
    });
    expect(r.allowed).toBe(true);
  });
});

describe("getClientIp", () => {
  // Audit scenarios P2-2: getClientIp must only trust `x-real-ip` (set by
  // the trusted reverse proxy). `x-forwarded-for` is client-controllable and
  // must NOT be used for security-sensitive rate-limit keys.
  it("uses x-real-ip", async () => {
    const { getClientIp } = await freshImport();
    const req = new Request("http://localhost", {
      headers: { "x-real-ip": "10.0.0.1" },
    });
    expect(getClientIp(req)).toBe("10.0.0.1");
  });

  it("does NOT trust x-forwarded-for — returns 'unknown' when it is the only header", async () => {
    const { getClientIp } = await freshImport();
    const req = new Request("http://localhost", {
      headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
    });
    expect(getClientIp(req)).toBe("unknown");
  });

  it("returns 'unknown' when no IP headers present", async () => {
    const { getClientIp } = await freshImport();
    const req = new Request("http://localhost");
    expect(getClientIp(req)).toBe("unknown");
  });

  it("x-real-ip wins even when a forged x-forwarded-for is also present", async () => {
    const { getClientIp } = await freshImport();
    const req = new Request("http://localhost", {
      headers: {
        "x-real-ip": "10.0.0.1",
        "x-forwarded-for": "9.8.7.6",
      },
    });
    expect(getClientIp(req)).toBe("10.0.0.1");
  });
});
