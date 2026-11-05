/**
 * Hourly refresh crons — TWO INDEPENDENT LANES.
 *
 * ─── WHAT WENT WRONG (measured against production 2026-07-26/27) ────────────
 *
 * Both lanes used to live inside ONE `withCronLock("refresh-orchestrator")`
 * body, run SERIALLY, with the heavy one first:
 *
 *     runAutoRefreshViewsJob()      ← 55 users, 6,259 posts, 2,946,427 ms
 *     runInspirationRefreshJob()    ← enqueue-only, seconds
 *
 * Consequences, all of them real:
 *
 * 1. HEAD-OF-LINE FAILURE. `await runAutoRefreshViewsJob(settings)` had no
 *    try/catch of its own — only the tick-wide one. Any throw that escaped its
 *    inner per-account guards (the un-guarded `prisma.user.findMany`, most
 *    obviously) jumped straight to the tick-wide catch, so the rotation block
 *    below it NEVER EXECUTED. Worse, that catch still stamped the SHARED
 *    `refresh-orchestrator` heartbeat with `lastRunAt = now`, which made
 *    `shouldRunAutoRefresh` answer "already-ran-today" for every later tick
 *    that day. And FIX 4's same-day error-retry could not rescue it either: it
 *    only engages when the `inspiration-scraper` heartbeat shows a SAME-DAY
 *    error, and the rotation never ran, so its heartbeat was still yesterday's
 *    → `not-errored-today` → no retry. One view-sync throw therefore silently
 *    suppressed the stray rotation for a whole UTC day.
 *
 * 2. HEAD-OF-LINE LATENCY. Even on the happy path the rotation could not
 *    enqueue anything until the view sync finished — 49 minutes on the
 *    measured tick. Its runtime is unbounded and grows with the fleet
 *    (per-account 2 s + per-user 3 s pacing sleeps, plus provider latency).
 *
 * 3. UNATTRIBUTABLE STALLS. One heartbeat was written for both lanes at the
 *    END of the combined body, so `refresh-orchestrator`, `auto-refresh-views`
 *    and `inspiration-scraper` all carried the SAME timestamp and the SAME
 *    `lastDurationMs`. Nothing in that signal could tell an operator which
 *    lane was slow, or whether the rotation had run at all.
 *
 * 4. A "20 HOURS STALE" HEARTBEAT THAT MEANT NOTHING. The gate is once-per-UTC-
 *    day; every other hourly tick returned BEFORE writing any heartbeat. So
 *    `refresh-orchestrator` was stale for 23 of every 24 hours BY DESIGN, and
 *    a genuinely dead cron looked exactly like a healthy one.
 *
 * ─── THE SPLIT ──────────────────────────────────────────────────────────────
 *
 *   runInspirationRotationTick()  lock "inspiration-rotation"   hb inspiration-scraper
 *   runAutoRefreshViewsTick()     lock "auto-refresh-views"     hb auto-refresh-views
 *
 * Two crons, two Redis locks, two heartbeats, two independent day-gates
 * (each lane reads its OWN heartbeat, never the other's). Neither lane can
 * block, skip, or fail the other — not by throwing, not by being slow, not by
 * holding a lock.
 *
 * The `refresh-orchestrator` heartbeat survives, but its meaning changed: it
 * is now a pure LIVENESS marker for "the hourly orchestrator cron fired",
 * stamped by the cheap rotation lane on EVERY tick including skips. It is no
 * longer an input to any scheduling decision, so a stale one now genuinely
 * means the cron is not firing.
 *
 * The heavy lane is additionally DEADLINE-BOUNDED (see
 * `computeAutoRefreshViewsDeadlineMs`) so a runaway pass can never occupy the
 * lane indefinitely, and its user order is DAY-ROTATED so a truncated run
 * does not starve the same tail users every day. The budget is derived from
 * the FLEET SIZE, not a fixed wall clock — a bound that a healthy system
 * crosses by merely growing is a scheduled outage, not a safety bound.
 */
import type { Prisma, SiteSettings } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
import { deferFailedAccount } from "@/lib/refresh/account-retry";
import { generateHashes } from "@/lib/matching/hash";
import { matchByCaption } from "@/lib/matching/caption-match";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { withCronLock, addDailyProgress, readDailyProgress, isCronLockShuttingDown } from "@/lib/cron-lock";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import {
  getSiteSettings,
  SITE_SETTINGS_JOB_RETRIES,
  SITE_SETTINGS_JOB_RETRY_DELAY_MS,
} from "@/lib/site-settings";
import {
  isAutoRefreshSettingsLoadFailure,
  shouldRunAutoRefresh,
} from "@/lib/auto-refresh-schedule";
import {
  getEffectiveAutoRefreshHour,
  getEffectiveInspirationRefreshHour,
} from "@/lib/refresh-orchestrator-hour";
import {
  readHeartbeat,
  writeHeartbeat,
  type ServiceHeartbeat,
} from "@/lib/worker-heartbeat";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import {
  POPULAR_OR_LINKED_SELECTION_WHERE,
  SCRAPE_ELIGIBLE_CREATOR_WHERE,
} from "@/lib/popular-creator-sync";
import { HANDLE_ALIVE_WHERE } from "@/lib/inspiration/handle-dead-state";
import { utcDateKey } from "@/lib/date-utc";
import {
  decideInspirationErrorRetry,
  INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS,
} from "@/lib/inspiration-error-retry";

// ─── Lane 1: inspiration rotation (enqueue-only, seconds) ───────────────────

/** Redis lock name for the rotation lane. Distinct from the view-sync lane. */
export const INSPIRATION_ROTATION_LOCK_NAME = "inspiration-rotation";

