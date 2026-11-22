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
import { FAIL_FAST_REDIS_OPTIONS } from "@/lib/redis-fail-fast";
import IORedis from "ioredis";
import { checkRateLimit, type RateLimitResult } from "@/lib/rate-limit";
import { getKeyPrefix } from "@/lib/redis-namespace";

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

// ─── Daily generation cap (idempotent, releasable) ───────────────────────────

/**
 * Dedicated Redis client for the daily-generation-cap reservation.
 *
 * The generic `checkRateLimit` sliding-window limiter cannot express the two
 * properties this cap needs (its member is a random per-call token):
 *   1. Idempotency — a BullMQ retry of the SAME generation must NOT consume a
 *      second slot.
 *   2. Release — a generation that ends up NOT spending real Claude-CLI cost
 *      (cache hit) or FAILS before/at the CLI step must give its slot back.
 * So the cap is a sorted set whose MEMBER is a stable per-generation
 * reservation id, mutated by the two Lua scripts below.
 *
 * Reuses the same Redis instance as the rest of the app (REDIS_URL) — no new
 * datastore. `lazyConnect` + suppressed error events mirror `lib/rate-limit.ts`
 * so an unavailable Redis degrades gracefully rather than throwing on import.
 */
let capRedis: IORedis | null = null;
function getCapRedis(): IORedis {
  if (!capRedis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    capRedis = new IORedis(url, {
      maxRetriesPerRequest: 1,
      ...FAIL_FAST_REDIS_OPTIONS,
      lazyConnect: true,
      keyPrefix: getKeyPrefix(),
    });
    capRedis.on("error", () => {}); // suppress connection errors (fail open)
  }
  return capRedis;
}

/** Sorted-set key for the daily cap, keyed by the UTC date. */
function capKey(day: string): string {
  return `rl:pf:genday:${day}`;
}

/**
 * Idempotent reservation. The MEMBER is the caller-supplied `reservationId`
 * (the PortfolioJob row id) so a retry of the same generation re-presents the
 * same member:
 *   - member already present  → already reserved, return 1 WITHOUT counting it
 *     twice (closes the per-retry double-count).
 *   - count >= cap            → deny (return 0).
 *   - otherwise               → ZADD member + refresh EXPIRE, return 1.
 * `ZCARD` is read AFTER a defensive `EXISTS`-style check so a present member is
 * never re-added.
 */
const RESERVE_LUA = `
local key = KEYS[1]
local member = ARGV[1]
local maxRequests = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
if redis.call('ZSCORE', key, member) then
  redis.call('EXPIRE', key, ttl)
  return 1
end
local count = redis.call('ZCARD', key)
if count >= maxRequests then
  return 0
end
redis.call('ZADD', key, ARGV[4], member)
redis.call('EXPIRE', key, ttl)
return 1
`;

/**
 * Global daily generation cap. Uses a fixed window keyed by the UTC date so
 * the worker can refuse to start a run when the cap is hit (operational
 * protection against runaway Claude-CLI usage).
 *
 * The cap is admin-configurable via `PortfolioSettings.maxGenerationsPerDay`;
 * callers should pass that value. When omitted, falls back to the
 * `PORTFOLIO_MAX_GENERATIONS_PER_DAY` env var, then a default of 25.
 *
 * `reservationId` makes the reservation IDEMPOTENT: pass a stable per-
 * generation id (the PortfolioJob row id). A BullMQ retry of the same job
 * re-presents the same member and re-uses its already-counted slot instead of
 * burning a second one. Pair every successful reservation with
 * {@link releaseDailyGenerationSlot} on any path that does NOT spend real CLI
 * cost (cache hit) or fails before/at the CLI step.
 *
 * Returns `true` when a generation is allowed and a slot is held for
 * `reservationId` (or was already held by it).
 *
 * Fails OPEN on a Redis outage: this is an operational guardrail, not a
 * security boundary, so a Redis blip must not block every generation. (The
 * legacy `checkRateLimit` path also failed open here.)
 */
