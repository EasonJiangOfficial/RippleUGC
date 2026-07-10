/**
 * Redis Pub/Sub helper for real-time post status events.
 *
 * Separate connections are required because a Redis client in subscribe mode
 * cannot execute other commands.
 */
import IORedis from "ioredis";

let pubClient: IORedis | null = null;
let publisherErrorLogged = false;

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
    // Attach a listener so 'error' events don't crash the process (Node's
    // default for an unhandled 'error' event is to throw). This client is
    // module-level and never closed, so ioredis will keep re-emitting
    // 'error' on every reconnect attempt for as long as the process is
    // alive when Redis is unreachable (e.g. CI, local dev without Redis).
    // Per the long-lived-client idiom used elsewhere in this codebase (see
    // lib/rate-limit.ts's `redis.on("error", () => {})`), we deliberately do
    // NOT console.error on every retry — logging every blip from a
    // never-closed client is unbounded console volume for as long as the
    // process runs, which is a startup-log/log-flooding concern on its own
    // merits, independent of any test harness. We log the first occurrence
    // only (latched) so an operator still sees that something's wrong, then
    // go silent. NOTE: what actually eliminates the real-Redis client from
    // ever being constructed during the test suite is the
    // `vi.mock("@/lib/capacity/instrument", ...)` added to the five
    // lib/providers/__tests__/post-for-me-*.test.ts files — that stops
    // `getPublisher()` from ever running under vitest. This handler's job is
    // solely to make an unreachable Redis fail safely in any environment
    // (test or production), not to suppress test-runner console output.
    pubClient.on("error", (err: Error) => {
      if (!publisherErrorLogged) {
        publisherErrorLogged = true;
        console.error("[redis-pubsub] Publisher connection error:", err.message);
      }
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
  // See getPublisher() above for the full rationale. Each call here creates
  // a fresh, per-request client (one per SSE connection — see
  // app/api/posts/[id]/events/route.ts, app/api/engagement/warmup/[sessionId]/live/route.ts),
  // so the latch is scoped to this instance: log the first error on THIS
  // subscriber once, then go silent for the rest of its (typically short)
  // lifetime, rather than flooding the console on every retry.
  let subscriberErrorLogged = false;
  sub.on("error", (err: Error) => {
    if (!subscriberErrorLogged) {
      subscriberErrorLogged = true;
      console.error("[redis-pubsub] Subscriber connection error:", err.message);
    }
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
