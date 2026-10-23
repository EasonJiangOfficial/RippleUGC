/**
 * Distributed per-fingerprint throttle for `recordAlert`.
 *
 * Why distributed (Redis-backed) instead of in-process LRU:
 *   Railway runs N worker replicas. An in-process LRU gives a global rate of
 *   `1/window × N` — that's "insufficient" by definition; a true throttle has
 *   to be global across replicas. Redis `INCR`/`EXPIRE` per fingerprint window
 *   gives us atomic, replica-spanning rate-limiting at negligible cost
 *   (1 round-trip per recordAlert call, two on the window-opening call).
 *
 * Storage:
 *   - `alert:throttle:{fingerprint}` — counter. TTL = WINDOW_SECONDS.
 *       Set on the FIRST call in a window (returned by INCR == 1 → EXPIRE).
 *       Lets us cap writes at MAX_WRITES_PER_WINDOW globally.
 *   - `alert:pending:{fingerprint}` — counter of suppressed occurrences in
 *       the current window. Incremented when we DON'T proceed; on the next
 *       allowed write, we GETDEL it and fold the value into the next
 *       occurrenceCount increment via the returned `pendingIncrement`.
 *
 * Fail-open: if Redis is unreachable / errors, we return
 *   `{ proceed: true, pendingIncrement: 0 }` so a Redis outage does NOT drop
 *   alerts (it's better to over-write than to silently lose data during an
 *   incident — and during a Redis outage, lower write volume is fine because
 *   the alerts table is what we actually care about for triage).
 *
 * Decision flow per call:
 *   1. INCR alert:throttle:{fp}              → counter
 *   2. if counter == 1: EXPIRE alert:throttle:{fp} WINDOW_SECONDS
 *      (this also resets pending — see below)
 *   3. if counter > MAX_WRITES_PER_WINDOW: INCR alert:pending:{fp} (with TTL);
 *      return proceed=false, pendingIncrement=0
 *   4. if counter <= MAX_WRITES_PER_WINDOW: GETDEL alert:pending:{fp} →
 *      pending (number or null); return proceed=true,
 *      pendingIncrement = pending ?? 0
 *
 * Constants are intentionally conservative — see top of file.
 */
import IORedis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";

/** Max DB writes per fingerprint per window, GLOBAL across all replicas. */
export const MAX_WRITES_PER_WINDOW = 1;
/** Throttle window in seconds. 5 s gives a storm reduction of ~5×/sec/fp. */
export const WINDOW_SECONDS = 5;

/** Redis key namespaces — exported for tests. */
export const THROTTLE_KEY_PREFIX = "alert:throttle:";
export const PENDING_KEY_PREFIX = "alert:pending:";

export interface ThrottleDecision {
  /** Whether the caller should proceed with the DB write. */
  proceed: boolean;
  /**
   * Additional occurrenceCount to fold into the next write (the count of
   * occurrences that were suppressed during the throttle window). Always 0
   * when `proceed === false`.
   */
  pendingIncrement: number;
}

/**
 * Parse REDIS_URL the same way the BullMQ connection helper does. Kept local
 * (rather than importing from lib/redis-connection.ts) because that module's
 * return type is BullMQ-shaped (no constructor-direct options).
 */
function parseRedisOpts(): {
  host: string;
  port: number;
  password?: string;
  username?: string;
  tls?: Record<string, never>;
} {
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
 * Lazily-created dedicated ioredis client. Separate from BullMQ connections
 * (those use `maxRetriesPerRequest: null`, which we don't want — we want
 * recordAlert calls to fail fast if Redis is wedged, not hang).
 */
let client: IORedis | null = null;

function getThrottleClient(): IORedis {
  if (!client) {
    client = new IORedis({
      ...parseRedisOpts(),
      // Bound retries so a hung Redis doesn't stall the worker on every alert.
      maxRetriesPerRequest: 1,
      // Connect on first command so import-time failures don't crash startup.
      lazyConnect: true,
      // Cap reconnect backoff so we don't queue commands forever during an
      // outage — instead we error out and fail open in shouldRecordAlert.
      enableOfflineQueue: false,
      // Namespaced per environment (lib/redis-namespace.ts): a laptop must
      // never read or write PRODUCTION's keys. Production keeps `""` — the key
      // names it has today — so nothing live is renamed or orphaned.
      keyPrefix: getKeyPrefix(),
    });
    client.on("error", () => {
      // Genuinely silent — do NOT log every blip. ioredis re-emits this
      // event on every retry, so during a Redis outage this handler would
      // otherwise spam the console unboundedly for a long-lived client.
      // shouldRecordAlert's catch block (below) already logs the
      // user-facing failure once per call. This handler exists solely to
      // prevent the 'error' event from crashing the Node process (Node
      // default: unhandled 'error' event → throw).
    });
    client.connect().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "unknown";
      console.error("[alerts/throttle] Initial connect failed:", msg);
    });
  }
  return client;
}

