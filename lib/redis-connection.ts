/**
 * Single source of truth for the Redis connection options used by BullMQ.
 *
 * Previously every queue + worker file (~10 of them) carried its own slightly
 * different copy of this function — some included `username`, some set
 * `maxRetriesPerRequest`, some didn't (architecture P2-1). The inconsistency
 * was a latent bug: BullMQ **Workers** require `maxRetriesPerRequest: null`,
 * but several worker files omitted it.
 *
 * Parsed URL options are used (rather than passing the URL string) to avoid
 * ioredis version conflicts with BullMQ's bundled copy.
 *
 *  - `getRedisConnection()`     — for BullMQ `Queue` producers.
 *  - `getWorkerConnection()`    — for BullMQ `Worker` consumers; adds the
 *                                 required `maxRetriesPerRequest: null`.
 */

import { isProductionRedisEnv } from "@/lib/redis-namespace";

interface RedisConnectionOptions {
  host: string;
  port: number;
  password?: string;
  username?: string;
  tls?: Record<string, never>;
}

/** Connection options for a BullMQ `Queue` (producer side). */
export function getRedisConnection(): RedisConnectionOptions {
  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    username: parsed.username || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
  };
}

/**
 * Connection options for a BullMQ `Worker` (consumer side). BullMQ requires
 * `maxRetriesPerRequest: null` on worker connections — without it the worker
 * can crash on a transient Redis blip instead of retrying.
 */
export function getWorkerConnection(): RedisConnectionOptions & {
  maxRetriesPerRequest: null;
} {
  return { ...getRedisConnection(), maxRetriesPerRequest: null };
}

/**
 * BullMQ key namespace ("prefix"), derived HERE and nowhere else.
 *
 * `.env.local` pairs the LOCAL database with PRODUCTION Redis, so before this
 * existed a local dev server enqueued into the same `bull:*` keyspace the
 * Railway worker consumes: the worker picked the job up, looked the row up in
 * the PRODUCTION database, and failed ("Video not found") — and for
 * `publish-post` it would have been a real publish driven by a laptop.
 *
 * Production (Vercel production + the Railway worker services) keeps BullMQ's
 * DEFAULT `bull`, so nothing already queued is stranded and no migration is
 * needed. EVERY other environment — local dev, Vercel preview, an unrecognised
 * host with neither marker — resolves to `bull-dev`, invisible to production's
 * consumers. The default is the SAFE one: production is opt-in via a marker
 * only the real platforms set, never a hand-maintained flag.
 *
 * The environment check itself lives in `lib/redis-namespace.ts` and is
 * shared with `getKeyPrefix()`, which namespaces every NON-BullMQ key (cron
 * locks, rate limits, dedup markers, vendor budget counters). One function
 * decides what environment this is; the two namespaces cannot disagree.
 *
 * Producers (`lib/queue.ts`, `lib/portfolio/queue.ts`) and consumers
 * (`worker/*`) both call THIS function, so the two sides cannot disagree — a
 * disagreement would be a job that vanishes silently, strictly worse than the
 * loud failure it replaced.
 */
export function getQueuePrefix(): string {
  const isProduction = isProductionRedisEnv();
  return isProduction ? "bull" : "bull-dev";
}
