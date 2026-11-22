/**
 * Redis-backed rate limiter using standard Redis (no Upstash dependency).
 *
 * Uses a sliding window approach with sorted sets.
 * Works with any Redis provider (Railway, Upstash, local, etc.).
 */
import { FAIL_FAST_REDIS_OPTIONS } from "@/lib/redis-fail-fast";
import IORedis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, {
      maxRetriesPerRequest: 1,
      ...FAIL_FAST_REDIS_OPTIONS,
      lazyConnect: true,
      keyPrefix: getKeyPrefix(),
    });
    redis.on("error", () => {}); // suppress connection errors (fail open)
  }
  return redis;
}

/**
 * The SAME lazily-created client the limiter uses, for the handful of modules
 * that need short-lived server-held state rather than a counter (today:
 * lib/inspiration/ask-proposal.ts).
 *
 * Exported as an alias rather than by widening `getRedis` so the name at the
 * call site says what it is — one shared connection, not a private handle
 * belonging to the limiter. A second `new IORedis` per feature would open a
 * second connection per serverless instance for no reason.
 *
 * ⚠️ IT DOES NOT INHERIT THE LIMITER'S FAIL-OPEN POSTURE. `checkRateLimit`
 * treats an unreachable Redis as `allowed: true` on purpose; a caller holding
 * this client owns its own failure policy and must state it. The proposal store
 * fails CLOSED — see its docblock.
 */
export function sharedRedis(): IORedis {
  return getRedis();
}

interface RateLimitOptions {
  /** Maximum number of requests allowed in the window */
  maxRequests: number;
  /** Window size in seconds */
  windowSec: number;
  /** If true, deny requests when Redis is unavailable (use for auth-critical endpoints) */
  failClosed?: boolean;
  /**
   * On a Redis error, enforce the same window in THIS process's memory instead
   * of the fail-open/fail-closed default. For the sign-in limiters only
   * (2026-11-22): Railway's Redis is going away and an admin must still be able
   * to sign in, but a sign-in must never run unmetered. Per-instance, so the
   * effective ceiling across N warm instances is N × maxRequests; still a hard
   * cap per instance, which "fail open" is not. Never use it for a spend
   * ceiling: those must keep failing closed.
   */
  memoryFallback?: boolean;
}

// ponytail: per-process Map, unbounded keys between prunes; a sign-in-only
// fallback, so the key space is small. Swap for a DB counter if it ever is not.
const memoryWindows = new Map<string, number[]>();

function memoryRateLimit(
  key: string,
  maxRequests: number,
  windowSec: number,
  consume: boolean,
  now: number = Date.now(),
): RateLimitResult {
  const windowStart = now - windowSec * 1000;
  const hits = (memoryWindows.get(key) ?? []).filter((t) => t > windowStart);
  if (hits.length >= maxRequests) {
    memoryWindows.set(key, hits);
    const retryAfterSec = Math.ceil((hits[0] + windowSec * 1000 - now) / 1000);
    return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, retryAfterSec) };
  }
  if (consume) hits.push(now);
  if (hits.length) memoryWindows.set(key, hits);
  else memoryWindows.delete(key);
  return { allowed: true, remaining: Math.max(0, maxRequests - hits.length), retryAfterSec: 0 };
}