/**
 * Test-only — reset the cached client. Lets tests inject their own mock by
 * re-mocking `ioredis` between test cases.
 */
export function __resetThrottleClientForTests(): void {
  if (client) {
    // Best-effort disconnect; don't await.
    try {
      void client.quit().catch(() => {});
    } catch {
      // ignore
    }
  }
  client = null;
}

/**
 * Return a throttle decision for the given fingerprint. NEVER throws —
 * Redis-side errors fail open (caller proceeds).
 */
export async function shouldRecordAlert(
  fingerprint: string,
): Promise<ThrottleDecision> {
  if (!fingerprint) {
    // Defensive — empty fingerprint can't be safely throttled (it'd collapse
    // every alert into a single counter). Always proceed.
    return { proceed: true, pendingIncrement: 0 };
  }

  const throttleKey = `${THROTTLE_KEY_PREFIX}${fingerprint}`;
  const pendingKey = `${PENDING_KEY_PREFIX}${fingerprint}`;

  try {
    const redis = getThrottleClient();
    const counter = await redis.incr(throttleKey);

    // First call in the window — set TTL so the counter resets after the
    // window elapses. We use EXPIRE rather than SET ... EX because INCR
    // creates the key, and SET would race with concurrent INCRs.
    if (counter === 1) {
      await redis.expire(throttleKey, WINDOW_SECONDS);
    }

    if (counter > MAX_WRITES_PER_WINDOW) {
      // Over the cap — count the suppression so it rolls into the next write.
      // Use a separate command path because INCR doesn't atomically set TTL;
      // we set TTL only when the pending key is first created to bound its
      // lifetime to the throttle window plus a small slack.
      const pendingCounter = await redis.incr(pendingKey);
      if (pendingCounter === 1) {
        // Slack of +2 s so a recovering writer right at the window boundary
        // still sees the pending counter. The next allowed write GETDELs it
        // anyway, so the TTL is only a backstop.
        await redis.expire(pendingKey, WINDOW_SECONDS + 2);
      }
      return { proceed: false, pendingIncrement: 0 };
    }

    // Under the cap — caller proceeds. Drain the pending counter (if any)
    // so its value rolls into the next write's occurrenceCount.
    // ioredis exposes GETDEL on Redis 6.2+. If the deployed Redis is older,
    // we fall back to GET + DEL (not atomic but still correct under the
    // single-replica-can-write-per-window invariant).
    let pendingIncrement = 0;
    try {
      const drained = (await redis.getdel(pendingKey)) as string | null;
      if (drained !== null) {
        const n = Number.parseInt(drained, 10);
        if (Number.isFinite(n) && n > 0) pendingIncrement = n;
      }
    } catch {
      // Fallback for Redis < 6.2: best-effort GET + DEL.
      const drained = await redis.get(pendingKey);
      if (drained !== null) {
        await redis.del(pendingKey);
        const n = Number.parseInt(drained, 10);
        if (Number.isFinite(n) && n > 0) pendingIncrement = n;
      }
    }

    return { proceed: true, pendingIncrement };
  } catch (err) {
    // Fail open — see module doc. A Redis outage must NOT drop alerts.
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[alerts/throttle] Redis error for fp=${fingerprint.slice(0, 8)}…: ${msg}`,
    );
    return { proceed: true, pendingIncrement: 0 };
  }
}
