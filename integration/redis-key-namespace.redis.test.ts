/**
 * Real-Redis proof that the NON-BullMQ keyspace is isolated per environment.
 *
 * The scenario this exists for: `.env.local` points `REDIS_URL` at PRODUCTION
 * Redis, so before `getKeyPrefix()` a laptop running `npm run dev` could take
 * `lock:cron:<name>` — and the REAL production worker would then see the lock
 * held, skip its tick, and believe a sibling replica had it. A silent outage of
 * a scheduled job.
 *
 * Two things are proven here that a unit test cannot:
 *
 *   1. A DEV-namespaced holder of a lock does not block a PRODUCTION-namespaced
 *      holder of the same logical lock (and vice versa), while the lock still
 *      works normally WITHIN one namespace.
 *   2. `keyPrefix` reaches the `KEYS[n]` of `EVAL`. The lock's release is a Lua
 *      compare-and-delete; if the SET were prefixed and the EVAL were not, the
 *      release would target a key that does not exist and the lock would be
 *      held until its TTL — the "lock nobody can release" failure. The TTL
 *      itself is asserted to survive unchanged for the same reason.
 *
 * Runs against the disposable local redis-server booted by
 * `integration/redis-global-setup.ts` (port 63799). NEVER production Redis:
 * `integration/redis.ts` refuses any non-loopback or `rediss://` host.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import IORedis from "ioredis";
import { resolveTestRedisUrl, testQueueConnection } from "./redis";

const TEST_URL = resolveTestRedisUrl();

/** Bare-named inspector — NO keyPrefix, so it sees the real key names. */
let inspector: IORedis;

/** Unique per run so a re-run never inherits a stale key. */
const LOCK = `ns-test-${process.pid}-${Date.now().toString(36)}`;
const RL = `ns-test-rl-${process.pid}-${Date.now().toString(36)}`;

/**
 * Load a FRESH copy of `mod` with the environment markers of the requested
 * environment, and force its lazily-created ioredis client into existence
 * (`warm`) while those markers are still set.
 *
 * The warm-up is not optional. Every client here is built on first USE, not on
 * import, and `keyPrefix` is captured at construction — so restoring the env
 * before the first command would give both copies the same namespace and the
 * test would silently prove nothing. Two module instances is the honest
 * simulation of a laptop and the Railway worker pointed at one Redis.
 */
