/**
 * Redis Pub/Sub helper for real-time post status events.
 *
 * Separate connections are required because a Redis client in subscribe mode
 * cannot execute other commands.
 */
import IORedis from "ioredis";

let pubClient: IORedis | null = null;

function getRedisUrl(): string {
  return process.env.REDIS_URL || "redis://localhost:6379";
}

function parseRedisOpts(): {
  host: string;
  port: number;
  password: string | undefined;
  tls: Record<string, never> | undefined;
} {
  const parsed = new URL(getRedisUrl());
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
  };
}

export function getPublisher(): IORedis {
  if (!pubClient) {
    pubClient = new IORedis({
      ...parseRedisOpts(),
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
    // Swallow connection-level errors — ioredis emits 'error' on every
    // reconnect blip. Without a listener here, ioredis falls back to its
    // own internal "[ioredis] Unhandled error event" console output on
    // EVERY retry attempt for as long as this (module-level, never-closed)
    // client exists — which, in an environment with no reachable Redis
    // (e.g. CI), fires repeatedly and indefinitely, well after whichever
    // test happened to trigger the connection has finished. That stray,
    // asynchronous console output landing after a vitest worker tears down
    // its environment is exactly what produced the
    // `EnvironmentTeardownError: ... "onUserConsoleLog" was pending` class
    // of unhandled error. Mirrors the same idiom used by every other
    // ioredis client in this codebase (lib/cron-lock.ts, lib/oauth-state.ts,
    // lib/drive/access-token.ts, lib/alerts/throttle.ts, etc.) — this file
    // was the one outlier missing it.
    pubClient.on("error", (err: Error) => {
      console.error("[redis-pubsub] Publisher connection error:", err.message);
    });
    pubClient.connect().catch(() => {});
  }
  return pubClient;
}

export function createSubscriber(): IORedis {
  // Each subscriber needs its own connection
  const sub = new IORedis({
    ...parseRedisOpts(),
    maxRetriesPerRequest: null,
    lazyConnect: true,
  });
  // See getPublisher() above — same rationale, same idiom.
  sub.on("error", (err: Error) => {
    console.error("[redis-pubsub] Subscriber connection error:", err.message);
  });
  sub.connect().catch(() => {});
  return sub;
}

export function publishPostEvent(
  postId: string,
  data: {
    status: string;
    creativePhase?: string;
    scheduledAt?: string;
    /** FIX 4 — DnD reorder. Pushed so cross-tab planner stays in sync. */
    sortOrder?: number;
    /** Footage approval stamp while still in FEEDBACK (before publish). */
    footageApprovedAt?: string | null;
  }
): void {
  try {
    const pub = getPublisher();
    pub.publish(`post-events:${postId}`, JSON.stringify(data)).catch((err) => {
      console.error("[redis-pubsub] Publish failed:", err);
    });
  } catch (err) {
    // Redis may be unreachable — fail gracefully
    console.error("[redis-pubsub] Could not publish:", err);
  }
}
