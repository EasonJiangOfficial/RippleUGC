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
