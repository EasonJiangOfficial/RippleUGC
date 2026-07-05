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
