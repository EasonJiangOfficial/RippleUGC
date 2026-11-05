import { observePrimaryCronLock } from "@/lib/worker/cron-observation-context";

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
 * **Fail-CLOSED on Redis error**: if Redis throws during acquisition (not just
 * "lock already held"), this tick is skipped with a WARN log. Missing one tick
 * is far cheaper than running an expensive cron on every replica simultaneously.
 * That promise only holds if the acquire TERMINATES, so the lock client also
 * carries a `commandTimeout` — see LOCK_COMMAND_TIMEOUT_MS for the outage
 * shape (a Redis that accepts the connection and never answers) where nothing
 * else makes the command settle at all.
 *
 * **Lock renewal (heartbeat)**: while `fn` runs, a background interval extends
 * the lock TTL every `renewIntervalMs` (default: ttlMs / 3). The renewal checks
 * the stored token before extending — if we no longer own the lock (expired +
 * re-acquired by another replica), the renewal is a no-op and the heartbeat
 * stops. This prevents mid-run TTL expiry from causing duplicate long-running
 * jobs (e.g. the all-user auto-refresh-views cron).
 *
 * BullMQ queue processing is unaffected — queues are already replica-safe
 * (one job = one delivery). This helper is only for the `node-cron` schedulers.
 */
import IORedis from "ioredis";
import { randomUUID } from "crypto";
import { getKeyPrefix } from "@/lib/redis-namespace";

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

/**
 * Lua: extend TTL only if the key's value still equals the caller's token.
 * Returns 1 if renewed, 0 if the token no longer matches (lock expired/stolen).
 */
const RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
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
 * Hard ceiling on a single lock command (`SET NX`, `GET`, the release/renew
 * `EVAL`).
 *
 * ⚠️ `maxRetriesPerRequest` DOES NOT COVER THE BLACKHOLE. It bounds retries
 * across reconnects — it only counts once ioredis has NOTICED the connection
 * is gone. A Redis that accepts the TCP connection and then never answers
 * (`docker pause`, a half-open socket the kernel never resets, a stalled
 * proxy) is never noticed: the socket stays writable, no `error`/`close`
 * fires, nothing is retried, and the command's promise never settles. The
 * fail-CLOSED branch in `withCronLock` only runs on a REJECTION, so a hung
 * acquire means the tick neither runs nor skips, logs nothing, and every
 * later node-cron tick stacks another hung promise behind it. Measured
 * against a blackholed Redis: HUNG at 12 s and still climbing.
 *
 * `commandTimeout` is what terminates it. ioredis arms the timer in
 * `sendCommand` BEFORE the writable check, so it covers a command sitting in
 * the offline queue on a connection that never reaches `ready` — which is
 * exactly the blackhole case. The rejection then lands in the existing
 * fail-closed `catch` (skip the tick, WARN) and in `getRetryDeadline`'s
 * fail-OPEN `catch` (return 0), both of which already say that is what they
 * do. Generous by design: a healthy Redis answers these in single-digit ms,
 * so 5 s only ever fires on a connection that is genuinely dead.
 */
const LOCK_COMMAND_TIMEOUT_MS = 5000;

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
      // …and bound the command itself, for the outage `maxRetriesPerRequest`
      // cannot see. See LOCK_COMMAND_TIMEOUT_MS.
      commandTimeout: LOCK_COMMAND_TIMEOUT_MS,
      lazyConnect: true,
      // Namespaced per environment (lib/redis-namespace.ts): a laptop must
      // never read or write PRODUCTION's keys. Production keeps `""` — the key
      // names it has today — so nothing live is renamed or orphaned.
      keyPrefix: getKeyPrefix(),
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
const heldCronLocks = new Map<string, string>();
let shuttingDown = false;
let shutdownSkipLogged = false;

/**
 * Process is exiting: every later withCronLock call skips without acquiring,
 * so no lock is taken after the shutdown release ran.
 */
