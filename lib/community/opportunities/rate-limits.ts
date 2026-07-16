/**
 * lib/community/opportunities/rate-limits.ts — the Opportunities write-path rate
 * limits (plan §5). EVERY check passes `failClosed: true` — the shared limiter
 * defaults to fail-OPEN, and these mutating paths deliberately DENY during a
 * Redis outage (documented CONCERN, plan §11) rather than wave writes through.
 *
 * Two axes, both enforced (F7):
 *   - per-USER   (one actor's rate),
 *   - per-COMMUNITY (stops several managers multiplying one tenant's fan-out),
 *   - per-APP reversal (accept↔decline churn on a single application).
 *
 * A denial returns the offending `code` (default `rate_limited`, the reversal
 * limit → `too_many_reversals`) so the route returns 429 with the right body.
 */
import { checkRateLimit } from "@/lib/rate-limit";

const HOUR = 3600;

export interface RateCheck {
  key: string;
  maxRequests: number;
  /** Overrides the default `rate_limited` code on denial (e.g. reversal). */
  code?: string;
}

export interface RateOutcome {
  allowed: boolean;
  retryAfterSec: number;
  code: string;
}

/** Leader POST create. */
export function postCreateChecks(
  userId: string,
  communityId: string,
): RateCheck[] {
  return [
    { key: `opp-post:${userId}`, maxRequests: 30 },
    { key: `community:${communityId}:post`, maxRequests: 120 },
  ];
}

/** Leader approve / reopen (any PATCH whose target status is OPEN). */
export function approveChecks(
  userId: string,
  communityId: string,
): RateCheck[] {
  return [
    { key: `opp-approve:${userId}`, maxRequests: 60 },
    { key: `community:${communityId}:approve`, maxRequests: 240 },
  ];
}

/** Member referral submit. */
export function referralChecks(userId: string): RateCheck[] {
  return [{ key: `opp-referral:${userId}`, maxRequests: 10 }];
}

/** Member application submit. */
export function applyChecks(userId: string): RateCheck[] {
  return [{ key: `opp-apply:${userId}`, maxRequests: 60 }];
}

/** Leader accept/decline decision — per-user, per-community, per-app reversal. */
export function decisionChecks(
  userId: string,
  communityId: string,
  appId: string,
): RateCheck[] {
  return [
    { key: `opp-decision:${userId}`, maxRequests: 60 },
    { key: `community:${communityId}:decision`, maxRequests: 240 },
    {
      key: `app-reversal:${appId}`,
      maxRequests: 10,
      code: "too_many_reversals",
    },
  ];
}

/**
 * Run every check (fail-CLOSED) and return the FIRST denial, else allowed. Each
 * check consumes a token — a subsequent denial does not un-consume an earlier
 * allowed one, which is acceptable for these low-frequency write paths.
 */
export async function enforceRateLimits(
  checks: readonly RateCheck[],
): Promise<RateOutcome> {
  for (const c of checks) {
    const res = await checkRateLimit(c.key, {
      maxRequests: c.maxRequests,
      windowSec: HOUR,
      failClosed: true,
    });
    if (!res.allowed) {
      return {
        allowed: false,
        retryAfterSec: res.retryAfterSec,
        code: c.code ?? "rate_limited",
      };
    }
  }
  return { allowed: true, retryAfterSec: 0, code: "" };
}
