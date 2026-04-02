/**
 * Simple in-memory rate limiter for API routes.
 * Uses a sliding window approach with configurable max requests and window size.
 *
 * For production at scale, replace with Redis-backed limiter.
 */

const requestCounts = new Map<string, { count: number; resetAt: number }>();

// Clean up stale entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of requestCounts) {
    if (value.resetAt < now) {
      requestCounts.delete(key);
    }
  }
}, 5 * 60 * 1000);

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
export function checkRateLimit(
  key: string,
  { maxRequests, windowSec }: RateLimitOptions
): RateLimitResult {
  const now = Date.now();
  const entry = requestCounts.get(key);

  if (!entry || entry.resetAt < now) {
    // New window
    requestCounts.set(key, { count: 1, resetAt: now + windowSec * 1000 });
    return { allowed: true, remaining: maxRequests - 1, retryAfterSec: 0 };
  }

  if (entry.count >= maxRequests) {
    const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  entry.count += 1;
  return {
    allowed: true,
    remaining: maxRequests - entry.count,
    retryAfterSec: 0,
  };
}

/**
 * Get the client IP from a NextRequest.
 */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
