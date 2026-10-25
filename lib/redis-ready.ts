import type IORedis from "ioredis";

/**
 * Bounded readiness for ioredis clients created with `enableOfflineQueue: false`.
 *
 * Such a client REJECTS any command it cannot write to the socket right now
 * ("Stream isn't writeable and enableOfflineQueue options is false",
 * ioredis `sendCommand`). That is the point of turning the queue off (no stale
 * command waits behind an outage), but it also means a command issued while
 * the handshake is still running, or after the socket died under a client
 * that still says `ready`, fails even though Redis is healthy. On Vercel both
 * happen routinely: every cold instance connects on its first command, and a
 * thawed instance's idle socket may have been dropped while it was frozen.
 *
 * Callers await this before their first command, so they wait for a writable
 * connection instead of queueing or failing, and never longer than `timeoutMs`.
 */
export interface RedisReadyOptions {
  /** Upper bound on the wait. */
  timeoutMs: number;
  /** Prefix for the rejection messages, e.g. "Capacity Redis". */
  label: string;
}

type StreamLike = { writable?: boolean; _writableState?: { ended?: boolean } };

/**
 * True when ioredis would write a command to the socket now rather than reject
 * it. Mirrors the writability check in ioredis 5 `Redis.sendCommand`.
 */
export function isRedisWritable(redis: IORedis): boolean {
  if (redis.status !== "ready") return false;
  const stream = (redis as unknown as { stream?: StreamLike | null }).stream;
  if (!stream) return false;
  return stream.writable !== false && stream._writableState?.ended !== true;
}

export function waitForRedisReady(redis: IORedis, { timeoutMs, label }: RedisReadyOptions): Promise<void> {
  if (isRedisWritable(redis)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      redis.off("ready", ready);
      redis.off("end", ended);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => finish();
    const ended = () => finish(new Error(`${label} connection ended before readiness`));
    const timer = setTimeout(() => finish(new Error(`${label} readiness timed out`)), timeoutMs);
    redis.once("ready", ready);
    redis.once("end", ended);
    // A lazy client that has never connected, or one that ended, needs a
    // connect. Any other status already has a connect or reconnect in flight;
    // a second connect() would only reject with "already connecting".
    if (redis.status === "wait" || redis.status === "end") {
      void redis.connect().catch(() => finish(new Error(`${label} connection failed`)));
    }
    // Covers a connection becoming ready while listeners were being installed.
    if (isRedisWritable(redis)) ready();
  });
}
