/**
 * Integration test for the Redis distributed cron lock (architecture P0-2).
 *
 * Runs against a LOOPBACK Redis only. It proves the core horizontal-safety
 * guarantee: when two worker replicas fire the same cron tick concurrently,
 * exactly ONE runs the body and the other skips. It also covers auto-release
 * after `fn`, a held lock blocking, and TTL expiry freeing a stale lock.
 *
 * ⛔ IT USED TO RUN AGAINST WHATEVER `REDIS_URL` POINTED AT, AND ON THIS
 * MACHINE THAT IS PRODUCTION (2026-08-31). `.env.local` pairs a LOCAL database
 * with the PRODUCTION Redis at `junction.proxy.rlwy.net`, and `dotenv/config`
 * above loads it. So every ordinary unit-suite run was opening a connection to
 * production Redis and writing `lock:cron:test-*` keys into it — from a laptop,
 * on a file nobody thought of as an integration test.
 *
 * The rail is now the same one `integration/redis.ts` enforces for the real
 * integration suite: LOOPBACK HOSTS ONLY, and `rediss://` refused outright. A
 * production Redis is always a remote TLS host, so it can no longer be reached
 * from here even if `REDIS_URL` leaks in again.
 *
 * If no loopback Redis is reachable the suite skips itself rather than failing,
 * so CI without Redis stays green — that contract is unchanged.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import IORedis from "ioredis";
import { withCronLock, closeCronLock, getRetryDeadline, setRetryDeadline } from "@/lib/cron-lock";
import { getKeyPrefix } from "@/lib/redis-namespace";

/**
 * Hosts accepted as an obviously-disposable test Redis. Mirrors
 * `ALLOWED_TEST_HOSTS` in `integration/redis.ts`; anything else (Railway,
 * Upstash, any cloud host) is refused.
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "redis"]);

/** Probe Redis once so we can skip cleanly when it is not available. */
async function redisReachable(): Promise<boolean> {
  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  const parsed = new URL(url);
  // ⛔ THE RAIL. Refuse anything that is not loopback, and refuse TLS outright.
  // Skipping is the correct outcome: this is a unit-suite file, and a remote
  // Redis here means production. See the header.
  if (parsed.protocol === "rediss:" || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    return false;
  }
  const probe = new IORedis({
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    username: parsed.username || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    connectTimeout: 3000,
  });
  try {
    await probe.connect();
    await probe.ping();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

let available = false;
/** Direct client used to inspect/clean lock keys outside the helper. */
let inspector: IORedis;

/** Unique lock name per test so parallel CI runs never collide. */
function uniqueName(label: string): string {
  return `test-${label}-${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

beforeAll(async () => {
  available = await redisReachable();
  if (!available) return;
  const parsed = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  inspector = new IORedis({
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    username: parsed.username || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: 2,
    lazyConnect: true,
    // The lock client namespaces its keys per environment
    // (lib/redis-namespace.ts). The inspector reads and writes the SAME keys
    // by their bare names below, so it MUST carry the same prefix — reader and
    // writer disagreeing is exactly the bug the namespace exists to prevent.
    keyPrefix: getKeyPrefix(),
  });
  await inspector.connect();
});

afterAll(async () => {
  if (inspector) {
    await inspector.quit().catch(() => inspector.disconnect());
  }
  await closeCronLock();
});

describe("withCronLock — Redis distributed lock (integration)", () => {
  it("runs fn for exactly ONE of two concurrent callers, the other skips", async () => {
    if (!available) return;
    const name = uniqueName("concurrent");
    let runCount = 0;

    // Two replicas firing the same cron tick at the same instant.
    const body = async () => {
      runCount++;
      // Hold the lock long enough that the other call definitely overlaps.
      await new Promise((r) => setTimeout(r, 200));
      return "did-work";
    };

    const [a, b] = await Promise.all([
      withCronLock(name, 10_000, body),
      withCronLock(name, 10_000, body),
    ]);

    // Exactly one ran the body.
    expect(runCount).toBe(1);
    // Exactly one reported ran:true, the other ran:false.
    const ranFlags = [a.ran, b.ran].sort();
    expect(ranFlags).toEqual([false, true]);
    // The winner returned the body's result; the loser returned undefined.
    const winner = a.ran ? a : b;
    const loser = a.ran ? b : a;
    expect(winner.result).toBe("did-work");
    expect(loser.result).toBeUndefined();

    // Lock was released after the winner finished.
    expect(await inspector.get(`lock:cron:${name}`)).toBeNull();
  });

  it("auto-releases after fn so a later call succeeds", async () => {
    if (!available) return;
    const name = uniqueName("release");

    const first = await withCronLock(name, 10_000, async () => "first");
    expect(first.ran).toBe(true);

    // Lock must be gone immediately after the first call resolves.
    expect(await inspector.get(`lock:cron:${name}`)).toBeNull();

    // A subsequent (non-overlapping) call acquires the freed lock and runs.
    const second = await withCronLock(name, 10_000, async () => "second");
    expect(second.ran).toBe(true);
    expect(second.result).toBe("second");
  });

  it("a currently-held lock blocks a second caller", async () => {
    if (!available) return;
    const name = uniqueName("held");

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    // First caller acquires and holds the lock until we open the gate.
    const heldRun = withCronLock(name, 10_000, async () => {
      await gate;
      return "held-work";
    });

    // Give the first call a moment to acquire the lock.
    await new Promise((r) => setTimeout(r, 100));

    // While it is held, a second caller must skip.
    const blocked = await withCronLock(name, 10_000, async () => "should-not-run");
    expect(blocked.ran).toBe(false);
    expect(blocked.result).toBeUndefined();

    // Let the first caller finish.
    release();
    const held = await heldRun;
    expect(held.ran).toBe(true);
    expect(held.result).toBe("held-work");
  });

  it("TTL expiry frees a stale lock for the next caller", async () => {
    if (!available) return;
    const name = uniqueName("ttl");

    // Simulate a crashed replica: a lock written directly that nobody releases.
    await inspector.set(`lock:cron:${name}`, "crashed-replica-owner", "PX", 400, "NX");

    // Immediately, the lock is held — a caller must skip.
    const blocked = await withCronLock(name, 10_000, async () => "blocked");
    expect(blocked.ran).toBe(false);

    // Wait past the stale lock's TTL.
    await new Promise((r) => setTimeout(r, 600));
    expect(await inspector.get(`lock:cron:${name}`)).toBeNull();

    // Now the next caller acquires the freed lock and runs.
    const recovered = await withCronLock(name, 10_000, async () => "recovered");
    expect(recovered.ran).toBe(true);
    expect(recovered.result).toBe("recovered");
  });

  it("release never deletes a lock re-acquired by another owner after TTL expiry", async () => {
    if (!available) return;
    const name = uniqueName("ownership");

    // Caller A takes a SHORT-TTL lock and runs a body that outlives the TTL.
    const aRun = withCronLock(name, 300, async () => {
      // Outrun the 300ms TTL — the lock will expire mid-run.
      await new Promise((r) => setTimeout(r, 700));
      return "A";
    });

    // Wait until A's lock has expired, then a different owner grabs the key.
    await new Promise((r) => setTimeout(r, 450));
    const stolen = await inspector.set(
      `lock:cron:${name}`,
      "owner-B",
      "PX",
      10_000,
      "NX",
    );
    expect(stolen).toBe("OK"); // B legitimately acquired the expired lock.

    // A now finishes. Its release MUST NOT delete B's lock (different owner).
    const aResult = await aRun;
    expect(aResult.ran).toBe(true);
    expect(await inspector.get(`lock:cron:${name}`)).toBe("owner-B");

    // Clean up B's lock.
    await inspector.del(`lock:cron:${name}`);
  });

  it("a slow invocation's release never deletes a same-process re-acquired lock", async () => {
    if (!available) return;
    // Regression for the per-process vs per-call token bug: invocation A holds
    // a SHORT-TTL lock and overruns it; the SAME process then re-acquires the
    // same lock as invocation B. A's stale release MUST NOT delete B's lock.
    const name = uniqueName("same-process-token");

    const slowA = withCronLock(name, 400, async () => {
      await new Promise((r) => setTimeout(r, 1500)); // outruns the 400ms TTL
      return "A";
    });

    // After A's TTL lapses, the same process re-acquires via invocation B.
    await new Promise((r) => setTimeout(r, 600));
    let bHeld = false;
    const fastB = withCronLock(name, 5_000, async () => {
      bHeld = true;
      // Long enough that B is still running when A's slow body finishes and
      // runs its (stale) release — that release must not touch B's lock.
      await new Promise((r) => setTimeout(r, 1500));
      return "B";
    });

    // Give B time to acquire the freed lock (remote Redis round-trip).
    await new Promise((r) => setTimeout(r, 300));
    expect(bHeld).toBe(true);

    // A finishes — its release must be a no-op against B's distinct token.
    const aResult = await slowA;
    expect(aResult.ran).toBe(true);
    // B's lock must still be present right after A's release ran.
    expect(await inspector.get(`lock:cron:${name}`)).not.toBeNull();

    const bResult = await fastB;
    expect(bResult.ran).toBe(true);
    expect(bResult.result).toBe("B");
  });

  it("does not throw out of the lock layer when fn returns normally", async () => {
    if (!available) return;
    const name = uniqueName("nothrow");
    await expect(
      withCronLock(name, 5_000, async () => 42),
    ).resolves.toEqual({ ran: true, result: 42 });
  });
});

describe("getRetryDeadline / setRetryDeadline — persisted 'do not retry before X' (integration)", () => {
  it("round-trips a deadline through real Redis, and 0 means unset", async () => {
    if (!available) return;
    const name = uniqueName("deadline");
    expect(await getRetryDeadline(name)).toBe(0);

    const until = Date.now() + 60_000;
    await setRetryDeadline(name, until);
    expect(await getRetryDeadline(name)).toBe(until);
  });

  it("is namespaced separately from the mutual-exclusion lock of the same name", async () => {
    if (!available) return;
    const name = uniqueName("shared-name");
    await withCronLock(name, 5_000, async () => "ran");
    // The lock released after fn — its own key must be gone...
    expect(await inspector.get(`lock:cron:${name}`)).toBeNull();
    // ...and a deadline under the SAME logical name is a totally different
    // key, unaffected by the lock ever having existed.
    expect(await getRetryDeadline(name)).toBe(0);
    await setRetryDeadline(name, Date.now() + 5_000);
    expect(await inspector.get(`deadline:cron:${name}`)).not.toBeNull();
  });

  it("the stored key expires on its own (Redis TTL), matching the deadline", async () => {
    if (!available) return;
    const name = uniqueName("ttl");
    await setRetryDeadline(name, Date.now() + 1_000);
    const ttl = await inspector.ttl(`deadline:cron:${name}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(2); // ~1s deadline, rounded up
  });
});