/**
 * The rotation body is two queries plus at most `inspirationMaxScrapePerRun`
 * `scrapeQueue.add()` round-trips — single-digit seconds at any realistic cap.
 * 5 minutes is therefore ~2 orders of magnitude LONGER than the critical
 * section it guards, which is the direction a lock TTL must always err.
 *
 * (The lock this replaces was the exact opposite: worker/index.ts wrapped the
 * combined 49-minute body in `safeWithCronLock("inspiration-refresh", 5 min)`
 * — a TTL ~10x SHORTER than its own critical section. It was masked only by
 * cron-lock's renewal heartbeat and by the inner lock catching the second
 * entrant, but it was a genuine overlap hazard and it is gone now.)
 */
export const INSPIRATION_ROTATION_LOCK_TTL_MS = 5 * 60 * 1000;

// ─── Lane 2: all-user view sync (heavy, deadline-bounded) ───────────────────

/** Redis lock name for the view-sync lane. */
export const AUTO_REFRESH_VIEWS_LOCK_NAME = "auto-refresh-views";

/**
 * ─── WHY THE BUDGET IS PER-USER AND NOT A FIXED WALL CLOCK ──────────────────
 *
 * The first cut of this bound was a flat 50 minutes, and that number was
 * WRONG BY CONSTRUCTION: the production run this whole PR is about measured
 * 2,946,427 ms for 55 users — 49.11 min, only ~1.8% under the bound meant to
 * protect it. Per-user cost is 2,946,427 / 55 = 53.6 s, so the very next
 * iteration to be *started* under a 50-min bound is number 56:
 *
 *     56 × 53.6 s = 50.0 min ≥ deadline → truncate
 *
 * Two more creators connecting an account would have flipped the daily sync
 * into a permanent partial pass — every day, forever, growing. A bound that a
 * healthy system crosses by GROWING is not a safety bound, it is a scheduled
 * outage.
 *
 * The fix is to bound the thing that is actually pathological. Fleet growth is
 * normal and expected; per-user COST blowing up (a provider degrading, a
 * retry storm, an account with a runaway post count) is not. So the budget is
 * granted PER ELIGIBLE USER, and the wall-clock bound falls out of the fleet
 * size instead of contradicting it.
 */

/**
 * Wall-clock budget granted per eligible user. 3 min is ~3.4× the 53.6 s/user
 * measured in production, so ordinary latency variance never truncates — only
 * a sustained >3× per-user regression does, which is exactly the pathology
 * this bound exists to catch.
 */
export const AUTO_REFRESH_VIEWS_MS_PER_USER = 3 * 60 * 1000;

/**
 * Floor for the computed budget. A small fleet still gets a sane allowance —
 * e.g. 4 users where one owns 40 connected accounts must not be truncated by
 * a 12-minute budget. (The loop always starts user 0 regardless: the deadline
 * is checked at the TOP of an iteration and elapsed is ~0 at i=0, so a run can
 * never make zero progress.)
 */
export const AUTO_REFRESH_VIEWS_DEADLINE_FLOOR_MS = 50 * 60 * 1000;

/**
 * Ceiling — the actual pathology bound, and the only fixed wall clock left.
 *
 * 4 h is one sixth of the lane's own 24 h period, which keeps a run and its
 * lock nowhere near tomorrow's scheduled tick, and covers 268 users at the
 * measured 53.6 s/user (~5× the current fleet). Past that the answer is not a
 * bigger number — it is the per-user BullMQ queue already flagged as this
 * PR's follow-up.
 *
 * The deadline bounds the LOOP, not an individual `syncPostsForAccount` call
 * — that call has no timeout of its own — so the true worst case is
 * `deadline + one user's sync`. That overrun is what the lock TTL's slack
 * below exists to cover.
 */
export const AUTO_REFRESH_VIEWS_DEADLINE_CEILING_MS = 4 * 60 * 60 * 1000;

/**
 * Wall-clock budget for a pass over `userCount` eligible users:
 * `clamp(userCount × per-user budget, floor, ceiling)`.
 *
 * Exported and pure so the arithmetic that produced the original near-binding
 * bound is testable rather than re-derived by hand in a comment.
 */
export function computeAutoRefreshViewsDeadlineMs(userCount: number): number {
  const budget = Math.max(0, userCount) * AUTO_REFRESH_VIEWS_MS_PER_USER;
  return Math.min(
    AUTO_REFRESH_VIEWS_DEADLINE_CEILING_MS,
    Math.max(AUTO_REFRESH_VIEWS_DEADLINE_FLOOR_MS, budget),
  );
}

/**
 * Slack for the ONE user the deadline cannot interrupt (it is checked between
 * users, never mid-user — a half-synced user would skip its hash/caption/link
 * steps). 15 min is ~17× the measured per-user cost.
 */
export const AUTO_REFRESH_VIEWS_LOCK_SLACK_MS = 15 * 60 * 1000;

/**
 * A dead holder blocks the lane for at most 30 minutes. Live holders renew
 * every 10 minutes through cron-lock's token-checked heartbeat, so the TTL
 * need not cover the whole deadline budget. Graceful shutdown releases early;
 * daily progress lets a catch-up run resume after an abrupt process death.
 */
export const AUTO_REFRESH_VIEWS_LOCK_TTL_MS = 30 * 60 * 1000;

let autoRefreshViewsInFlight = false;

/**
 * Coverage guarantee for a truncated pass, in UTC days.
 *
 * `rotateForDay` advances the starting offset by exactly ONE user per day, so
 * a pass that covers `covered` of `total` users comes back round to the
 * least-served user within `total - covered + 1` days (see
 * `worstCaseCoverageDays`). Inside this many days truncation is a HEALTHY
 * bounded pass — the tail is served late, not starved — and the lane reports
 * `ok`. Beyond it the day-rotation can no longer promise timely coverage and
 * the lane reports `error`, which is the signal an operator should actually
 * act on.
 */
export const AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS = 7;

