/**
 * Rate-limit policy + a daily generation cap for the Portfolio Maker.
 *
 * Thin wrappers over the shared `lib/rate-limit.ts` sliding-window limiter so
 * the public, no-auth endpoints have a single place that defines their limits.
 *
 * Endpoints that spend real money / infra on each call (creating a portfolio
 * + generation job, presigning S3 uploads, opening a Stripe session) use
 * `failClosed: true`: if Redis is unavailable the request is denied rather
 * than allowed unthrottled. The cheap, idempotent read paths fail open.
 */
import { checkRateLimit, type RateLimitResult } from "@/lib/rate-limit";

/** Per-IP limit for the multi-asset upload-url endpoint (presigns S3 PUTs). */
export function limitUploadUrl(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:upload:${ip}`, {
    maxRequests: 60,
    windowSec: 600,
    failClosed: true,
  });
}

/** Per-IP limit for the heavy submit endpoint (creates a portfolio + job). */
export function limitSubmitByIp(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:submit:ip:${ip}`, {
    maxRequests: 3,
    windowSec: 3600,
    failClosed: true,
  });
}

/** Per-email limit for submit — prevents one address spamming portfolios. */
export function limitSubmitByEmail(email: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:submit:email:${email.toLowerCase()}`, {
    maxRequests: 3,
    windowSec: 86_400,
    failClosed: true,
  });
}

/** Per-IP limit for the resend-link endpoint (sends an email each call). */
export function limitResendLink(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:resend:${ip}`, {
    maxRequests: 5,
    windowSec: 3600,
    failClosed: true,
  });
}

/** Per-portfolio limit for regeneration requests (each triggers a CLI run). */
export function limitRegenerate(portfolioId: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:regen:${portfolioId}`, {
    maxRequests: 6,
    windowSec: 3600,
    failClosed: true,
  });
}

/**
 * Per-IP attempt limit for magic-link verification on public read endpoints.
 * Throttles invalid-token sprays before they reach hashing + DB lookups.
 */
export function limitTokenVerify(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:tokverify:${ip}`, {
    maxRequests: 120,
    windowSec: 60,
  });
}

/**
 * Per-IP attempt limit for the `/api/portfolio/[id]/keep` email-confirmation
 * relay — each call creates a Stripe Checkout session, so we cap it tighter
 * than read paths. failClosed protects against an attacker pinning Redis
 * down to enumerate emails by brute force.
 */
export function limitKeepLiveByIp(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`pf:keep:ip:${ip}`, {
    maxRequests: 10,
    windowSec: 600,
    failClosed: true,
  });
}

/**
 * Per-portfolio attempt limit for the same endpoint — caps brute-force email
 * guesses against a single portfolio even when distributed across IPs.
 */
export function limitKeepLiveByPortfolio(
  portfolioId: string,
): Promise<RateLimitResult> {
  return checkRateLimit(`pf:keep:pf:${portfolioId}`, {
    maxRequests: 10,
    windowSec: 600,
    failClosed: true,
  });
}

/**
 * Global daily generation cap. Uses a fixed window keyed by the UTC date so
 * the worker can refuse to start a run when the cap is hit (operational
 * protection against runaway Claude-CLI usage).
 *
 * The cap is admin-configurable via `PortfolioSettings.maxGenerationsPerDay`;
 * callers should pass that value. When omitted, falls back to the
 * `PORTFOLIO_MAX_GENERATIONS_PER_DAY` env var, then a default of 25.
 *
 * Returns `true` when a generation is allowed and reserves a slot.
 */
export async function reserveDailyGenerationSlot(
  cap?: number,
): Promise<boolean> {
  const resolved =
    cap ?? Number(process.env.PORTFOLIO_MAX_GENERATIONS_PER_DAY ?? 25);
  if (!Number.isFinite(resolved) || resolved <= 0) return true; // no cap
  const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  const result = await checkRateLimit(`pf:genday:${day}`, {
    maxRequests: resolved,
    windowSec: 86_400,
  });
  return result.allowed;
}