export function markCronLockShuttingDown(): void {
  shuttingDown = true;
}

/** True once shutdown started — long cron bodies stop taking new work. */
export function isCronLockShuttingDown(): boolean {
  return shuttingDown;
}

/** Test-only — clear the shutdown flag between test cases. */
export function __resetCronLockShutdownForTests(): void {
  shuttingDown = false;
  shutdownSkipLogged = false;
}

/**
 * Best-effort shutdown release of locks taken with `releaseOnShutdown`; all
 * commands share the client's 5 s timeout. Other locks stay held until their
 * TTL: their bodies may still be running (money crons, publish), and freeing
 * them early would let a new container run the same work at the same time.
 */
export async function releaseHeldCronLocks(): Promise<number> {
  const released = await Promise.all(
    [...heldCronLocks].map(async ([key, token]) => {
      try {
        return (await getLockClient().eval(RELEASE_SCRIPT, 1, key, token)) === 1 ? 1 : 0;
      } catch {
        return 0;
      } finally {
        if (heldCronLocks.get(key) === token) heldCronLocks.delete(key);
      }
    }),
  );
  return released.reduce<number>((sum, count) => sum + count, 0);
}

/**
 * Separate namespace from KEY_PREFIX. A "do not attempt again before X"
 * deadline is NOT a lock: it outlives the tick that set it, nobody holds it,
 * and releasing it would be wrong. Sharing the `lock:cron:` prefix would let
 * withCronLock's release script delete a deadline, so they are deliberately
 * different keyspaces under the same logical `name`.
 */
const DEADLINE_KEY_PREFIX = "deadline:cron:";
const DAILY_PROGRESS_KEY_PREFIX = "progress:cron:";
const DAILY_PROGRESS_TTL_SECONDS = 36 * 60 * 60;
// Atomic so a process death cannot leave a set without its expiry.
const ADD_DAILY_PROGRESS_SCRIPT = `
redis.call("SADD", KEYS[1], ARGV[1])
return redis.call("EXPIRE", KEYS[1], ARGV[2])
`.trim();

