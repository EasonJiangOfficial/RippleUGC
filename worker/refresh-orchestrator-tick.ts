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
 * AUTO_REFRESH_VIEWS_DEADLINE_MS) so it can never again occupy most of an
 * hour under a lock, and its user order is DAY-ROTATED so a truncated run
 * does not starve the same tail users every day.
 */
import type { Prisma, SiteSettings } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import { generateHashes } from "@/lib/matching/hash";
import { matchByCaption } from "@/lib/matching/caption-match";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { withCronLock } from "@/lib/cron-lock";
import { getSiteSettings } from "@/lib/site-settings";
import { shouldRunAutoRefresh } from "@/lib/auto-refresh-schedule";
import {
  getEffectiveAutoRefreshHour,
  getEffectiveInspirationRefreshHour,
} from "@/lib/refresh-orchestrator-hour";
import {
  readHeartbeat,
  writeHeartbeat,
  type ServiceHeartbeat,
} from "@/lib/worker-heartbeat";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { POPULAR_OR_LINKED_SELECTION_WHERE } from "@/lib/popular-creator-sync";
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
 * HARD wall-clock cap on the all-user view-sync loop. Checked at the top of
 * every user iteration; when it has passed, the loop stops and reports the
 * remainder instead of running on.
 *
 * 50 minutes keeps a full cycle inside the hourly cron cadence with margin.
 * The deadline bounds the LOOP, not an individual `syncPostsForAccount` call
 * — that call has no timeout of its own — so the true worst case is
 * `deadline + one user's sync`. That overrun is what the lock TTL's slack
 * below exists to cover.
 */
export const AUTO_REFRESH_VIEWS_DEADLINE_MS = 50 * 60 * 1000;

/**
 * Lock TTL for the view-sync lane, deliberately GREATER than the worst-case
 * runtime of the section it guards (deadline 50 min + 15 min of slack for the
 * in-flight user the deadline cannot interrupt).
 *
 * Both directions are real failure modes and this is the trade-off:
 *   - TTL shorter than the critical section → the lock expires mid-run and a
 *     second replica enters, double-spending metered provider calls.
 *   - TTL much longer than the tick cadence → a replica that dies mid-run
 *     blocks re-entry for the remainder of the TTL.
 * Neither can deadlock forever: `withCronLock` always sets a finite `PX` TTL,
 * so a lock held by a dead process is always reclaimable. A LIVE holder keeps
 * the lock via cron-lock's token-checked renewal heartbeat (every TTL/3), so
 * this TTL's practical job is bounding how long a DEAD holder blocks the lane.
 */
export const AUTO_REFRESH_VIEWS_LOCK_TTL_MS = 65 * 60 * 1000;

export interface AutoRefreshJobResult {
  totalUsers: number;
  totalSynced: number;
  totalErrors: number;
  /** True when the deadline stopped the loop before every user was processed. */
  truncated: boolean;
  /** Users the deadline left unprocessed this run (0 when not truncated). */
  usersRemaining: number;
}

