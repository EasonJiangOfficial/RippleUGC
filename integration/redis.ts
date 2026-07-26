/**
 * Real-Redis / real-BullMQ test harness — shared connection opts + safety rails.
 *
 * WHY THIS EXISTS (#75): every payout dispatch rides BullMQ, the dependency
 * jumped 5.34 -> 5.81 (47 minor versions), and until this file landed the repo
 * had **zero** tests that exercised a real BullMQ instance — all 15 suites that
 * touch it call `vi.mock("bullmq")`, so a behavioural change in the library was
 * structurally invisible. Mocks cannot prove "a payout job runs exactly once".
 *
 * SAFETY — three independent gates, because `.env.local` in this repo holds a
 * REAL production `REDIS_URL` (Railway) and BullMQ's `obliterate()` deletes
 * every key of a queue:
 *
 *   1. LOOPBACK ONLY. `assertSafeTestRedisUrl` refuses any non-loopback host and
 *      refuses `rediss://` outright — a production Redis is always a remote TLS
 *      host, so it can never be reached from here even if REDIS_URL leaks in.
 *   2. NON-DEFAULT PORT by default (63799, not 6379) so a developer's own local
 *      Redis is not the default target.
 *   3. NAMESPACED KEYS + NO FLUSH. Every test queue gets a per-run unique BullMQ
 *      `prefix` (see `testPrefix`), and cleanup is `queue.obliterate()` scoped to
 *      that prefix. This suite NEVER issues FLUSHALL/FLUSHDB, so even if it were
 *      somehow pointed at a shared Redis it could only ever delete its own keys.
 */
import type { RedisOptions } from "ioredis";

/**
 * Port 63799, NOT 6379 — mirrors the docker-compose.test.yml choice of Postgres
 * 5433-not-5432, so this never collides with (or destroys) a developer's real
 * local Redis. `integration/redis-global-setup.ts` boots a disposable
 * `redis-server` here when `REDIS_TEST_URL` is not already set.
 */
export const DEFAULT_LOCAL_TEST_REDIS_URL = "redis://127.0.0.1:63799";

/**
 * Hosts accepted as "obviously a disposable test Redis": loopback + the docker /
 * GitHub-Actions service-container name. Anything else (a cloud host such as
 * Railway or Upstash) is refused.
 */
const ALLOWED_TEST_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "0.0.0.0",
  "redis",
]);

/**
 * Throw unless `url` is unmistakably a disposable local/CI Redis.
 *
 * Fail-closed is the only safe default: this suite creates and obliterates
 * BullMQ queues, and the production Redis holds live payout jobs.
 */
export function assertSafeTestRedisUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "[integration/redis] REDIS_TEST_URL is not a valid URL — refusing to run.",
    );
  }

  // A managed/production Redis is effectively always TLS. Refuse the scheme
  // outright rather than relying on the host check alone.
  if (parsed.protocol === "rediss:") {
    throw new Error(
      "[integration/redis] refusing to run against a TLS (rediss://) Redis — " +
        "that is a managed/production instance, never a disposable test one.",
    );
  }
  if (parsed.protocol !== "redis:") {
    throw new Error(
      `[integration/redis] refusing to run against unsupported scheme "${parsed.protocol}".`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_TEST_HOSTS.has(host)) {
    throw new Error(
      `[integration/redis] refusing to run against non-local Redis host "${host}". ` +
        "The BullMQ integration suite only runs against the disposable local " +
        "redis-server / CI service container. See docs/integration-tests.md.",
    );
  }
}

/** Resolve (and safety-check) the test Redis URL. Throws if it looks like prod. */
export function resolveTestRedisUrl(): string {
  const url = process.env.REDIS_TEST_URL?.trim() || DEFAULT_LOCAL_TEST_REDIS_URL;
  assertSafeTestRedisUrl(url);
  return url;
}

/**
 * BullMQ `connection` options for a **Queue** (producer side) bound to the test
 * Redis. Deliberately mirrors the shape `lib/redis-connection.ts` builds for
 * production (parsed URL fields rather than a URL string, to avoid ioredis
 * version conflicts with BullMQ's bundled copy).
 */
export function testQueueConnection(): RedisOptions {
  const parsed = new URL(resolveTestRedisUrl());
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
  };
}

/**
 * BullMQ `connection` options for a **Worker** (consumer side).
 *
 * `maxRetriesPerRequest: null` matches `getWorkerConnection()` in
 * `lib/redis-connection.ts`. NOTE: production's payout workers currently pass
 * `getRedisConnection()` (which omits this) — `bullmq-payout-config.redis.test.ts`
 * pins the observed 5.81 behaviour that makes that benign.
 */
export function testWorkerConnection(): RedisOptions & {
  maxRetriesPerRequest: null;
} {
  return { ...testQueueConnection(), maxRetriesPerRequest: null };
}

let prefixCounter = 0;

/**
 * A per-run, per-call unique BullMQ key prefix.
 *
 * Two jobs: (a) files/tests cannot see each other's queues even when they reuse
 * a queue NAME, and (b) cleanup can never reach a key this suite did not create,
 * which is what lets us avoid FLUSHDB entirely.
 */
export function testPrefix(label: string): string {
  prefixCounter += 1;
  return `bullmq-it:${process.pid}:${Date.now().toString(36)}:${prefixCounter}:${label}`;
}
