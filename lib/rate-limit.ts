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

    // Atomic pipeline: remove expired entries, count current, add new entry, set TTL
    const pipeline = client.pipeline();
    pipeline.zremrangebyscore(redisKey, 0, windowStart);
    pipeline.zcard(redisKey);
    pipeline.zadd(redisKey, now, `${now}:${Math.random()}`);
    pipeline.expire(redisKey, windowSec);

    const results = await pipeline.exec();
    const count = (results?.[1]?.[1] as number) ?? 0;

    if (count >= maxRequests) {
      // Get the oldest entry in the window to calculate retry time
      const oldest = await client.zrange(redisKey, 0, 0, "WITHSCORES");
      const oldestTime = oldest.length >= 2 ? Number(oldest[1]) : now;
      const retryAfterSec = Math.ceil((oldestTime + windowSec * 1000 - now) / 1000);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, retryAfterSec),
      };
    }

    return {
      allowed: true,
      remaining: maxRequests - count - 1,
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
 * Get the client IP from a request.
 * Prefers x-real-ip (set by reverse proxy, cannot be spoofed by clients),
 * falls back to first entry in x-forwarded-for.
 */
export function getClientIp(req: Request): string {
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}