export async function reserveDailyGenerationSlot(
  cap?: number,
  reservationId?: string,
): Promise<boolean> {
  const resolved =
    cap ?? Number(process.env.PORTFOLIO_MAX_GENERATIONS_PER_DAY ?? 25);
  if (!Number.isFinite(resolved) || resolved <= 0) return true; // no cap

  const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)

  // No stable reservation id → fall back to the legacy per-call limiter. This
  // preserves the original (non-idempotent) behaviour for any caller that
  // doesn't opt into the releasable path, so existing callers/tests keep
  // working. New worker call sites always pass a reservationId.
  if (!reservationId) {
    const result = await checkRateLimit(`pf:genday:${day}`, {
      maxRequests: resolved,
      windowSec: 86_400,
    });
    return result.allowed;
  }

  try {
    const res = (await getCapRedis().eval(
      RESERVE_LUA,
      1,
      capKey(day),
      reservationId,
      String(resolved),
      String(86_400),
      String(Date.now()),
    )) as number;
    return res === 1;
  } catch (err) {
    // Operational guardrail — fail open so a Redis outage doesn't halt every
    // portfolio generation.
    console.error(
      "[portfolio-rate-limit] daily-cap reserve failed (failing open):",
      err,
    );
    return true;
  }
}

/**
 * Release a previously-reserved daily-generation slot.
 *
 * Called by the worker when a reserved generation does NOT consume real
 * Claude-CLI cost — a skill-output cache hit (no CLI run) or a failure before/
 * at the CLI step. Removing the member frees the slot for another real run so
 * the cap counts ACTUAL generations, not attempts that never spent.
 *
 * Idempotent + best-effort: a missing member is a no-op, and any Redis error
 * is swallowed (a failed release at worst leaves the slot counted, which is the
 * safe direction — it never over-admits).
 */
export async function releaseDailyGenerationSlot(
  reservationId: string,
): Promise<void> {
  if (!reservationId) return;
  const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  try {
    await getCapRedis().zrem(capKey(day), reservationId);
  } catch (err) {
    console.error(
      "[portfolio-rate-limit] daily-cap release failed (ignored):",
      err,
    );
  }
}

// ─── Trial 24h-reminder de-dup ───────────────────────────────────────────────

/**
 * Marker TTL for a sent trial reminder. The reminder window is the final 24h
 * of a trial, so a marker only needs to outlive that window. 48h gives ample
 * slack (clock skew, a delayed sweep) and then the key auto-expires so the
 * marker set never grows without bound.
 */
const TRIAL_REMINDER_TTL_SEC = 48 * 60 * 60;

/**
 * Claim the right to send a trial 24h-reminder email for `portfolioId` exactly
 * ONCE per trial window. The hourly lifecycle cron's predicate
 * (`shouldSendReminder`) is true for the WHOLE final-24h window, so without a
 * de-dup the same reminder is re-sent every hour (~24×). There is no
 * `reminderSentAt` column to flip (a schema migration is deferred), so we mint
 * a Redis "send-once" marker instead.
 *
 * Keyed by `(portfolioId, trialEndsAt)`: the trial-end epoch is folded into the
 * key so a genuinely NEW trial window (different `trialEndsAt`) can claim a
 * fresh reminder, while every hourly tick inside ONE window collapses onto the
 * same key. `SET key 1 NX PX ttl` is the atomic claim:
 *   - returns "OK" → first claimer this window → send the email.
 *   - returns null → already claimed → skip.
 *
 * Fails CLOSED: on a Redis error we return `false` (do NOT send). Suppressing a
 * reminder on a Redis blip is the safe direction — failing OPEN would resurrect
 * exactly the every-hour spam this guard exists to stop.
 */
export async function claimTrialReminder(
  portfolioId: string,
  trialEndsAt: Date,
): Promise<boolean> {
  if (!portfolioId || !trialEndsAt) return false;
  const key = `rl:pf:trial-reminder:${portfolioId}:${trialEndsAt.getTime()}`;
  try {
    const res = await getCapRedis().set(
      key,
      "1",
      "PX",
      TRIAL_REMINDER_TTL_SEC * 1000,
      "NX",
    );
    return res === "OK";
  } catch (err) {
    // Fail closed — never send when we can't prove this is the first claim.
    console.error(
      "[portfolio-rate-limit] trial-reminder claim failed (suppressing send):",
      err,
    );
    return false;
  }
}
