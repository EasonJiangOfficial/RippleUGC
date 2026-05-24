/**
 * Atomic UTC-day refresh counter helper shared by:
 *   - POST /api/dashboard
 *   - POST /api/campaigns/[id]/refresh-views
 *
 * Both routes share the same `User.dashboardRefreshCount` /
 * `dashboardRefreshDate` columns. They need three things:
 *
 *   1. UTC-day reset (not local-TZ — server can run anywhere).
 *   2. Atomic check-and-increment so concurrent requests can't both pass a
 *      stale "under cap" check and both increment.
 *   3. Counter never exceeds the cap and never under-counts a successful
 *      refresh under concurrent UTC rollover.
 *
 * The naive single `updateMany` had a subtle race at UTC rollover: two
 * concurrent requests both observe `isToday = false` on the application
 * side, both run an `updateMany` that resets to 1, and the second one
 * silently consumes a slot for free (codex round-2 finding). To avoid this,
 * we issue TWO writes whose conditions are mutually exclusive on the DB:
 *
 *   A) "Today bucket, still under cap" → `{ increment: 1 }`
 *   B) "Stored date is not today (or null)" → set count to `1`, stamp today
 *
 * The first write that matches wins; the other matches zero rows. The
 * caller's stale `isToday` never influences the write value.
 *
 * Returns `{ claimed: boolean }`. When `claimed` is false the caller must
 * 429 — no expensive sync should happen for a losing racer.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { utcStartOfDay } from "@/lib/date-utc";

type PrismaUserDelegate = PrismaClient["user"];

export interface ClaimResult {
  /** True if the slot was acquired; false if the cap is full. */
  claimed: boolean;
  /**
   * The DB count AFTER this claim (only meaningful when claimed is true).
   * Read directly from the row post-write so it reflects any concurrent
   * increments — the route's stale pre-claim count would lag under load.
   * Undefined on a failed claim.
   */
  count?: number;
}

/**
 * Caller-provided context for `claimDailyRefresh`.
 *
 * `plan` is the user's billing tier (FREE / PRO / ...) and is preserved
 * for error-message construction in the caller. `isAdmin` is the
 * authoritative "bypass the cap entirely" signal sourced from
 * `User.adminRole === "ADMIN"` — NOT from `plan`, because `plan` tracks
 * billing while `adminRole` tracks platform permission. The previous
 * shape (single `plan: string` checked for `"ADMIN"`) silently never
 * fired the bypass because `adminRole` lives in a different column.
 */
export interface ClaimContext {
  /** User billing plan (FREE | PRO | ADMIN | ...). Used for error copy only. */
  plan: string;
  /** True iff `user.adminRole === "ADMIN"`. Sole gate for cap bypass. */
  isAdmin: boolean;
}

/**
 * Atomically claim one daily refresh slot for `userId`.
 *
 * - `ctx.isAdmin: true` bypasses the cap entirely (still stamps the row so
 *   the dashboard's "X / cap" counter reflects activity).
 * - `now` is captured ONCE by the caller and reused for the UTC-day key
 *   and the row stamp so a request crossing 00:00 UTC can't straddle two
 *   buckets.
 */