async function loadAs<T>(
  env: "production" | "dev",
  mod: string,
  warm: (m: T) => Promise<unknown>,
): Promise<T> {
  vi.resetModules();
  const savedVercel = process.env.VERCEL_ENV;
  const savedRailway = process.env.RAILWAY_ENVIRONMENT_NAME;
  delete process.env.VERCEL_ENV;
  delete process.env.RAILWAY_ENVIRONMENT_NAME;
  if (env === "production") process.env.RAILWAY_ENVIRONMENT_NAME = "production";
  try {
    const m = (await import(mod)) as T;
    await warm(m);
    return m;
  } finally {
    if (savedVercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = savedVercel;
    if (savedRailway === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = savedRailway;
  }
}

/** Touching a deadline read is enough to construct the cron-lock client. */
const warmCronLock = (m: CronLock) => m.getRetryDeadline(`warm-${LOCK}`);
const warmRateLimit = (m: RateLimit) => m.sharedRedis().ping();

type CronLock = typeof import("@/lib/cron-lock");
type RateLimit = typeof import("@/lib/rate-limit");

beforeAll(async () => {
  // Every client built below reads REDIS_URL — point it at the disposable
  // loopback instance, never `.env.local`'s production Redis.
  process.env.REDIS_URL = TEST_URL;
  const { host, port } = testQueueConnection();
  inspector = new IORedis({ host: host!, port: port!, lazyConnect: true });
  await inspector.connect();
});

afterAll(async () => {
  // Scoped deletes only — this suite never issues FLUSHDB.
  await inspector
    .del(
      `lock:cron:${LOCK}`,
      `dev:lock:cron:${LOCK}`,
      `rl:${RL}`,
      `dev:rl:${RL}`,
    )
    .catch(() => {});
  await inspector.quit().catch(() => inspector.disconnect());
});

describe("cron lock — a laptop cannot silence the production worker's tick", () => {
  it("a DEV-namespaced holder does not block a PRODUCTION-namespaced holder of the same lock", async () => {
    const dev = await loadAs<CronLock>("dev", "@/lib/cron-lock", warmCronLock);
    const prod = await loadAs<CronLock>("production", "@/lib/cron-lock", warmCronLock);

    let releaseDev = (): void => {};
    const devHeld = new Promise<void>((r) => {
      releaseDev = r;
    });
    let devEntered = (): void => {};
    const devInside = new Promise<void>((r) => {
      devEntered = r;
    });

    // The laptop takes the lock and HOLDS it.
    const devRun = dev.withCronLock(LOCK, 10_000, async () => {
      devEntered();
      await devHeld;
      return "laptop";
    });
    await devInside;

    // Both key names exist independently — different keyspaces, same logical
    // lock.
    expect(await inspector.get(`dev:lock:cron:${LOCK}`)).not.toBeNull();
    expect(await inspector.get(`lock:cron:${LOCK}`)).toBeNull();

    // THE POINT: production's tick still runs while the laptop holds its lock.
    const prodResult = await prod.withCronLock(LOCK, 10_000, async () => {
      // While production holds it, its TTL is live and bounded by the ttlMs it
      // asked for — the namespace change must not lose the expiry.
      const pttl = await inspector.pttl(`lock:cron:${LOCK}`);
      expect(pttl).toBeGreaterThan(0);
      expect(pttl).toBeLessThanOrEqual(10_000);
      return "railway-production";
    });
    expect(prodResult).toEqual({ ran: true, result: "railway-production" });

    // Production released its OWN key. This is the EVAL proof: the release is a
    // Lua compare-and-delete on KEYS[1], so a `keyPrefix` that did not reach
    // EVAL would leave this key behind — a lock nobody can release.
    expect(await inspector.get(`lock:cron:${LOCK}`)).toBeNull();
    // ...and it did NOT delete the laptop's still-held lock.
    expect(await inspector.get(`dev:lock:cron:${LOCK}`)).not.toBeNull();

    releaseDev();
    expect(await devRun).toEqual({ ran: true, result: "laptop" });
    expect(await inspector.get(`dev:lock:cron:${LOCK}`)).toBeNull();

    await Promise.all([dev.closeCronLock(), prod.closeCronLock()]);
  });

  it("WITHIN one namespace the lock still does its job — a second caller skips", async () => {
    const prod = await loadAs<CronLock>("production", "@/lib/cron-lock", warmCronLock);

    let release = (): void => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let entered = (): void => {};
    const inside = new Promise<void>((r) => {
      entered = r;
    });

    const first = prod.withCronLock(LOCK, 10_000, async () => {
      entered();
      await held;
      return "first";
    });
    await inside;

    const second = await prod.withCronLock(LOCK, 10_000, async () => "second");
    expect(second).toEqual({ ran: false });

    release();
    expect(await first).toEqual({ ran: true, result: "first" });
    await prod.closeCronLock();
  });
});

describe("rate limiter — a laptop burns its OWN budget, not production's", () => {
  it("dev and production keep separate sliding windows for the same key", async () => {
    const dev = await loadAs<RateLimit>("dev", "@/lib/rate-limit", warmRateLimit);
    const prod = await loadAs<RateLimit>("production", "@/lib/rate-limit", warmRateLimit);
    const opts = { maxRequests: 1, windowSec: 60 };

    // The laptop spends the single slot in ITS namespace.
    expect((await dev.checkRateLimit(RL, opts)).allowed).toBe(true);
    expect((await dev.checkRateLimit(RL, opts)).allowed).toBe(false);

    // Production's counter is untouched — its first request still gets through.
    expect((await prod.checkRateLimit(RL, opts)).allowed).toBe(true);
    expect((await prod.checkRateLimit(RL, opts)).allowed).toBe(false);

    // Two distinct ZSETs, each holding exactly its own one entry. (The sliding
    // window is driven entirely by EVAL, so this is a second, independent
    // confirmation that keyPrefix reaches a Lua script's KEYS.)
    expect(await inspector.zcard(`dev:rl:${RL}`)).toBe(1);
    expect(await inspector.zcard(`rl:${RL}`)).toBe(1);

    // The window TTL survived the namespacing — a counter with no expiry never
    // resets.
    const ttl = await inspector.ttl(`dev:rl:${RL}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    await Promise.all([
      dev.sharedRedis().quit().catch(() => {}),
      prod.sharedRedis().quit().catch(() => {}),
    ]);
  });
});