/** Test seam. */
export function __resetMemoryRateLimitForTests(): void {
  memoryWindows.clear();
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Atomic sliding-window check-and-add. The prior implementation read the count
 * and added the request in two separate round-trips, so N concurrent requests
 * could all observe a sub-limit count and all be admitted — a burst that blows
 * past `maxRequests` (e.g. parallel password-spray on the login limiter). Doing
 * prune → count → conditional add inside ONE Lua script makes it atomic: only
 * requests that are strictly below the limit at evaluation time are recorded.
 * Returns {allowed(1|0), count-after, oldestScoreMs}.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowStart = tonumber(ARGV[2])
local maxRequests = tonumber(ARGV[3])
local windowSec = tonumber(ARGV[4])
local member = ARGV[5]
redis.call('ZREMRANGEBYSCORE', key, 0, windowStart)
local count = redis.call('ZCARD', key)
if count >= maxRequests then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return {0, count, oldest[2] or tostring(now)}
end
redis.call('ZADD', key, now, member)
redis.call('EXPIRE', key, windowSec)
return {1, count + 1, tostring(now)}
`;

/**
 * Check if a request should be rate-limited.
 * Uses a Redis sorted set with timestamps as scores.
 * @param key Unique identifier (e.g., IP address, userId, or route+IP combo)
 */
export async function checkRateLimit(
  key: string,
  { maxRequests, windowSec, failClosed, memoryFallback }: RateLimitOptions,
): Promise<RateLimitResult> {
  try {
    const client = getRedis();
    const redisKey = `rl:${key}`;
    const now = Date.now();
    const windowStart = now - windowSec * 1000;
    const member = `${now}:${Math.random()}`;

    // Atomic prune → count → conditional-add (see SLIDING_WINDOW_LUA). This
    // closes both the old self-DoS (denied requests no longer add an entry)
    // AND the concurrent-burst bypass (the check and the add can't interleave).
    const res = (await client.eval(
      SLIDING_WINDOW_LUA,
      1,
      redisKey,
      String(now),
      String(windowStart),
      String(maxRequests),
      String(windowSec),
      member,
    )) as [number, number, string];

    const allowed = res[0] === 1;
    const countAfter = res[1];
    if (!allowed) {
      const oldestTime = res[2] ? Number(res[2]) : now;
      const retryAfterSec = Math.ceil((oldestTime + windowSec * 1000 - now) / 1000);
      return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, retryAfterSec) };
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - countAfter),
      retryAfterSec: 0,
    };
  } catch (err) {
    if (memoryFallback) {
      console.error("[rate-limit] Redis error, using the in-memory window:", errMessage(err));
      return memoryRateLimit(key, maxRequests, windowSec, true);
    }
    if (failClosed) {
      console.error("[rate-limit] Redis error, failing CLOSED for security-critical endpoint:", err);
      return { allowed: false, remaining: 0, retryAfterSec: 60 };
    }
    console.error("[rate-limit] Redis error, failing open:", err);
    return { allowed: true, remaining: maxRequests, retryAfterSec: 0 };
  }
}

/**
 * Read-only counterpart to {@link checkRateLimit}: report whether `key` is at or
 * over its limit WITHOUT recording a new request. Prunes the sliding window
 * first (same as the consuming path) so the count reflects only live entries.
 *
 * Used by continuation calls that must HONOUR a limit already tripped by an
 * earlier counting call, but must not themselves add an entry — e.g. a single
 * 2FA login runs verifyCredentials three times (start, verify, authorize) but
 * may only consume ONE slot. start counts; verify + authorize peek.
 *
 * Fail-closed mirrors checkRateLimit: when Redis is unavailable, a `failClosed`
 * peek denies (so a blip can't wave a continuation through a tripped limit),
 * otherwise it allows.
 */
export async function peekRateLimit(
  key: string,
  { maxRequests, windowSec, failClosed, memoryFallback }: RateLimitOptions,
): Promise<RateLimitResult> {
  try {
    const client = getRedis();
    const redisKey = `rl:${key}`;
    const now = Date.now();
    const windowStart = now - windowSec * 1000;

    // Prune expired entries, then count — no ZADD, so this is non-consuming.
    await client.zremrangebyscore(redisKey, 0, windowStart);
    const count = await client.zcard(redisKey);

    if (count >= maxRequests) {
      const oldest = await client.zrange(redisKey, 0, 0, "WITHSCORES");
      const oldestTime = oldest[1] ? Number(oldest[1]) : now;
      const retryAfterSec = Math.ceil(
        (oldestTime + windowSec * 1000 - now) / 1000,
      );
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, retryAfterSec),
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - count),
      retryAfterSec: 0,
    };
  } catch (err) {
    if (memoryFallback) {
      console.error("[rate-limit] Redis error on peek, using the in-memory window:", errMessage(err));
      return memoryRateLimit(key, maxRequests, windowSec, false);
    }
    if (failClosed) {
      console.error(
        "[rate-limit] Redis error on peek, failing CLOSED for security-critical endpoint:",
        err,
      );
      return { allowed: false, remaining: 0, retryAfterSec: 60 };
    }
    console.error("[rate-limit] Redis error on peek, failing open:", err);
    return { allowed: true, remaining: maxRequests, retryAfterSec: 0 };
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : "unknown error";
}

/**
 * Get the client IP from a request, for security-sensitive rate limiting.
 *
 * Only trusts `x-real-ip` — Vercel (and any standard reverse proxy) sets it
 * to the real client IP and overwrites any client-supplied value. We do NOT
 * fall back to `x-forwarded-for` (scenarios P2-2): a client can forge that
 * header and rotate it to defeat IP-keyed limits (register, portfolio
 * submit, contact). When `x-real-ip` is absent the request did not pass
 * through the trusted proxy — bucket it as "unknown" rather than trust
 * attacker-controlled input.
 */
export function getClientIp(req: Request): string {
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}