export async function addDailyProgress(name: string, day: string, id: string): Promise<void> {
  try {
    await getLockClient().eval(
      ADD_DAILY_PROGRESS_SCRIPT, 1, `${DAILY_PROGRESS_KEY_PREFIX}${name}:${day}`,
      id, String(DAILY_PROGRESS_TTL_SECONDS),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    console.warn(`[cron-lock] addDailyProgress("${name}") failed: ${msg}`);
  }
}

/** Fail open: unavailable progress means repeating the previous full-pass behaviour. */
export async function readDailyProgress(name: string, day: string): Promise<Set<string>> {
  try {
    return new Set(await getLockClient().smembers(`${DAILY_PROGRESS_KEY_PREFIX}${name}:${day}`));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    console.warn(`[cron-lock] readDailyProgress("${name}") failed — full pass: ${msg}`);
    return new Set();
  }
}

/**
 * Read a previously-persisted deadline (epoch ms) for `name`. Returns 0 when
 * unset or expired (Redis has already dropped the key via its own TTL) — 0
 * reads as "no deadline" to every caller, since `Date.now()` is always > 0.
 *
 * Fails OPEN (returns 0) on a Redis error: `withCronLock` already fails CLOSED
 * on a broken Redis (the tick never runs `fn` at all), so this only matters
 * for a transient GET-specific hiccup — worst case the caller retries a little
 * early, which is the pre-existing behaviour, not a new regression.
 */
export async function getRetryDeadline(name: string): Promise<number> {
  try {
    const v = await getLockClient().get(`${DEADLINE_KEY_PREFIX}${name}`);
    return v ? Number(v) : 0;
  } catch {
    return 0;
  }
}

/**
 * Persist that `name` must not be attempted again until `untilMs` (epoch ms).
 * Stored with its own Redis TTL so a stale deadline can never outlive its
 * purpose. Errors are swallowed — a failed write just means the next tick
 * retries a little early, same as before this existed.
 */
export async function setRetryDeadline(name: string, untilMs: number): Promise<void> {
  const ttlSec = Math.max(1, Math.ceil((untilMs - Date.now()) / 1000));
  try {
    await getLockClient().set(`${DEADLINE_KEY_PREFIX}${name}`, String(untilMs), "EX", ttlSec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    console.warn(`[cron-lock] setRetryDeadline("${name}") failed: ${msg}`);
  }
}

/**
 * "held by another replica — skipping" is EXPECTED, by-design noise with 3
 * full-worker replicas (every replica's node-cron fires the same tick; only
 * the lock winner runs `fn`) — measured at 1,610 of 3,006 worker log lines
 * (health-sweep finding 5). Sampling it to at most once per lock `name` per
 * hour still proves the lock is being contended/working without flooding
 * stdout. Per-process, in-memory (not Redis-coordinated): each replica's own
 * log volume is what this reduces, and replicas don't need to agree on when
 * they last logged.
 */
const SKIP_LOG_SAMPLE_MS = 60 * 60 * 1000;
const lastSkipLoggedAt = new Map<string, number>();

/**
 * True if this replica should emit the "held by another replica" log line
 * for `name` right now — i.e. it never has, or the sample window elapsed
 * since it last did. Side-effecting: records `now` as the new "last logged"
 * time when it returns true.
 */
function shouldLogSkip(name: string, now: number): boolean {
  const last = lastSkipLoggedAt.get(name);
  if (last === undefined || now - last >= SKIP_LOG_SAMPLE_MS) {
    lastSkipLoggedAt.set(name, now);
    return true;
  }
  return false;
}

/** Test-only — reset the per-name skip-log sample state between test cases. */
export function __resetCronLockSkipLogForTests(): void {
  lastSkipLoggedAt.clear();
}

/**
 * Start a background heartbeat that periodically renews the lock TTL while
 * `fn` is still running. The renewal is token-checked (Lua RENEW_SCRIPT), so
 * if the lock expired and was re-acquired by another replica the heartbeat
 * becomes a silent no-op and stops.
 *
 * @returns A `stop()` function — call it (in `finally`) to cancel the interval.
 */
function startRenewalHeartbeat(
  redis: IORedis,
  key: string,
  token: string,
  ttlMs: number,
  renewIntervalMs: number,
  name: string,
): () => void {
  const interval = setInterval(() => {
    redis
      .eval(RENEW_SCRIPT, 1, key, token, String(ttlMs))
      .then((renewed) => {
        if (renewed === 0) {
          // Lock is no longer ours — stop renewing silently.
          clearInterval(interval);
        }
      })
      .catch((err: unknown) => {
        // Renewal errors are non-fatal: worst case the lock expires and TTL
        // auto-protects. Log and keep trying until fn() completes.
        const msg = err instanceof Error ? err.message : "unknown";
        console.warn(`[cron-lock] renewal failed for "${name}": ${msg}`);
      });
  }, renewIntervalMs);

  return () => clearInterval(interval);
}

/**
 * Run `fn` under a Redis distributed lock named `name`. Exactly one caller
 * across all worker replicas runs `fn` per lock window; others skip silently.
 *
 * **Fail-CLOSED**: if Redis throws during acquisition, this tick is skipped
 * (logged as WARN) rather than running `fn` unlocked. Missing one tick is far
 * cheaper than running an expensive cron fleet-wide simultaneously.
 *
 * **Lock renewal**: a heartbeat extends the lock TTL every `ttlMs / 3` ms
 * while `fn` runs, preventing mid-run expiry for long-running crons. Renewal
 * is token-checked so it never extends a lock held by another replica.
 *
 * @param name   Logical lock name, e.g. `"token-refresh"`. Namespaced to
 *               `lock:cron:<name>` in Redis.
 * @param ttlMs  Lock time-to-live. Used as the initial TTL and as the renewal
 *               target on each heartbeat. Must be a positive finite number.
 * @param fn     The cron body. Its result is returned when this caller wins
 *               the lock; `undefined` is returned when the lock is held
 *               elsewhere (skipped).
 * @returns      `{ ran: true, result }` if `fn` executed, `{ ran: false }` if
 *               another replica held the lock or Redis was unavailable this
 *               tick.
 */
export async function withCronLock<T>(
  name: string,
  ttlMs: number,
  fn: () => Promise<T>,
  /** releaseOnShutdown: free this lock at SIGTERM. Only for idempotent work. */
  options: { releaseOnShutdown?: boolean } = {},
): Promise<{ ran: boolean; result?: T }> {
  const observe = observePrimaryCronLock();
  // Validate the TTL up front. An invalid value (NaN / zero / negative /
  // non-finite) makes Redis reject `SET ... PX`, which would silently drop
  // every tick into the fail-closed path and skip the cron on every replica
  // forever — exactly the multi-run this helper exists to prevent.
  // A bad TTL is a programmer config error, so fail loud rather than silent.
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    observe("threw");
    throw new Error(
      `[cron-lock] withCronLock("${name}") called with invalid ttlMs=${ttlMs} — must be a positive finite number of milliseconds`,
    );
  }

  if (shuttingDown) {
    if (!shutdownSkipLogged) {
      shutdownSkipLogged = true;
      console.log(`[cron-lock] shutting down — skipping "${name}" and every later lock`);
    }
    observe("lock-held");
    return { ran: false };
  }

  const key = `${KEY_PREFIX}${name}`;
  let redis: IORedis;
  try { redis = getLockClient(); } catch (error) { observe("threw"); throw error; }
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
    // Redis threw during acquisition (connection failure, timeout, etc.).
    // Fail CLOSED: skip this tick rather than running `fn` unlocked on every
    // replica. One missed tick is far cheaper than N replicas executing an
    // expensive all-user cron simultaneously (doubled API spend, rate-limits).
    const msg = err instanceof Error ? err.message : "unknown";
    console.warn(
      `[cron-lock] acquire error for "${name}" — skipping this tick (fail-closed): ${msg}`,
    );
    observe("lock-error");
    return { ran: false };
  }

  if (!acquired) {
    // Another replica owns the lock for this window — skip. Sampled to at
    // most once per lock name per hour (see shouldLogSkip) — this is
    // EXPECTED, by-design noise every tick with N>1 replicas, not an error.
    if (shouldLogSkip(name, Date.now())) {
      console.log(
        `[cron-lock] "${name}" held by another replica — skipping (sampled at most 1/hr per lock)`,
      );
    }
    observe("lock-held");
    return { ran: false };
  }

  if (options.releaseOnShutdown) heldCronLocks.set(key, token);

  // Renew every ttlMs/3 so we extend well before expiry. Minimum 1 s to avoid
  // spamming Redis on very short TTLs (unit tests use tiny values).
  const renewIntervalMs = Math.max(1000, Math.floor(ttlMs / 3));
  const stopRenewal = startRenewalHeartbeat(
    redis,
    key,
    token,
    ttlMs,
    renewIntervalMs,
    name,
  );

  try {
    observe("started");
    const result = await fn();
    observe("returned");
    return { ran: true, result };
  } catch (error) {
    observe("threw");
    throw error;
  } finally {
    // Stop the heartbeat before releasing — no point renewing a lock we're
    // about to delete.
    stopRenewal();
    if (heldCronLocks.get(key) === token) heldCronLocks.delete(key);

    // Release only if we still own the lock. If `fn` outran the TTL (and
    // renewal also failed), the lock may already belong to a different acquirer
    // — the Lua compare-and-delete checks our per-call token, so it is a no-op
    // in that case and we never delete a lock we no longer hold.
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
