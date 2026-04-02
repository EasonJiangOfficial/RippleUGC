/**
 * Redis-backed rate limiter using @upstash/ratelimit.
 *
 * Uses a sliding window approach stored in Upstash Redis.
 * Works correctly across serverless cold starts and multiple instances.
 */
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});

// Pre-configured limiters for common use cases
const limiters = new Map<string, Ratelimit>();

function getLimiter(maxRequests: number, windowSec: number): Ratelimit {
  const key = `${maxRequests}:${windowSec}`;
  let limiter = limiters.get(key);
  if (!limiter) {
    limiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(maxRequests, `${windowSec} s`),
      analytics: false,
      prefix: "rl",
    });
    limiters.set(key, limiter);
  }
  return limiter;
}

interface RateLimitOptions {
  /** Maximum number of requests allowed in the window */
  maxRequests: number;
  /** Window size in seconds */
  windowSec: number;
}

interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Check if a request should be rate-limited.
 * @param key Unique identifier (e.g., IP address, userId, or route+IP combo)
 */
export async function checkRateLimit(
  key: string,
  { maxRequests, windowSec }: RateLimitOptions,
): Promise<RateLimitResult> {
  try {
    const limiter = getLimiter(maxRequests, windowSec);
    const result = await limiter.limit(key);
    return {
      allowed: result.success,
      remaining: result.remaining,
      retryAfterSec: result.success
        ? 0
        : Math.ceil((result.reset - Date.now()) / 1000),
    };
  } catch (err) {
    // If Redis is down, allow the request (fail open) but log
    console.error("[rate-limit] Redis error, failing open:", err);
    return { allowed: true, remaining: maxRequests, retryAfterSec: 0 };
  }
}

/**
 * Get the client IP from a request.
 * Prefers x-real-ip (set by Vercel, cannot be spoofed by clients),
 * falls back to first entry in x-forwarded-for.
 */
export function getClientIp(req: Request): string {
  // x-real-ip is set by the reverse proxy and can't be spoofed by end users
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}
