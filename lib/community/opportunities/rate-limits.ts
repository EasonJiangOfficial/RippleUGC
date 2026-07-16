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

/**
 * Leader accept/decline THROTTLES — per-user + per-community only. These are
 * safe to run EARLY (before the app is scoped to the leader's community): both
 * keys are already namespaced to the acting user / their own tenant, so an
 * attacker cannot burn another tenant's throttle by supplying a foreign appId.
 */
export function decisionThrottleChecks(
  userId: string,
  communityId: string,
): RateCheck[] {
  return [
    { key: `opp-decision:${userId}`, maxRequests: 60 },
    { key: `community:${communityId}:decision`, maxRequests: 240 },
  ];
}

/**
 * Per-application reversal check (accept↔decline churn), NAMESPACED BY COMMUNITY
 * (codex CX-4). The old global `app-reversal:${appId}` let a leader in tenant A
 * who learned tenant B's appId burn B's reversal bucket for that app. Keying on
 * `${communityId}:${appId}` isolates each tenant's bucket; the route ALSO runs
 * this check only AFTER a community-scoped ownership lookup confirms the app is
 * the leader's, so a foreign appId 404s before any token is spent.
 */
export function reversalCheck(communityId: string, appId: string): RateCheck {
  return {
    key: `app-reversal:${communityId}:${appId}`,
    maxRequests: 10,
    code: "too_many_reversals",
  };
}

/**
 * Leader accept/decline decision — per-user, per-community, per-app reversal.
 * Retained as the composed set (throttles + community-namespaced reversal) for
 * callers/tests that want the full list; the route deliberately SPLITS these so
 * the reversal token is only spent after ownership is confirmed (CX-4).
 */
export function decisionChecks(
  userId: string,
  communityId: string,
  appId: string,
): RateCheck[] {
  return [
    ...decisionThrottleChecks(userId, communityId),
    reversalCheck(communityId, appId),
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
