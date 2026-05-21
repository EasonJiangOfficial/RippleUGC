/**
 * Redis distributed lock for node-cron jobs (architecture P0-2).
 *
 * The worker's `node-cron` schedulers run inside *every* worker process. When
 * the Railway worker scales past one replica, each replica fires the same cron
 * tick — so the full all-user view-refresh / token-refresh / etc. runs N times
 * concurrently (N× external API calls, racing DB writes, rate-limit bans).
 *
 * `withCronLock` gates a cron body behind a Redis lock so exactly one replica
 * runs each tick:
 *
 *   - Acquire atomically with `SET lock:cron:<name> <lockToken> NX PX <ttlMs>`,
 *     where `<lockToken>` is unique per `withCronLock` call.
 *   - If acquired → run `fn()`, then release **only if still the owner** via a
 *     Lua compare-and-delete. This guarantees a replica never deletes a lock
 *     that a *different* replica legitimately re-acquired after TTL expiry.
 *   - If not acquired → another replica holds it; skip silently.
 *   - The lock auto-expires after `ttlMs`, so a crashed replica can never hold
 *     it forever — the next tick re-acquires it.
 *
 * The lock layer never throws: a Redis hiccup must not crash the worker. On a
 * Redis error during *acquire* we fail OPEN (run `fn` anyway) — skipping a cron
 * permanently is worse than a rare double-run during a Redis outage, and a
 * single-replica deployment must keep working even if Redis blips.
 *
 * BullMQ queue processing is unaffected — queues are already replica-safe
 * (one job = one delivery). This helper is only for the `node-cron` schedulers.
 */
import IORedis from "ioredis";
import { randomUUID } from "crypto";

/**
 * Stable prefix identifying THIS worker process — handy in logs/diagnostics.
 * NOTE: this is *not* the lock value. Each `withCronLock` call mints its own
 * fully-unique token (see `newLockToken`) so a slow invocation that outran its
 * TTL can never release a lock that a *later* invocation — even one from this
 * same process — legitimately re-acquired.
 */
const PROCESS_ID = `${process.pid}-${randomUUID()}`;

/**
 * Mint a unique lock value for a single `withCronLock` invocation. Per-call
 * uniqueness (not per-process) is what makes the compare-and-delete release
 * safe: two invocations of the same lock from the same process hold distinct
 * tokens, so neither can delete the other's lock.
 */
function newLockToken(): string {
  return `${PROCESS_ID}:${randomUUID()}`;
}

/** Lua: delete the key only if its value still equals the caller's lock token. */
const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`.trim();

let client: IORedis | null = null;

function parseRedisOpts(): {
  host: string;
  port: number;
  password: string | undefined;
  username: string | undefined;
  tls: Record<string, never> | undefined;
} {
  const parsed = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    username: parsed.username || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
  };
}

/**
 * Lazily-created dedicated ioredis client for cron locks. Kept separate from
 * the BullMQ connections (those use `maxRetriesPerRequest: null`, which is a
 * Worker requirement, not wanted here) and from the pub/sub client (a
 * subscribe-mode connection cannot run `SET`).
 */
function getLockClient(): IORedis {
  if (!client) {
    client = new IORedis({
      ...parseRedisOpts(),
      // Bound retries so a `SET`/`EVAL` rejects fast on an outage instead of
      // hanging the cron tick indefinitely.
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    // Swallow connection-level errors — ioredis emits 'error' on every blip
    // and an unhandled 'error' event would crash the process.
    client.on("error", (err: Error) => {
      console.error("[cron-lock] Redis connection error:", err.message);
    });
    client.connect().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "unknown";
      console.error("[cron-lock] Initial connect failed:", msg);
    });
  }
  return client;
}

const KEY_PREFIX = "lock:cron:";

/**
 * Run `fn` under a Redis distributed lock named `name`. Exactly one caller
 * across all worker replicas runs `fn` per lock window; others skip silently.
 *
 * @param name   Logical lock name, e.g. `"token-refresh"`. Namespaced to
 *               `lock:cron:<name>` in Redis.
 * @param ttlMs  Lock time-to-live. MUST exceed the cron's worst-case runtime —
 *               if `fn` outruns the TTL the lock expires and a second replica
 *               could start. Auto-expiry also frees the lock if this replica
 *               crashes mid-run.
 * @param fn     The cron body. Its result is returned when this caller wins
 *               the lock; `undefined` is returned when the lock is held
 *               elsewhere (skipped).
 * @returns      `{ ran: true, result }` if `fn` executed, `{ ran: false }` if
 *               another replica held the lock and this tick was skipped.
 */
export async function withCronLock<T>(
  name: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ ran: boolean; result?: T }> {
  // Validate the TTL up front. An invalid value (NaN / zero / negative /
  // non-finite) makes Redis reject `SET ... PX`, which would silently drop
  // every tick into the fail-open path and run the cron unlocked on every
  // replica forever — exactly the multi-run this helper exists to prevent.
  // A bad TTL is a programmer config error, so fail loud rather than silent.
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error(
      `[cron-lock] withCronLock("${name}") called with invalid ttlMs=${ttlMs} — must be a positive finite number of milliseconds`,
    );
  }

  const key = `${KEY_PREFIX}${name}`;
  const redis = getLockClient();
  // Per-invocation token — see `newLockToken`. Uniqueness per call (not per
  // process) is what makes the release ownership check airtight.
  const token = newLockToken();

  let acquired = false;
  try {
    // `SET key value NX PX ttl` — atomic acquire. Returns "OK" if the key did
    // not exist (we got the lock), null if it did (someone else holds it).
    const res = await redis.set(key, token, "PX", ttlMs, "NX");
    acquired = res === "OK";
  } catch (err) {
    // Redis unreachable on acquire. Fail OPEN: run `fn` anyway. A permanent
    // skip (cron never runs) is worse than a possible double-run during an
    // outage, and single-replica deployments must survive a Redis blip.
    const msg = err instanceof Error ? err.message : "unknown";
    console.error(
      `[cron-lock] acquire failed for "${name}" — running unlocked: ${msg}`,
    );
    try {
      const result = await fn();
      return { ran: true, result };
    } catch (fnErr) {
      // `fn` itself threw — surface it; the cron caller wraps its own body.
      throw fnErr;
    }
  }

  if (!acquired) {
    // Another replica owns the lock for this window — skip silently.
    console.log(`[cron-lock] "${name}" held by another replica — skipping`);
    return { ran: false };
  }

  try {
    const result = await fn();
    return { ran: true, result };
  } finally {
    // Release only if we still own the lock. If `fn` outran the TTL, the lock
    // may already belong to a different acquirer (another replica, or even a
    // later invocation from this same process) — the Lua compare-and-delete
    // checks our per-call token, so it is a no-op in that case and we never
    // delete a lock we no longer hold.
    try {
      await redis.eval(RELEASE_SCRIPT, 1, key, token);
    } catch (err) {
      // Release failed — not fatal: the lock's PX TTL guarantees it expires
      // on its own. Worst case the next tick waits out the remaining TTL.
      const msg = err instanceof Error ? err.message : "unknown";
      console.error(`[cron-lock] release failed for "${name}": ${msg}`);
    }
  }
}

/**
 * Close the cron-lock Redis client. Intended for test teardown and graceful
 * worker shutdown so the process can exit cleanly.
 */
export async function closeCronLock(): Promise<void> {
  if (client) {
    try {
      await client.quit();
    } catch {
      client.disconnect();
    }
    client = null;
  }
}

/** Stable id of this worker process — exported for tests/diagnostics. */
export const cronLockProcessId = PROCESS_ID;
