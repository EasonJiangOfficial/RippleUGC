/**
 * Redis-backed rate limiter using standard Redis (no Upstash dependency).
 *
 * Uses a sliding window approach with sorted sets.
 * Works with any Redis provider (Railway, Upstash, local, etc.).
 */
import IORedis from "ioredis";

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
    redis.on("error", () => {}); // suppress connection errors (fail open)
  }
  return redis;
}

interface RateLimitOptions {
  /** Maximum number of requests allowed in the window */
  maxRequests: number;
  /** Window size in seconds */
  windowSec: number;
  /** If true, deny requests when Redis is unavailable (use for auth-critical endpoints) */
  failClosed?: boolean;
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
  { maxRequests, windowSec, failClosed }: RateLimitOptions,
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
    if (failClosed) {
      console.error("[rate-limit] Redis error, failing CLOSED for security-critical endpoint:", err);
      return { allowed: false, remaining: 0, retryAfterSec: 60 };
    }
    console.error("[rate-limit] Redis error, failing open:", err);
    return { allowed: true, remaining: maxRequests, retryAfterSec: 0 };
  }
}

/**
 * Non-consuming sliding-window read. Prunes expired entries and counts the
 * current window WITHOUT recording a new request (no ZADD). Used when a caller
 * needs to know whether it WOULD be allowed without spending a slot — e.g.
 * NextAuth `authorize` re-checking the login limiter for a login that already
 * counted at /api/auth/2fa/start, so the same login isn't metered twice.
 *
 * `allowed` is true iff the current window is strictly below `maxRequests`.
 * Returns {allowed(1|0), current-count, oldestScoreMs} — same shape as the
 * consuming script minus the add.
 */
const SLIDING_WINDOW_PEEK_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowStart = tonumber(ARGV[2])
local maxRequests = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, 0, windowStart)
local count = redis.call('ZCARD', key)
if count >= maxRequests then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return {0, count, oldest[2] or tostring(now)}
end
return {1, count, tostring(now)}
`;

/**
 * Read whether `key` is currently under its limit WITHOUT consuming a slot.
 *
 * Mirrors {@link checkRateLimit}'s window semantics and fail-closed behaviour,
 * but never records the request, so calling it any number of times does not
 * move the bucket. Use this when an attempt was (or will be) counted elsewhere
 * and this call only needs to honour an already-tripped limit.
 */
export async function peekRateLimit(
  key: string,
  { maxRequests, windowSec, failClosed }: RateLimitOptions,
): Promise<RateLimitResult> {
  try {
    const client = getRedis();
    const redisKey = `rl:${key}`;
    const now = Date.now();
    const windowStart = now - windowSec * 1000;

    const res = (await client.eval(
      SLIDING_WINDOW_PEEK_LUA,
      1,
      redisKey,
      String(now),
      String(windowStart),
      String(maxRequests),
    )) as [number, number, string];

    const allowed = res[0] === 1;
    const count = res[1];
    if (!allowed) {
      const oldestTime = res[2] ? Number(res[2]) : now;
      const retryAfterSec = Math.ceil((oldestTime + windowSec * 1000 - now) / 1000);
      return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, retryAfterSec) };
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - count),
      retryAfterSec: 0,
    };
  } catch (err) {
    if (failClosed) {
      console.error("[rate-limit] Redis error on peek, failing CLOSED for security-critical endpoint:", err);
      return { allowed: false, remaining: 0, retryAfterSec: 60 };
    }
    console.error("[rate-limit] Redis error on peek, failing open:", err);
    return { allowed: true, remaining: maxRequests, retryAfterSec: 0 };
  }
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