/**
 * Worst-case number of UTC days between two refreshes for the LEAST-served
 * user, given a bounded pass covering `covered` of `total` users and a
 * day-rotation that advances the start offset by one user per day.
 *
 * Day d covers users [d, d + covered) mod total, so each user is covered on
 * `covered` days out of every `total` and the longest gap is
 * `total - covered + 1`. Full coverage → 1 (every day). Zero coverage →
 * `Infinity` (nothing ever comes round).
 */
export function worstCaseCoverageDays(covered: number, total: number): number {
  if (total <= 0 || covered >= total) return 1;
  if (covered <= 0) return Infinity;
  return total - covered + 1;
}

export interface AutoRefreshJobResult {
  totalUsers: number;
  usersAlreadyDone: number;
  totalSynced: number;
  totalErrors: number;
  /** True when the process began shutting down; the day is NOT complete. */
  stoppedForShutdown?: boolean;
  /** True when the deadline stopped the loop before every user was processed. */
  truncated: boolean;
  /** Users the deadline left unprocessed this run (0 when not truncated). */
  usersRemaining: number;
  /** The budget this run actually used — fleet-sized unless overridden. */
  deadlineMs: number;
}

export interface AutoRefreshRunOptions {
  /**
   * `Date.now()`-comparable epoch ms the run started. The deadline is
   * `startedAt + budget`, and the budget is only knowable once the eligible
   * users have been counted — so the job computes it, not the caller.
   */
  startedAt: number;
  /** Fixed budget override (tests); defaults to the fleet-sized budget. */
  deadlineMs?: number;
  /** Current time — drives the day-rotation of the user order. */
  now: Date;
  /**
   * Rate-limit pacing sleep. Injectable so tests can drive the deadline logic
   * without real 2 s/3 s waits (and without fake timers deadlocking on a
   * `setTimeout` nobody advances). Defaults to a real sleep.
   */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Deterministically rotate a stably-ordered list by the UTC day, so a run that
 * only gets through the first N items does not process THE SAME first N items
 * every single day.
 *
 * This is the same fairness principle as the rotation lane's `nulls: "first"`
 * ordering: a bounded pass over an ordered pool must walk the pool, or the
 * tail is starved structurally rather than merely served late. Deterministic
 * and stateless (a pure function of the day and the list length), so it needs
 * no cursor, survives worker restarts, and gives the same answer on every
 * replica.
 */
export function rotateForDay<T>(items: T[], now: Date): T[] {
  if (items.length <= 1) return items;
  const dayIndex = Math.floor(now.getTime() / MS_PER_DAY);
  const offset = ((dayIndex % items.length) + items.length) % items.length;
  if (offset === 0) return items;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

/** True when `a` and `b` fall on the same calendar day in UTC. */
function isSameUtcDay(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

/**
 * Daily view + post sync for EVERY live login account, whether or not it is
 * on a UGC deal.
 *
 * ⚠️ WHY NOT "ACCOUNTS ON A DEAL" (2026-11-03). This used to select users
 * through `user.campaigns -> campaign.connectedAccounts`, so an account bound
 * to no deal was never synced. On 2026-10-24 (19:45-19:48Z) four bulk
 * detaches, when the deals those accounts sat on were deleted, set
 * campaignId NULL on 123 accounts of 37 users, and from then on those
 * accounts were silently skipped: a student's page showed videos 15 days old
 * while his channel had posted since. Measured fleet-wide on 2026-11-03: in
 * the prior two days only 2 of ~190 unbound live accounts (43 users) had
 * synced at all. Nothing in this loop reads anything per deal — only site
 * settings — so the deal join was never a real input, only a filter that
 * went wrong.
 *
 * "Live" = not disconnected, token unexpired or refreshable, and on the API rail
 * (`sameRailWhere(true)`: a real access token). Token-less rows — PARTNER
 * handles and public-handle tracking rows — are not this lane's job (the
 * tracking rows have their own sync); here they were a silent no-op that
 * still cost a 2 s pacing sleep each.
 */
async function runAutoRefreshViewsJob(
  settings: SiteSettings,
  options: AutoRefreshRunOptions,
): Promise<AutoRefreshJobResult> {
  const { startedAt, now, sleep = realSleep } = options;
  let totalUsers = 0;
  let totalSynced = 0;
  let totalErrors = 0;

  const liveAccountWhere: Prisma.ConnectedAccountWhereInput = {
    disconnectedAt: null,
    OR: [
      { tokenExpiresAt: { gt: new Date() } },
      { tokenExpiresAt: null },
      // Expired but refreshable: ensureFreshAccountToken renews it below.
      // Explicit `not: null` so NULL can never slip through the `<> ''` test.
      { AND: [{ refreshToken: { not: null } }, { refreshToken: { not: "" } }] },
    ],
    ...sameRailWhere(true),
  };

  const users = await prisma.user.findMany({
    where: { connectedAccounts: { some: liveAccountWhere } },
    // STABLE base order — `rotateForDay` below is only meaningful if the
    // underlying sequence is the same from day to day. An unordered findMany
    // makes the rotation a no-op dressed up as fairness.
    orderBy: { id: "asc" },
    include: {
      // Stable account order too, so a run's sync order is reproducible.
      connectedAccounts: { where: liveAccountWhere, orderBy: { id: "asc" } },
    },
  });

  // The budget is FLEET-SIZED, so it can only be computed once the eligible
  // users are known. That ordering is the whole repair: a bound derived from
  // the work in front of it cannot be crossed by the work simply growing.
  const deadlineMs =
    options.deadlineMs ?? computeAutoRefreshViewsDeadlineMs(users.length);
  const deadlineAt = startedAt + deadlineMs;

  const day = now.toISOString().slice(0, 10);
  const done = await readDailyProgress(AUTO_REFRESH_VIEWS_LOCK_NAME, day);
  const ordered = rotateForDay(users, now).filter((user) => !done.has(user.id));
  const usersAlreadyDone = users.length - ordered.length;

  for (let i = 0; i < ordered.length; i++) {
    // SHUTDOWN — this lane's lock is released at SIGTERM, so a new container
    // may already be running. Start no new user; the progress set lets the
    // next catch-up resume from here.
    if (isCronLockShuttingDown()) {
      console.log(
        `[auto-refresh-views] Shutting down — stopping after ${totalUsers}/${ordered.length} user(s).`,
      );
      return {
        totalUsers,
        usersAlreadyDone,
        totalSynced,
        totalErrors,
        stoppedForShutdown: true,
        truncated: true,
        usersRemaining: ordered.length - i,
        deadlineMs,
      };
    }
    // DEADLINE — checked before STARTING a user, never mid-user: a half-synced
    // user would leave its hash/caption/link matching steps unrun. Bounding at
    // user granularity means the overrun is at most one user's sync, which is
    // exactly the slack AUTO_REFRESH_VIEWS_LOCK_SLACK_MS budgets for.
    if (Date.now() >= deadlineAt) {
      const usersRemaining = ordered.length - i;
      const coverageDays = worstCaseCoverageDays(totalUsers, ordered.length);
      console.warn(
        `[auto-refresh-views] Budget of ${Math.round(deadlineMs / 60000)}m ` +
          `spent after ${totalUsers}/${ordered.length} user(s) — ` +
          `${usersRemaining} user(s) NOT refreshed this run. Tomorrow's run ` +
          `starts one position further along (day-rotated order), so the ` +
          `least-served user comes back round within ${coverageDays} day(s). ` +
          `Sustained truncation means per-user cost has regressed past the ` +
          `${Math.round(AUTO_REFRESH_VIEWS_MS_PER_USER / 1000)}s/user budget, ` +
          `or the fleet has outgrown a single-tick sync.`,
      );
      return {
        totalUsers,
        usersAlreadyDone,
        totalSynced,
        totalErrors,
        truncated: true,
        usersRemaining,
        deadlineMs,
      };
    }

    const user = ordered[i];
    totalUsers++;
    const syncedAccountIds = new Set<string>();

    for (const account of user.connectedAccounts) {
      // Belt-and-braces: the relation already yields each row once, but one
      // account must never be synced (and paced) twice in a user's pass.
      if (syncedAccountIds.has(account.id)) continue;
      syncedAccountIds.add(account.id);

      const label = `${account.platform} @${account.username}`;
      try {
        const fresh = await ensureFreshAccountToken(account);
        const result = await syncPostsForAccount(fresh, {
          viewFreezeDays: settings.viewFreezeDays,
        });
        totalSynced += result.synced;
        if (result.errors > 0) totalErrors += result.errors;
        await sleep(2000);
      } catch (err) {
        totalErrors++;
        if (err instanceof PfmFeedRetryDeferred) {
          try {
            await deferFailedAccount(account, err.notBefore, now.toISOString().slice(0, 10));
          } catch (enqueueError) {
            console.error("[auto-refresh-views] Failed to persist account retry:", enqueueError);
          }
        }
        console.error(`[auto-refresh-views] Error syncing ${label}:`, err instanceof Error ? err.message : "Unknown error");
      }
    }

    try {
      await generateHashes(user.id);
    } catch (e) {
      console.error("[auto-refresh-views] Hash generation error:", e);
    }
    try {
      await matchByCaption(user.id);
    } catch (e) {
      console.error("[auto-refresh-views] Caption match error:", e);
    }
    try {
      await linkFromScheduledPosts(user.id);
    } catch (e) {
      console.error("[auto-refresh-views] Scheduled post linking error:", e);
    }

    await addDailyProgress(AUTO_REFRESH_VIEWS_LOCK_NAME, day, user.id);
    await sleep(3000);
  }

  return {
    totalUsers,
    usersAlreadyDone,
    totalSynced,
    totalErrors,
    truncated: false,
    usersRemaining: 0,
    deadlineMs,
  };
}

/**
 * ROTATION SCOPE — strays only (PR-A item 1).
 *
 * This tick used to select every non-YOUTUBE PublicCreator, oldest
 * `lastScrapedAt` first. That double-scraped every isPopular / campaign-
 * linked creator once the rotation cap allowed it — those are ALREADY
 * covered daily by worker/popular-creator-daily-sync.ts (see
 * POPULAR_OR_LINKED_SELECTION_WHERE), so this tick's job is now the
 * complement: rotate through the "stray" creators (neither popular nor
 * linked into an active campaign) that daily-sync never touches.
 *
 * The NOT(OR[...]) below reuses POPULAR_OR_LINKED_SELECTION_WHERE.OR
 * directly (the SAME exported array daily-sync's own selection uses) so the
 * two selections can never silently drift apart — see
 * lib/popular-creator-sync.ts for the underlying predicates
 * (ELIGIBLE_CAMPAIGN_LINK_WHERE / CAMPAIGN_LINKED_INSPIRATION_WHERE).
 *
 * FACEBOOK is excluded here — it is the ONE platform with no data source at
 * all (see the unsupported-platform branch in
 * lib/scrape/refresh-public-creator.ts), so selecting it just burns rotation
 * slots on creators that always no-op. Item 2 of this PR additionally stamps
 * lastScrapedAt on that no-op path so any FACEBOOK rows that slip through
 * some other selection path still rotate out instead of sorting oldest-first
 * forever.
 *
 * ⚠️ YOUTUBE IS NO LONGER EXCLUDED (2026-09-02). It has a real source now —
 * the YouTube Data API v3 (lib/scrape/youtube-inspiration.ts, 3 quota units
 * per creator) — and this rotation is what finally reaches the 66 YouTube
 * rows that had never been scraped once. The exclusion lives in
 * UNSYNCABLE_PLATFORMS (lib/popular-creator-sync.ts), reached through
 * SCRAPE_ELIGIBLE_CREATOR_WHERE below, so removing YouTube there removed it
 * from BOTH this rotation and the daily-sync selection at the same time.
 */
export const STRAY_ROTATION_WHERE: Prisma.PublicCreatorWhereInput = {
  // FACEBOOK is excluded UNLESS the row carries a live Post-for-Me source
  // account, which refreshPublicCreator's PFM-preferred branch can refresh out
  // of PlatformPost for free (see SCRAPE_ELIGIBLE_CREATOR_WHERE, the same
  // object the daily-sync selection uses so the two cannot drift). In practice
  // FACEBOOK can never qualify — that predicate's platform arm excludes it.
  AND: [SCRAPE_ELIGIBLE_CREATOR_WHERE],
  ...HANDLE_ALIVE_WHERE,
  NOT: { OR: POPULAR_OR_LINKED_SELECTION_WHERE.OR },
};

/** Exported for tests — otherwise only called from runInspirationRotationTick. */
export async function runInspirationRefreshJob(
  settings: SiteSettings,
): Promise<number> {
  const { scrapeQueue } = await import("@/lib/queue");
  const cap = settings.inspirationMaxScrapePerRun;
  const creators = await prisma.publicCreator.findMany({
    where: STRAY_ROTATION_WHERE,
    // ── FAIRNESS: nulls FIRST, not Postgres's default nulls LAST ────────────
    //
    // `ORDER BY "lastScrapedAt" ASC` in Postgres puts NULLs LAST. A creator
    // that has NEVER been scraped therefore sorted BEHIND every creator that
    // had been — including ones scraped minutes ago. Once the already-scraped
    // stray pool reached the cap, the never-scraped rows could not be reached
    // by any tick, ever: the rotation is not "slow to get to them", it is
    // structurally incapable of getting to them.
    //
    // Measured against production on 2026-07-26: 180 strays, 137 with a
    // timestamp and 43 with NULL, cap 150 → the window was 137 scraped rows +
    // only 13 NULLs. After that tick all 150 carry timestamps, so the next
    // tick's window is 150 non-NULL rows and the remaining 30 never-scraped
    // creators are unreachable indefinitely. That is what the "0 videos /
    // never scraped" rows in the admin list are, and no cap increase fixes
    // it — raising the cap only moves the starvation line.
    //
    // HEAD-OF-LINE SAFETY: nulls-first is only sound because every TERMINAL
    // scrape path in lib/scrape/refresh-public-creator.ts stamps
    // `lastScrapedAt`. Line numbers below are the `lastScrapedAt:` field
    // itself, at this branch's merge base (bd218847):
    //   - success                        :396  (update call :393)
    //   - unsupported-platform skip      :214  (update call :211)
    //   - interactive budget exhaustion  :547  (update call :544)
    //   - generic terminal failure       :567  (update call :565)
    // The two deliberate NON-stamping paths are BULK budget exhaustion
    // (:516-534) — a DEFERRAL, not an attempt, so it must keep its rotation
    // priority — and the HTTP 402 Looter2PaymentRequiredError rethrow
    // (:503-510), which is a global provider-plan condition that every
    // creator hits equally and so cannot pin any single creator at the head.
    // A permanently-failing creator therefore still stamps and rotates out.
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
    take: cap,
    // `lastScrapedAt` is selected for the same-day skip below, not just the
    // ordering — see the dedup comment at the enqueue loop.
    select: { id: true, username: true, platform: true, lastScrapedAt: true },
  });

  // ── SAME-DAY DEDUP: the ROW is the record, the jobId is only the backstop ──
  //
  // Date-keyed jobId (PR-A item 7): a UTC date key instead of Date.now() so
  // BullMQ's jobId dedupe dedupes a same-day re-fired tick (e.g. a catch-up
  // run after a missed hourly tick) against an already-queued job for the
  // same creator. Never double-queuing a creator on the same UTC day is the
  // DESIRED semantics.
  //
  // ⚠️ THAT ID ALONE CANNOT CARRY IT. `scrapeQueue` sets
  // `removeOnComplete: { count: 200 }` (lib/queue.ts) — a BOUNDED retention
  // window, not a durable record. Past 200 completions in a UTC day the
  // oldest `daily-<id>-<dateKey>` keys are EVICTED, `add()` stops being a
  // no-op, and a later tick re-queues creators it already scraped today:
  // doubled metered RapidAPI spend with no signal. Harmless below ~200
  // creators/day and silently wrong above it, which is the worst shape a cost
  // guard can have. Reconciling the two numbers just moves the line.
  //
  // So the dedup key lives where it is durable — on the ROW. Every TERMINAL
  // scrape path stamps `lastScrapedAt` (the enumeration in the orderBy
  // comment above; the rotation's fairness ordering already depends on that
  // same invariant), so "scraped today" is a fact in Postgres that no
  // retention window can evict. The jobId stays exactly as it was: it still
  // collapses a re-fire against a job that is queued-but-not-yet-run, which
  // is the one case the row cannot answer because nothing has stamped it yet.
  //
  // The two deliberate NON-stamping paths (bulk budget deferral, the 402
  // rethrow) keep their rotation priority through this skip too — unstamped
  // reads as "not scraped today", so they stay eligible, exactly as before.
  const now = new Date();
  const dateKey = utcDateKey(now);
  let queued = 0;
  let skippedSameDay = 0;
  for (const creator of creators) {
    if (creator.lastScrapedAt && isSameUtcDay(creator.lastScrapedAt, now)) {
      skippedSameDay += 1;
      continue;
    }
    await scrapeQueue.add(
      `daily-${creator.id}`,
      { creatorId: creator.id },
      { jobId: `daily-${creator.id}-${dateKey}` },
    );
    queued += 1;
  }
  if (skippedSameDay > 0) {
    console.log(
      `[inspiration-rotation] Skipped ${skippedSameDay} creator(s) already scraped on ${dateKey}`,
    );
  }

  // Saturation signal: the cap was fully consumed this run — there MAY be
  // stray creators still waiting behind it. Fire a WARN once (per tick) so
  // an operator notices the rotation cap (SiteSettings.inspirationMaxScrapePerRun)
  // needs raising, rather than the backlog silently growing forever behind a
  // cap that can never fully drain it. A cheap count query (same where, no
  // take) gives the exact remaining-uncovered number for the alert message.
  //
  // verifier round 1, item 8 (correctness F3) — `creators.length === cap`
  // alone is NOT saturation: when the total stray pool is EXACTLY equal to
  // the cap (every stray got covered this tick, nothing left behind), the
  // old code still fired the alert with a misleading "0 stray creator(s)
  // not covered" message. The alert must reflect reality: only fire when
  // there is a real backlog (`remaining > 0`), i.e. the count query strictly
  // exceeds what this tick already queued.
  if (cap > 0 && creators.length < cap) {
    // Under the cap ⇒ every stray was covered this tick ⇒ not saturated. The
    // same paired CLOSE as the `remaining === 0` branch below; without it the
    // row survives every subsequent healthy tick because the whole saturation
    // block is skipped.
    await resolveAlert({
      source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
      code: ALERT_CODES.INSPIRATION_ROTATION_SATURATED,
    });
  }
  if (cap > 0 && creators.length === cap) {
    try {
      const totalStrays = await prisma.publicCreator.count({
        where: STRAY_ROTATION_WHERE,
      });
      const remaining = Math.max(0, totalStrays - creators.length);
      if (remaining > 0) {
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
          code: ALERT_CODES.INSPIRATION_ROTATION_SATURATED,
          message:
            `Inspiration rotation saturated: cap=${cap} reached this tick, ` +
            `${remaining} stray creator(s) not covered. The rotation is FAIR ` +
            `(never-scraped creators sort first, then oldest-scraped), so the ` +
            `backlog drains over successive ticks — raise ` +
            `SiteSettings.inspirationMaxScrapePerRun only if you want it ` +
            `drained faster and accept the extra metered scrape calls.`,
          context: { cap, totalStrays, remaining },
        });
      } else {
        // The paired CLOSE: the count query just proved the backlog drained.
        await resolveAlert({
          source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
          code: ALERT_CODES.INSPIRATION_ROTATION_SATURATED,
        });
      }
    } catch (err) {
      // The saturation alert is observability, not correctness — never let a
      // count-query hiccup break the tick that already queued its creators.
      console.warn(
        "[inspiration-rotation] Failed to compute/record rotation-saturation alert:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // What was actually ENQUEUED, not what was selected — the caller prints this
  // as "Queued N creators" into the heartbeat, and a same-day skip is not a
  // queued creator. Saturation above deliberately still measures the
  // SELECTION (`creators.length`): the cap is consumed by the query, not by
  // how many of its rows turned out to still need work.
  return queued;
}

/**
 * LIVENESS stamp for the umbrella `refresh-orchestrator` heartbeat.
 *
 * Written by the rotation lane on EVERY tick — including ticks that decide to
 * skip — because that lane is enqueue-only and always completes in seconds.
 * That is the whole point: before the split this heartbeat was written once
 * per UTC day at the end of a 49-minute body, so it was "20 hours stale" for
 * 23 hours out of every 24 and a dead cron was indistinguishable from a
 * healthy one.
 *
 * It is NOT a scheduling input any more. Each lane gates on its OWN heartbeat
 * (`inspiration-scraper` / `auto-refresh-views`), so nothing breaks if this
 * write fails — hence the swallowed error.
 */
async function stampOrchestratorAlive(
  status: "ok" | "error",
  message: string,
  durationMs: number,
): Promise<void> {
  try {
    await writeHeartbeat({
      service: "refresh-orchestrator",
      status,
      lastRunAt: new Date().toISOString(),
      lastDurationMs: durationMs,
      message,
    });
  } catch (err) {
    console.warn(
      "[refresh-orchestrator] Liveness heartbeat write failed:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * LANE 1 — the stray inspiration rotation. Enqueue-only, seconds, its own
 * Redis lock and its own `inspiration-scraper` heartbeat + day gate.
 *
 * Nothing about the heavy view sync can reach this function: not its runtime,
 * not its lock, not its exceptions, not its heartbeat.
 */
export async function runInspirationRotationTick(): Promise<void> {
  const { ran } = await withCronLock(
    INSPIRATION_ROTATION_LOCK_NAME,
    INSPIRATION_ROTATION_LOCK_TTL_MS,
    async () => {
      const start = Date.now();
      let umbrellaStatus: "ok" | "error" = "ok";
      let umbrellaMessage = "rotation: no decision reached";

      try {
        const settings = await getSiteSettings({
          retries: SITE_SETTINGS_JOB_RETRIES,
          retryDelayMs: SITE_SETTINGS_JOB_RETRY_DELAY_MS,
        });
        const now = new Date();

        // The rotation's day gate reads the ROTATION's OWN heartbeat. Reading
        // the shared `refresh-orchestrator` one is what let a view-sync
        // failure stamp "already ran today" on this lane's behalf.
        let ownHb: ServiceHeartbeat | null = null;
        try {
          ownHb = await readHeartbeat("inspiration-scraper");
        } catch (e) {
          console.warn(
            "[inspiration-rotation] Could not read own heartbeat — assuming not run today:",
            e,
          );
        }
        const ownLastRunAt = ownHb ? new Date(ownHb.lastRunAt) : null;

        const decision = shouldRunAutoRefresh({
          enabled: settings.inspirationAutoRefresh,
          targetHour: getEffectiveInspirationRefreshHour(settings),
          now,
          lastRunAt: ownLastRunAt,
        });

        // FIX 4 — same-day ERROR-RETRY catch-up (lib/inspiration-error-retry.ts).
        // Additive to `decision`, never a replacement: it only engages once the
        // day gate above says "already ran today" AND this lane's own last
        // same-day attempt errored with retry budget left.
        let errorRetry: ReturnType<typeof decideInspirationErrorRetry> | null =
          null;
        if (
          !decision.run &&
          decision.reason === "already-ran-today" &&
          settings.inspirationAutoRefresh
        ) {
          const hbStatus = ownHb?.status;
          errorRetry = decideInspirationErrorRetry({
            now,
            lastRunAt: ownLastRunAt,
            lastStatus:
              hbStatus === "ok" || hbStatus === "error" || hbStatus === "running"
                ? hbStatus
                : null,
            errorRetryCount: ownHb?.errorRetryCount ?? 0,
          });
        }

        const run = decision.run || (errorRetry?.run ?? false);
        if (!run) {
          umbrellaMessage = `rotation skipped (${errorRetry ? errorRetry.reason : decision.reason})`;
          return;
        }

        if (decision.run && decision.reason === "catchup") {
          console.log(
            "[inspiration-rotation] Catch-up — today's scheduled tick was missed; running now.",
          );
        }
        if (errorRetry?.run) {
          console.log(
            `[inspiration-rotation] Error-retry attempt ` +
              `${errorRetry.attempt}/${INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS} — ` +
              `a same-day run errored earlier; retrying now.`,
          );
        }

        // Prior SAME-DAY failure count. A heartbeat from an earlier UTC day
        // must not carry its counter forward, or the first failure of a new
        // day would be reported as attempt 4 and instantly "exhausted".
        const priorErrorRetryCount =
          ownLastRunAt && isSameUtcDay(ownLastRunAt, now)
            ? (ownHb?.errorRetryCount ?? 0)
            : 0;

        console.log(
          "[inspiration-rotation] Queuing daily public creator inspiration refresh...",
        );
        try {
          const queued = await runInspirationRefreshJob(settings);
          umbrellaMessage = `rotation: queued ${queued} creators`;
          console.log(
            `[inspiration-rotation] Queued ${queued} creators for scraping`,
          );
          await writeHeartbeat({
            service: "inspiration-scraper",
            status: "ok",
            lastRunAt: new Date().toISOString(),
            lastDurationMs: Date.now() - start,
            message: `Queued ${queued} creators for scraping`,
            errorRetryCount: 0,
          });
        } catch (err) {
          const nextRetryCount = priorErrorRetryCount + 1;
          const detail = err instanceof Error ? err.message : "Unknown error";
          umbrellaStatus = "error";
          umbrellaMessage = `rotation: FAILED (${detail})`;
          console.error(
            `[inspiration-rotation] Rotation failed (same-day attempt ${nextRetryCount}):`,
            detail,
          );
          await writeHeartbeat({
            service: "inspiration-scraper",
            status: "error",
            lastRunAt: new Date().toISOString(),
            lastDurationMs: Date.now() - start,
            message: detail,
            errorRetryCount: nextRetryCount,
          });
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
            code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
            message: `Inspiration-refresh job failed (same-day attempt ${nextRetryCount}): ${detail}`,
            error: err,
            context: { attempt: nextRetryCount },
          });
          // "with an alert on repeated failure" — fires exactly once, the
          // tick that crosses the cap, so ops sees a single actionable
          // "giving up for today" signal instead of one alert per attempt.
          if (nextRetryCount >= INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS) {
            await recordAlert({
              severity: "WARN",
              source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
              code: ALERT_CODES.INSPIRATION_REFRESH_RETRY_EXHAUSTED,
              message:
                `Inspiration-refresh failed ${nextRetryCount} times today ` +
                `(cap ${INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS}) — giving up the ` +
                `same-day catch-up; it retries at tomorrow's scheduled run.`,
              context: { attempts: nextRetryCount, lastError: detail },
            });
          }
        }
      } catch (err) {
        // Reaching here means the decision itself failed (settings read, etc.)
        // — the rotation body has its own catch above.
        const detail = err instanceof Error ? err.message : "Unknown error";
        umbrellaStatus = "error";
        umbrellaMessage = `rotation: tick error (${detail})`;
        console.error("[inspiration-rotation] Tick error:", err);
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message: detail,
          error: err,
        }).catch(() => {});
      } finally {
        await stampOrchestratorAlive(
          umbrellaStatus,
          umbrellaMessage,
          Date.now() - start,
        );
      }
    },
  );

  if (!ran) {
    console.log(
      `[cron-lock] "${INSPIRATION_ROTATION_LOCK_NAME}" held by another replica — skipping`,
    );
  }
}

/**
 * LANE 2 — the all-user view sync. Heavy, deadline-bounded, its own Redis
 * lock and its own `auto-refresh-views` heartbeat + day gate.
 *
 * A truncated run still marks the day done: re-running the heavy, metered,
 * rate-limited sync later the same day is exactly what
 * lib/auto-refresh-schedule.ts's "no same-day retry storm" rule forbids. What
 * makes truncation safe instead is `rotateForDay` — tomorrow's run starts one
 * position further along, so the users the deadline cut off are the FIRST ones
 * served next time rather than being permanently at the back. Truncation
 * therefore reports `ok` while that rotation still meets
 * AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS, and only escalates to `error` when it
 * cannot — see the heartbeat write below.
 */
export async function runAutoRefreshViewsTick(options?: {
  /** Override the wall-clock budget (tests). */
  deadlineMs?: number;
  /** Override the pacing sleep (tests). */
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  const { ran } = await withCronLock(
    AUTO_REFRESH_VIEWS_LOCK_NAME,
    AUTO_REFRESH_VIEWS_LOCK_TTL_MS,
    async () => {
      // Same-process re-entry guard. It sits INSIDE the lock callback because
      // cron-registry requires withCronLock to be this tick's first statement.
      if (autoRefreshViewsInFlight) {
        console.log("[auto-refresh-views] Already running in this process — skipping.");
        return;
      }
      autoRefreshViewsInFlight = true;
      try {
      const start = Date.now();
      let result: AutoRefreshJobResult | null = null;
      let settingsLoaded = false;

      try {
        const settings = await getSiteSettings({
          retries: SITE_SETTINGS_JOB_RETRIES,
          retryDelayMs: SITE_SETTINGS_JOB_RETRY_DELAY_MS,
        });
        settingsLoaded = true;
        const now = new Date();

        let ownHb: ServiceHeartbeat | null = null;
        try {
          ownHb = await readHeartbeat("auto-refresh-views");
        } catch (e) {
          console.warn(
            "[auto-refresh-views] Could not read own heartbeat — assuming not run today:",
            e,
          );
        }

        const decision = shouldRunAutoRefresh({
          enabled: settings.autoRefreshEnabled,
          targetHour: getEffectiveAutoRefreshHour(settings),
          now,
          lastRunAt: ownHb ? new Date(ownHb.lastRunAt) : null,
        });

        // A settings-load failure never started the heavy sync, so a later
        // hourly tick may retry it. Mid-sync errors still count as the day
        // done (provider rate-limit rule in shouldRunAutoRefresh).
        if (
          !decision.run &&
          decision.reason === "already-ran-today" &&
          ownHb?.status === "error" &&
          isAutoRefreshSettingsLoadFailure(ownHb.message)
        ) {
          console.log(
            "[auto-refresh-views] Retrying — last run failed before settings loaded.",
          );
        } else if (!decision.run) {
          return;
        }

        if (decision.reason === "catchup") {
          console.log(
            "[auto-refresh-views] Catch-up — today's scheduled tick was missed; running now.",
          );
        }
        console.log(
          "[auto-refresh-views] Starting daily view refresh for all users...",
        );

        result = await runAutoRefreshViewsJob(settings, {
          startedAt: start,
          deadlineMs: options?.deadlineMs,
          now,
          sleep: options?.sleep,
        });

        // No heartbeat: writing lastRunAt would mark the day done and block
        // the catch-up that resumes the remaining users.
        if (result.stoppedForShutdown) return;

        const base = `${result.totalUsers} users, ${result.totalSynced} posts synced, ${result.totalErrors} errors` +
          (result.usersAlreadyDone > 0 ? `; ${result.usersAlreadyDone} users already done today` : "");
        // Completion proves the pass finished, not that every account synced.
        // Keep the daily completion timestamp even for partial failures.
        const syncFailed = result.totalErrors > 0;
        const budgetMin = Math.round(result.deadlineMs / 60000);
        const eligible = result.totalUsers + result.usersRemaining;
        const coverageDays = worstCaseCoverageDays(result.totalUsers, eligible);
        // A truncated pass is only a FAILURE when day-rotation can no longer
        // bring the least-served user round inside the coverage guarantee.
        // Reporting every truncation as `error` (the first cut of this PR) is
        // what turned a benign slightly-over-budget run into a permanently-red
        // admin tile — a bounded pass that defers a handful of users to
        // tomorrow is the mechanism working, not the mechanism failing.
        const coverageDegraded =
          result.truncated && coverageDays > AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS;
        await writeHeartbeat({
          service: "auto-refresh-views",
          status: syncFailed || coverageDegraded ? "error" : "ok",
          lastRunAt: new Date().toISOString(),
          lastDurationMs: Date.now() - start,
          message: !result.truncated
            ? `${syncFailed ? "Completed with errors: " : ""}${base}`
            : coverageDegraded
              ? `TRUNCATED at ${budgetMin}m budget — ${base}; ` +
                `${result.usersRemaining} of ${eligible} user(s) not refreshed, and the ` +
                `day-rotation needs up to ${coverageDays} day(s) to come back round — ` +
                `past the ${AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS}-day coverage guarantee. ` +
                `The fleet has outgrown a single-tick sync.`
              : `BOUNDED at ${budgetMin}m budget — ${base}; ` +
                `${result.usersRemaining} of ${eligible} user(s) deferred to tomorrow's ` +
                `day-rotated pass (worst case ${coverageDays} day(s) between refreshes, ` +
                `guarantee ${AUTO_REFRESH_VIEWS_MAX_COVERAGE_DAYS})`,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : "Unknown error";
        console.error("[auto-refresh-views] Tick error:", err);
        await writeHeartbeat({
          service: "auto-refresh-views",
          status: "error",
          lastRunAt: new Date().toISOString(),
          lastDurationMs: Date.now() - start,
          message: result
            ? `failed after ${result.totalUsers} users, ${result.totalSynced} synced: ${detail}`
            : settingsLoaded
              ? detail
              : `settings-load-failed: ${detail}`,
        });
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message: `Auto view-refresh tick failed: ${detail}`,
          error: err,
        });
      }
      } finally {
        autoRefreshViewsInFlight = false;
      }
    },
    // Per-user idempotent and resumable (daily progress set), so a deploy
    // may free it at SIGTERM. No other lock opts in.
    { releaseOnShutdown: true },
  );

  if (!ran) {
    console.log(
      `[cron-lock] "${AUTO_REFRESH_VIEWS_LOCK_NAME}" held by another replica — skipping`,
    );
  }
}

/**
 * Composed entry point — fires BOTH lanes CONCURRENTLY and error-isolated.
 *
 * worker/index.ts registers the two lanes on separate crons (that is the
 * production wiring); this composer exists for manual/admin "run everything
 * now" invocation and for the tests that exercise both lanes together.
 *
 * `Promise.allSettled`, not `await` in sequence: sequencing is precisely the
 * defect this module was split to remove. Neither rejection can surface here
 * either — both lanes already contain their own error handling, and a
 * fire-and-forget cron caller must never see an unhandled rejection.
 */
export async function runRefreshOrchestratorTick(): Promise<void> {
  await Promise.allSettled([
    runInspirationRotationTick(),
    runAutoRefreshViewsTick(),
  ]);
}