export interface AutoRefreshRunOptions {
  /** `Date.now()`-comparable epoch ms after which no NEW user is started. */
  deadlineAt: number;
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

async function runAutoRefreshViewsJob(
  settings: SiteSettings,
  options: AutoRefreshRunOptions,
): Promise<AutoRefreshJobResult> {
  const { deadlineAt, now, sleep = realSleep } = options;
  let totalUsers = 0;
  let totalSynced = 0;
  let totalErrors = 0;

  const users = await prisma.user.findMany({
    where: {
      campaigns: {
        some: {
          connectedAccounts: {
            some: {
              disconnectedAt: null,
              OR: [
                { tokenExpiresAt: { gt: new Date() } },
                { tokenExpiresAt: null },
              ],
            },
          },
        },
      },
    },
    // STABLE base order — `rotateForDay` below is only meaningful if the
    // underlying sequence is the same from day to day. An unordered findMany
    // makes the rotation a no-op dressed up as fairness.
    orderBy: { id: "asc" },
    include: {
      campaigns: {
        include: {
          connectedAccounts: {
            where: {
              disconnectedAt: null,
              OR: [
                { tokenExpiresAt: { gt: new Date() } },
                { tokenExpiresAt: null },
              ],
            },
          },
        },
      },
    },
  });

  const ordered = rotateForDay(users, now);

  for (let i = 0; i < ordered.length; i++) {
    // DEADLINE — checked before STARTING a user, never mid-user: a half-synced
    // user would leave its hash/caption/link matching steps unrun. Bounding at
    // user granularity means the overrun is at most one user's sync, which is
    // exactly the slack AUTO_REFRESH_VIEWS_LOCK_TTL_MS budgets for.
    if (Date.now() >= deadlineAt) {
      const usersRemaining = ordered.length - i;
      console.warn(
        `[auto-refresh-views] Deadline reached after ${totalUsers} user(s) — ` +
          `${usersRemaining} user(s) NOT refreshed this run. Tomorrow's run ` +
          `starts one position further along (day-rotated order), so the tail ` +
          `is served rather than starved; if this keeps happening the fleet has ` +
          `outgrown a single-tick sync.`,
      );
      return {
        totalUsers,
        totalSynced,
        totalErrors,
        truncated: true,
        usersRemaining,
      };
    }

    const user = ordered[i];
    totalUsers++;
    const syncedAccountIds = new Set<string>();

    for (const campaign of user.campaigns) {
      for (const account of campaign.connectedAccounts) {
        if (syncedAccountIds.has(account.id)) continue;
        syncedAccountIds.add(account.id);

        const label = `${account.platform} @${account.username}`;
        try {
          const result = await syncPostsForAccount(account, {
            viewFreezeDays: settings.viewFreezeDays,
          });
          totalSynced += result.synced;
          if (result.errors > 0) totalErrors += result.errors;
          await sleep(2000);
        } catch (err) {
          totalErrors++;
          console.error(`[auto-refresh-views] Error syncing ${label}:`, err);
        }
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

    await sleep(3000);
  }

  return {
    totalUsers,
    totalSynced,
    totalErrors,
    truncated: false,
    usersRemaining: 0,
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
 * FACEBOOK is also excluded here (in addition to YOUTUBE) — neither
 * platform has a working per-account scraper (see the unsupported-platform
 * branch in lib/scrape/refresh-public-creator.ts), so selecting them just
 * burns rotation slots on creators that always no-op. Item 2 of this PR
 * additionally stamps lastScrapedAt on that no-op path so any FACEBOOK rows
 * that slip through some other selection path still rotate out instead of
 * sorting oldest-first forever.
 */
export const STRAY_ROTATION_WHERE: Prisma.PublicCreatorWhereInput = {
  platform: { notIn: ["YOUTUBE", "FACEBOOK"] },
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
    // `lastScrapedAt` — success (:395), the unsupported-platform skip (:213),
    // interactive budget exhaustion (:522) and generic terminal failure
    // (:542). The one deliberate non-stamping path is BULK budget exhaustion
    // (:490-508), which is a DEFERRAL, not an attempt, and must keep its
    // priority. A permanently-failing creator therefore still stamps and
    // rotates out; it cannot pin the head of the queue.
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
    take: cap,
    select: { id: true, username: true, platform: true },
  });

  // Date-keyed jobId (PR-A item 7): a UTC date key instead of Date.now() so
  // BullMQ's jobId dedupe actually dedupes a same-day re-fired tick (e.g. a
  // catch-up run after a missed hourly tick) against an already-queued job
  // for the same creator. If the queue's removeOnComplete setting keeps
  // completed jobs around for the day, a same-day re-fire becomes a no-op —
  // that is the DESIRED semantics here (never double-queue the same creator
  // on the same UTC day), not a bug.
  const dateKey = utcDateKey(new Date());
  for (const creator of creators) {
    await scrapeQueue.add(
      `daily-${creator.id}`,
      { creatorId: creator.id },
      { jobId: `daily-${creator.id}-${dateKey}` },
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

  return creators.length;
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
        const settings = await getSiteSettings();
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
 * served next time rather than being permanently at the back.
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
      const start = Date.now();
      let result: AutoRefreshJobResult | null = null;

      try {
        const settings = await getSiteSettings();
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

        if (!decision.run) return;

        if (decision.reason === "catchup") {
          console.log(
            "[auto-refresh-views] Catch-up — today's scheduled tick was missed; running now.",
          );
        }
        console.log(
          "[auto-refresh-views] Starting daily view refresh for all users...",
        );

        const deadlineMs = options?.deadlineMs ?? AUTO_REFRESH_VIEWS_DEADLINE_MS;
        result = await runAutoRefreshViewsJob(settings, {
          deadlineAt: start + deadlineMs,
          now,
          sleep: options?.sleep,
        });

        const base = `${result.totalUsers} users, ${result.totalSynced} posts synced, ${result.totalErrors} errors`;
        const syncFailed = result.totalSynced === 0 && result.totalErrors > 0;
        await writeHeartbeat({
          service: "auto-refresh-views",
          // A truncated run is reported as `error` on purpose: the day's sync
          // did NOT cover everyone, and that must be visible in the admin
          // panel rather than reading as a clean "ok".
          status: syncFailed || result.truncated ? "error" : "ok",
          lastRunAt: new Date().toISOString(),
          lastDurationMs: Date.now() - start,
          message: result.truncated
            ? `TRUNCATED at ${Math.round(deadlineMs / 60000)}m deadline — ${base}; ${result.usersRemaining} user(s) not refreshed`
            : base,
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
            : detail,
        });
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message: `Auto view-refresh tick failed: ${detail}`,
          error: err,
        });
      }
    },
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
