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
    // Attach a listener so 'error' events don't crash the process (Node's
    // default for an unhandled 'error' event is to throw). This client is
    // module-level and never closed, so ioredis will keep re-emitting
    // 'error' on every reconnect attempt for as long as the process is
    // alive when Redis is unreachable (e.g. CI, local dev without Redis).
    // Deliberately SILENT (no console.error at all) — matching the
    // long-lived-client idiom in lib/rate-limit.ts
    // (`redis.on("error", () => {})`) — not a "log the first one" compromise.
    // A never-closed client emits 'error' indefinitely while Redis stays
    // unreachable; logging even once per client instance is still unbounded
    // volume across the many short-lived test/worker processes that
    // construct one, and callers that need visibility already get it
    // (publishPostEvent's own catch blocks log a user-facing failure).
    //
    // IMPORTANT — what this handler does NOT do: it does not, by itself,
    // prevent the `EnvironmentTeardownError: ... "onUserConsoleLog" was
    // pending` class of CI failure. That failure comes from a stray
    // asynchronous console WRITE landing after a vitest worker tears down —
    // going silent here removes this file's OWN writes as a source, but a
    // real client would still be constructed and attempt real (failing)
    // network I/O for as long as the process lives. What actually stops
    // that is (a) the per-file `vi.mock("@/lib/capacity/instrument", ...)`
    // in the five lib/providers/__tests__/post-for-me-*.test.ts files and
    // (b) the global `vi.mock("@/lib/redis-pubsub", ...)` backstop in
    // vitest.setup.ts — both prevent a real ioredis client from ever being
    // constructed under vitest in the first place. This handler's actual
    // job is narrower: make an unreachable Redis fail safely (no crash, no
    // console spam) in ANY environment, test or production.
    pubClient.on("error", () => {});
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
  // See getPublisher() above for the full rationale — silent, not a
  // log-the-first-one compromise. Each call here creates a fresh,
  // per-request client (one per SSE connection — see
  // app/api/posts/[id]/events/route.ts; the warmup-bot live-viewer SSE route
  // that used to be the other caller was deleted in the Tier B warmup-strip
  // cleanup); the route handlers own reporting a failed subscribe to the caller.
  sub.on("error", () => {});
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

/**
 * The pub/sub channel a reference video's transcript result travels on.
 *
 * BOTH sides call this — `publishTranscriptEvent` below and the SSE relay in
 * `app/api/transcribe/events/route.ts`. A publisher and a subscriber that
 * disagreed would be a transcript that silently never arrives, falling back to
 * the poll and looking exactly like the slowness this replaced.
 *
 * `referenceType` is part of the name because a PublicCreatorVideo id and a
 * TrendVideo id come from different tables and could collide.
 */
export function transcriptEventsChannel(
  videoId: string,
  referenceType: string,
): string {
  return `transcript-events:${referenceType}:${videoId}`;
}

/**
 * Announce that a reference video's transcript job finished.
 *
 * Published by the transcribe worker; consumed by the SSE relay in
 * `app/api/transcribe/events/route.ts`, which the client opens the moment
 * `/api/transcribe` answers 202. It replaces a WAIT with a PUSH: the poll
 * schedule (`components/posts/transcript-poll.ts`) can sit on an
 * already-finished transcript for a whole backoff interval, which on a
 * 3-second job is most of the latency the user actually feels.
 *
 * The payload deliberately carries NO transcript text — only "go read it".
 * The client re-POSTs `/api/transcribe`, which returns the persisted row
 * through the SAME authenticated, cache- and budget-aware contract it already
 * trusts. So this channel can never become a side door that hands transcript
 * text to a subscriber the route itself would not have served.
 *
 * Fire-and-forget, exactly like {@link publishPostEvent}: the poll stays as
 * the fallback, so a Redis hiccup here costs latency, never a result.
 */
export function publishTranscriptEvent(
  videoId: string,
  referenceType: string,
  data: { status: "ready" | "failed" },
): void {
  try {
    const pub = getPublisher();
    pub
      .publish(transcriptEventsChannel(videoId, referenceType), JSON.stringify(data))
      .catch((err) => {
        console.error("[redis-pubsub] Transcript publish failed:", err);
      });
  } catch (err) {
    console.error("[redis-pubsub] Could not publish transcript event:", err);
  }
}