export async function claimDailyRefresh(
  user: PrismaUserDelegate,
  userId: string,
  ctx: ClaimContext,
  maxRefreshes: number,
  now: Date,
): Promise<ClaimResult> {
  const todayStart = utcStartOfDay(now);
  // Half-open `[todayStart, tomorrowStart)` window — any date outside this
  // is "not today" for the purposes of branch A. Bounding the upper end
  // prevents future-dated rows (clock skew, bad data, a previous bug) from
  // being treated as today's bucket and incremented forever. `getRefreshStatus`
  // in the route uses `isSameUtcDay` which is also half-open; this keeps
  // the precheck and the helper aligned.
  const tomorrowStart = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);

  // Cap of 0 (or negative) means "disabled for this plan". Branch B
  // would still let through one refresh by resetting a stale/null/future
  // row to `1`, so explicitly short-circuit. Admin (by adminRole) is the
  // one identity that bypasses the cap entirely (handled below).
  if (!ctx.isAdmin && maxRefreshes <= 0) {
    return { claimed: false };
  }

  // ADMIN: unconditional increment + stamp (no cap, no reset semantics
  // because admins shouldn't be reset to 1 either — they just keep
  // going). Same WHERE shape so we can use `updateMany` for everyone.
  // Gate by `ctx.isAdmin` (User.adminRole), NOT by ctx.plan — those are
  // different fields and `plan === "ADMIN"` would never fire for the
  // typical admin who is on a FREE/PRO billing plan but has
  // adminRole=ADMIN.
  if (ctx.isAdmin) {
    const res = await user.updateMany({
      where: { id: userId },
      data: {
        dashboardRefreshCount: { increment: 1 },
        dashboardRefreshDate: now,
      },
    });
    if (res.count === 0) return { claimed: false };
    const count = await readCount(user, userId);
    return { claimed: true, count };
  }

  // Branch A: today's bucket exists and is still under the cap.
  // Bounded on both sides — future-dated rows fall through to branch B
  // (which treats them as "not today" and resets), so they can't drag
  // a permanent free pass.
  const incrementToday = await user.updateMany({
    where: {
      id: userId,
      dashboardRefreshDate: { gte: todayStart, lt: tomorrowStart },
      dashboardRefreshCount: { lt: maxRefreshes },
    },
    data: {
      dashboardRefreshCount: { increment: 1 },
      dashboardRefreshDate: now,
    },
  });
  if (incrementToday.count > 0) {
    const count = await readCount(user, userId);
    return { claimed: true, count };
  }

  // Branch B: the stored date is NOT today (null, before today, OR
  // after today — future). Start a fresh bucket at 1. Mutually
  // exclusive with branch A.
  const resetForToday = await user.updateMany({
    where: {
      id: userId,
      OR: [
        { dashboardRefreshDate: null },
        { dashboardRefreshDate: { lt: todayStart } },
        { dashboardRefreshDate: { gte: tomorrowStart } },
      ],
    },
    data: {
      dashboardRefreshCount: 1,
      dashboardRefreshDate: now,
    },
  });
  if (resetForToday.count > 0) {
    const count = await readCount(user, userId);
    return { claimed: true, count };
  }

  // Branch C (rollover-race retry): both branches missed. This happens
  // when racer A and racer B both observed yesterday's row, A took
  // branch B and reset to today's count=1, and B's branch B then
  // mismatched (date is now today). B still has a legitimate slot to
  // claim — retry branch A once. If THIS also misses, the cap is truly
  // full and we return `claimed:false`.
  //
  // Without this retry the helper would 429 a request that should
  // succeed, which is exactly the "false 429" finding from codex round
  // 3. The retry is bounded (single attempt) — repeated misses here
  // genuinely mean the cap is full.
  const retryIncrement = await user.updateMany({
    where: {
      id: userId,
      dashboardRefreshDate: { gte: todayStart, lt: tomorrowStart },
      dashboardRefreshCount: { lt: maxRefreshes },
    },
    data: {
      dashboardRefreshCount: { increment: 1 },
      dashboardRefreshDate: now,
    },
  });
  if (retryIncrement.count > 0) {
    const count = await readCount(user, userId);
    return { claimed: true, count };
  }
  return { claimed: false };
}

/**
 * UI-facing helper: compute "refreshes remaining today" for display,
 * floored at zero. Admins' `used` can exceed `cap` (because the cap is
 * bypassed entirely), and a negative remaining count would otherwise
 * disable the refresh button or render as "-2 refreshes left". This
 * mirrors the API response's `refreshesRemaining` so callers can use
 * either path consistently.
 */
export function flooredRemaining(cap: number, used: number): number {
  const remaining = cap - used;
  return remaining > 0 ? remaining : 0;
}

/** Read the user's authoritative post-claim count from the row. */
async function readCount(
  user: PrismaUserDelegate,
  userId: string,
): Promise<number> {
  const row = await user.findUnique({
    where: { id: userId },
    select: { dashboardRefreshCount: true },
  });
  return row?.dashboardRefreshCount ?? 0;
}

/**
 * Re-export the prisma-update shape so route handlers can type their
 * mocks without importing Prisma directly in tests.
 */
export type { Prisma };
