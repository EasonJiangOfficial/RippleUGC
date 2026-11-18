/**
 * Trend-ingest worker — Inspiration Creators v2, layer 1.
 *
 * Processes "trend-ingest" jobs. A repeatable scheduler job (`fanout: true`)
 * fans out one per-niche job for every Niche; each per-niche job runs
 * `ingestNiche` to discover videos and upsert TrendVideo + TrendVideoMetric
 * rows.
 *
 * POPULAR CREATORS ONLY (owner ruling, 2026-07-26): `ingestNiche`'s default
 * source is now popular creators' OWN videos, read from PublicCreatorVideo at
 * zero provider cost, and every write passes a live popularity gate. The
 * metered hashtag/keyword lane is off unless `TREND_INGEST_HASHTAG_DISCOVERY=
 * true` — it has never once ingested a popular creator's video. See
 * lib/inspiration/ingest.ts's module doc for the measurement behind both.
 *
 * The hashtag lane is TikTok-ONLY since #984 removed Instagram hashtag
 * discovery along with the IPRoyal proxy it depended on — see
 * lib/scrape/hashtag-discovery.ts's bottom-of-file note for the 2026-07-26
 * live-probe evidence that the IG surface this repo already pays for
 * (instagram-looter2 `/tag-feeds`) carries no video posts at all and so
 * cannot restore that leg.
 *
 * Runs on the Railway worker (registered via a side-effect import from
 * worker/index.ts) so scraping happens off Vercel IPs.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { trendIngestQueue, type TrendIngestJobData } from "@/lib/queue";
import { ingestNiche } from "@/lib/inspiration/ingest";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { withCronLock } from "@/lib/cron-lock";
import { keepRegistered } from "./repeatable-registration";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import {
  ALERT_SOURCES,
  ALERT_CODES,
  type AlertCode,
  type AlertSeverity,
} from "@/lib/alerts/registry";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { mentionsHttpCode } from "@/lib/scrape/scrape-alert-severity";


/** How often the repeatable fan-out job ticks (default hourly). */
const INGEST_INTERVAL_MS =
  Number(process.env.TREND_INGEST_INTERVAL_MS) || 60 * 60 * 1000;

/**
 * How stale the ingested corpus may get before the fan-out tick files a
 * TREND_INGEST_STALLED alert.
 *
 * The threshold used to be justified by "a healthy run appends one sample per
 * discovered video, every tick" — that is NO LONGER the model. Since the
 * popular-creators-only change a sample is appended only when a video's counts
 * actually MOVED (see lib/inspiration/ingest.ts's `upsertTrendVideo`), so the
 * signal is now "the corpus's numbers changed", not "the cron ran". 48h still
 * holds with margin: the source counts are re-measured by
 * worker/popular-creator-metric-refresh.ts, whose tier 1 (posted < 7 days —
 * exactly what the popular-creator lane promotes first, `postedAt desc`)
 * refreshes DAILY across hundreds of videos, so across all niches at least one
 * count moves every day. Escalates to ERROR after a full week. Both
 * overridable so ops can retune without a redeploy.
 */
const STALL_WARN_HOURS =
  Number(process.env.TREND_INGEST_STALL_WARN_HOURS) || 48;
const STALL_ERROR_HOURS =
  Number(process.env.TREND_INGEST_STALL_ERROR_HOURS) || 24 * 7;

/**
 * The platforms the trend corpus is supposed to be fed from.
 *
 * Used ONLY by the per-platform arm of the watchdog below. Listing a platform
 * here does not wire any discovery for it — it decides which platforms are
 * WATCHED, and the watch itself is conditional on the platform having produced
 * samples before (see checkPlatformFreshness), so naming one that has never
 * ingested costs nothing and alerts nobody.
 */
const INGEST_PLATFORMS = ["TIKTOK", "INSTAGRAM"] as const;

/**
 * The newest `TrendVideoMetric.capturedAt`: corpus-wide, or for one platform.
 *
 * Read as "the first row by capturedAt DESC", through `@@index([capturedAt])`.
 * `aggregate({ _max })` cannot use that index: Prisma wraps an aggregate in a
 * subquery, so Postgres read every row (47,694 rows, 478 ms cold, three times
 * an hour; docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md, finding S4).
 *
 * For one platform the index read looks only inside the WARN window. A sample
 * in there means the platform is fresh, and that row IS its newest. No sample
 * in there means stale or never ingested, and the exact time then comes from
 * the aggregate as before: walking the index back through a long silence costs
 * more than the scan. So the returned value is the true maximum on every path.
 */
async function newestSampleAt(
  platform?: (typeof INGEST_PLATFORMS)[number],
): Promise<Date | null> {
  const newest = await prisma.trendVideoMetric.findFirst({
    where: platform
      ? {
          capturedAt: { gte: new Date(Date.now() - STALL_WARN_HOURS * 3_600_000) },
          trendVideo: { platform },
        }
      : undefined,
    orderBy: { capturedAt: "desc" },
    select: { capturedAt: true },
  });
  if (newest || !platform) return newest?.capturedAt ?? null;
  const agg = await prisma.trendVideoMetric.aggregate({
    _max: { capturedAt: true },
    where: { trendVideo: { platform } },
  });
  return agg._max.capturedAt;
}

/** Per-niche video cap — overridable via env to control API spend. */
function maxVideosPerNiche(): number {
  const v = Number(process.env.TREND_INGEST_MAX_VIDEOS_PER_NICHE);
  return Number.isFinite(v) && v > 0 ? v : undefined!;
}

/**
 * Silent-zero watchdog, run once per fan-out tick.
 *
 * Every layer beneath the fan-out is best-effort: `discoverTikTokByHashtag`
 * swallows provider errors and returns `[]`, and `ingestNiche` collects
 * per-hashtag failures into `result.errors` instead of throwing. That means
 * `withWorkerAlerts` — which only fires on a THROW — records a clean success
 * on a tick that ingested absolutely nothing. Without this probe the pipeline
 * can write zero rows for weeks while every health signal stays green.
 *
 * Freshness is measured from `max(TrendVideoMetric.capturedAt)` rather than
 * TrendVideo's own timestamps because lib/inspiration/ingest.ts is the ONLY
 * writer of that table. The admin corpus tool (POST
 * /api/admin/inspiration/seed-trend-from-creators) mints TrendVideo rows with
 * no metric sample, so a manual seed cannot make a dead cron look alive.
 *
 * As of the popular-creators-only change, ingest appends a sample only when a
 * video's engagement counts actually MOVED (see upsertTrendVideo's doc), so
 * this reads as "the corpus's numbers last changed" rather than "the cron last
 * ran". The popular-creator corpus is re-measured by
 * worker/popular-creator-metric-refresh.ts far inside the 48h WARN threshold;
 * if THAT worker dies, this alert firing is still correct — the trend corpus
 * really has gone stale — it just names trend-ingest as the messenger.
 *
 * NEVER throws and never blocks the fan-out — a watchdog that can break the
 * job it watches is worse than no watchdog.
 *
 * WHAT IT CANNOT SEE: this reads ONE number for the whole corpus, so the
 * freshest platform speaks for every platform. Since #1096 restored TikTok, an
 * Instagram leg producing zero forever is invisible here. {@link
 * checkPlatformFreshness} covers that, and is called from the fresh branch below
 * — precisely the state in which a dead platform hides.
 *
 * Exported so its decision table (no samples / recovered / WARN / ERROR) can
 * be driven directly by tests without standing up a queue.
 */
export async function checkIngestFreshness(niches: number): Promise<void> {
  try {
    const lastIngestAt = await newestSampleAt();

    // No samples have EVER been written — a fresh deployment with nothing to
    // be stale relative to. Staying silent here is deliberate: alerting on an
    // empty table would page on day one of every new environment.
    if (!lastIngestAt) return;

    const ageHours = (Date.now() - lastIngestAt.getTime()) / 3_600_000;
    if (ageHours < STALL_WARN_HOURS) {
      // Recovered (or never stalled). Close any open incident so a LATER
      // stall reopens as a fresh one instead of deduping into a stale row.
      await resolveAlert({
        source: ALERT_SOURCES.TREND_INGEST,
        code: ALERT_CODES.TREND_INGEST_STALLED,
      });
      // A FRESH corpus is exactly the state in which one dead platform is
      // invisible — see checkPlatformFreshness. Only reached here, because an
      // all-platform stall is already covered by the alert below and does not
      // need N per-platform duplicates of itself.
      await checkPlatformFreshness();
      return;
    }

    const severity = ageHours >= STALL_ERROR_HOURS ? "ERROR" : "WARN";
    await recordAlert({
      severity,
      source: ALERT_SOURCES.TREND_INGEST,
      code: ALERT_CODES.TREND_INGEST_STALLED,
      message:
        `Niche trend ingestion has written no rows for ${Math.floor(ageHours)}h ` +
        `(last sample ${lastIngestAt.toISOString()}, threshold ${STALL_WARN_HOURS}h). ` +
        `The fan-out is still ticking over ${niches} niche(s), so the failure is ` +
        `downstream in discovery — check lib/scrape/hashtag-discovery.ts's ` +
        `provider legs before assuming the worker is down.`,
      context: {
        lastIngestAt: lastIngestAt.toISOString(),
        ageHours: Math.floor(ageHours),
        thresholdHours: STALL_WARN_HOURS,
        niches,
      },
    });
  } catch (err) {
    // A broken watchdog must never take the fan-out with it.
    console.error(
      "[trend-ingest] freshness check failed:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * PER-PLATFORM silent-zero watchdog — the masking case the corpus-wide probe
 * above cannot see.
 *
 * `checkIngestFreshness` reads ONE number: the newest sample anywhere in
 * TrendVideoMetric. That made sense when discovery ran on a single platform. It
 * does not now: any one healthy platform keeps that number fresh, so a second
 * platform can return zero on every tick, forever, and the pipeline reads green.
 * Production, 2026-07-26 — TIKTOK last sample 0.7h old (restored by #1096),
 * INSTAGRAM 1,924 TrendVideo rows and not one metric sample EVER — with the
 * global watchdog reporting healthy the whole time.
 *
 * Two deliberate silences, both to keep this actionable rather than chatty:
 *
 *   1. It only runs when the corpus is FRESH overall. An everything-is-dead
 *      stall is TREND_INGEST_STALLED's job; firing one alert per platform on top
 *      of it would just be the same incident three times.
 *   2. A platform with NO samples at all is silent. That is not a regression, it
 *      is a documented absence — Instagram discovery is unwired, and the reason
 *      (every IG surface this repo pays for returns zero video posts) is written
 *      out with its probe evidence at the bottom of
 *      lib/scrape/hashtag-discovery.ts. An alert nobody can action, once an hour
 *      forever, trains people to ignore the feed. The moment IG discovery IS
 *      wired and starts writing samples, this arms itself with no code change —
 *      and if it then silently drops back to zero, THAT is the regression this
 *      exists to catch.
 *
 * Entity-scoped per platform so each one opens and closes its own incident.
 * NEVER throws — same contract as its caller.
 */
export async function checkPlatformFreshness(): Promise<void> {
  for (const platform of INGEST_PLATFORMS) {
    try {
      const lastIngestAt = await newestSampleAt(platform);
      // Never ingested — see silence (2) above.
      if (!lastIngestAt) continue;

      const ageHours = (Date.now() - lastIngestAt.getTime()) / 3_600_000;
      if (ageHours < STALL_WARN_HOURS) {
        await resolveAlert({
          source: ALERT_SOURCES.TREND_INGEST,
          code: ALERT_CODES.TREND_INGEST_PLATFORM_STALLED,
          entityType: "platform",
          entityId: platform,
        });
        continue;
      }

      await recordAlert({
        severity: ageHours >= STALL_ERROR_HOURS ? "ERROR" : "WARN",
        source: ALERT_SOURCES.TREND_INGEST,
        code: ALERT_CODES.TREND_INGEST_PLATFORM_STALLED,
        entityType: "platform",
        entityId: platform,
        message:
          `${platform} trend ingestion has written no rows for ${Math.floor(ageHours)}h ` +
          `(last sample ${lastIngestAt.toISOString()}, threshold ${STALL_WARN_HOURS}h) ` +
          `while the corpus as a whole is fresh — so the pipeline-wide watchdog is ` +
          `green and this leg is dead. Check that platform's discovery leg in ` +
          `lib/scrape/hashtag-discovery.ts.`,
        context: {
          platform,
          lastIngestAt: lastIngestAt.toISOString(),
          ageHours: Math.floor(ageHours),
          thresholdHours: STALL_WARN_HOURS,
        },
      });
    } catch (err) {
      // One platform's probe failing must not skip the others, and must never
      // reach the fan-out.
      console.error(
        `[trend-ingest] per-platform freshness check failed for ${platform}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/**
 * Classify a trend-ingest job failure for `withWorkerAlerts` — downgrades an
 * expected provider rate-limit to WARN (code SCRAPE_RATE_LIMITED); every
 * other failure falls through to `undefined` (the wrapper's ERROR default).
 *
 * Exported (rather than left inline in the Worker constructor below) so it is
 * directly unit-testable without booting BullMQ, and so its regex can be
 * reviewed for the SAME bug this codebase already fixed once elsewhere:
 * `lib/scrape/scrape-alert-severity.ts`'s module doc documents a confirmed
 * production mis-classification where a bare `/429/` substring match fired on
 * digits embedded in an unrelated number (an Instagram user id
 * `id=34296334179` contains "429" at offset 88), filing a real HTTP-402
 * billing outage as routine 429 throttling. This function's PREVIOUS body —
 * `/rate.?limit|429|too many requests/i` — carried the identical unguarded
 * bare-429 alternative, a duplicate of the exact pattern already proven
 * unsafe, just in a second file. Now delegates the numeric check to
 * `mentionsHttpCode`, the ONE hardened (digit-boundary-safe) implementation,
 * instead of maintaining a second copy here that could drift out of sync with
 * (or repeat the bug already fixed in) the scrape-creator queue's classifier.
 */
export function classifyTrendIngestError(
  err: unknown,
): { code?: AlertCode; severity?: AlertSeverity } | undefined {
  const msg = err instanceof Error ? err.message : String(err);
  if (/rate.?limit|too many requests/i.test(msg) || mentionsHttpCode(msg, 429)) {
    return { code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" };
  }
  return undefined;
}

const trendIngestWorker = new Worker<TrendIngestJobData>(
  "trend-ingest",
  withWorkerAlerts<TrendIngestJobData, unknown>(
    {
      source: ALERT_SOURCES.TREND_INGEST,
      buildContext: (job) => ({
        fanout: job.data.fanout ?? false,
        nicheId: job.data.nicheId,
      }),
      mapError: classifyTrendIngestError,
    },
    async (job: Job<TrendIngestJobData>) => {
    // ─── Fan-out tick: enqueue one job per niche ─────────────────────────
    if (job.data.fanout) {
      // Spend guardrail / kill switch: trend ingestion sweeps every niche
      // every tick (hourly). The metered part of that sweep — 1-4 tiktok-api23
      // `/api/search/video` calls per seed term, the closest thing to a
      // "scrape everything on a timer" cost driver — is now off by default
      // (TREND_INGEST_HASHTAG_DISCOVERY), leaving the default sweep a pure DB
      // read. This switch still halts the whole thing without a redeploy. Set
      // TREND_INGEST_ENABLED=false to halt it without a redeploy (mirrors the
      // other crons' kill switches); the per-call bulk budget gate in
      // lib/scrape/tiktok-api23-budget.ts is the finer-grained guard.
      if (process.env.TREND_INGEST_ENABLED === "false") {
        console.log("[trend-ingest] disabled via TREND_INGEST_ENABLED=false — skipping fan-out");
        return { fannedOut: 0, disabled: true };
      }
      const niches = await prisma.niche.findMany({ select: { id: true } });
      // Silent-zero watchdog — see checkIngestFreshness. Deliberately placed
      // AFTER the kill-switch return above: a pipeline halted on purpose is a
      // deferral, not a failure, and must not alert.
      await checkIngestFreshness(niches.length);
      for (const niche of niches) {
        await trendIngestQueue.add(
          `niche-${niche.id}`,
          { nicheId: niche.id },
          // Dedupe in-flight jobs for the same niche within a tick.
          { jobId: `trend-ingest-niche-${niche.id}-${Date.now()}` },
        );
      }
      console.log(`[trend-ingest] Fan-out queued ${niches.length} niche jobs`);
      return { fannedOut: niches.length };
    }

    // ─── Per-niche ingestion ─────────────────────────────────────────────
    const nicheId = job.data.nicheId;
    if (!nicheId) {
      console.warn("[trend-ingest] Job missing nicheId — skipping");
      return;
    }

    const result = await ingestNiche(nicheId, {
      maxVideos: maxVideosPerNiche(),
    });
    console.log(
      `[trend-ingest] Niche ${nicheId}: discovered=${result.discovered} ` +
        `created=${result.created} updated=${result.updated} ` +
        `metrics=${result.metricsAppended} ` +
        `skippedNonPopular=${result.skippedNonPopular} ` +
        `errors=${result.errors.length}`,
    );
    if (result.errors.length > 0) {
      console.warn(
        `[trend-ingest] Niche ${nicheId} errors:`,
        result.errors.slice(0, 5).join(" | "),
      );
    }
    return result;
  },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 2,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
);

attachWorkerEventAlerts(trendIngestWorker, ALERT_SOURCES.TREND_INGEST);

trendIngestWorker.on("completed", (job) => {
  console.log(`[trend-ingest] Job ${job.id} completed`);
});

trendIngestWorker.on("failed", (job, err) => {
  console.error(`[trend-ingest] Job ${job?.id} failed:`, err.message);
});

// Register the repeatable fan-out tick.
// ⛔ SINGLE-FLIGHT, AND REMOVE ONLY WHAT IS STALE.
//
// This was remove-ALL-then-add, unlocked, at module load. Two replicas booting
// 200 ms apart both ran it; if the second died between the remove and the add
// (a rolling deploy, an OOM, a SIGKILL) the queue was left with ZERO
// repeatables, enrichment silently stopped until the next boot, and NOTHING
// alerted — the heartbeats for these lanes are written by the enrich crons
// themselves, so the gap erases its own signal.
//
// The rule worker/index.ts's `drive-watch-register` already states and follows:
// registration is single-flight across replicas (a cron lock), it removes only
// repeatables of THIS job name whose interval no longer matches, and it does
// not re-add when a correct one already exists — so a healthy schedule is never
// flapped and a lock we lose costs nothing.
// ⛳ EXPORTED, NOT `void`ed (2026-09-06) — and the reason is a flaky push gate,
// not style. This promise settles AFTER a test that imports this module has
// finished, and its console.log then fires into a closing worker:
//
//   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
//   "onUserConsoleLog" was pending
//
// — the "#745 class" CLAUDE.md describes: ZERO failed tests and exit 1. The
// post-merge canary classifies that as `teardown` and does not page, but
// `~/.claude/bin/test-gate` decides on the child's real exit code (by design,
// and correctly — its whole premise is that proof cannot come from parsed
// text), so a push gets REFUSED for a run in which nothing failed. Measured:
// `Tests 42848 passed | 0 failed` -> `test-gate: RED (exit 1)`.
//
// Exporting the handle changes NOTHING about production: the registration
// still starts at module load, on the same tick, with the same lock and the
// same catch. It only gives a test something to await, which is the difference
// between a log landing before teardown and during it.
//
// ⛳ THE STANDING GAP IS CLOSED (2026-09-06, QA A8): `keepRegistered` re-runs
// this registration every 15 minutes for the life of the process. It used to
// run ONCE at module load with nothing to retry it, and `withCronLock` fails
// CLOSED on a Redis error (lib/cron-lock.ts:329-339 warns and returns
// `{ ran: false }` WITHOUT throwing, so the old `.catch` never fired either) —
// so a Redis blip during boot left this queue with zero repeatables until the
// next deploy, silently. The body below is single-flight, remove-only-stale
// and a no-op when a correct repeatable exists, so re-running it is free.
// Four sibling modules take the same helper.
export const trendIngestRepeatableRegistration = keepRegistered("trend-ingest", () => withCronLock(
  "trend-ingest-repeatable-register",
  5 * 60 * 1000,
  async () => {
    const repeatables = await trendIngestQueue.getRepeatableJobs();
    const mine = repeatables.filter((r) => r.name === "fanout");
    for (const r of mine) {
      if (Number(r.every) !== INGEST_INTERVAL_MS) {
        await trendIngestQueue.removeRepeatableByKey(r.key);
      }
    }
    if (mine.some((r) => Number(r.every) === INGEST_INTERVAL_MS)) {
      console.log(
        "[trend-ingest] Repeatable fan-out already registered — leaving in place",
      );
      return;
    }
    await trendIngestQueue.add(
      "fanout",
      { fanout: true },
      { repeat: { every: INGEST_INTERVAL_MS }, jobId: "trend-ingest-fanout" },
    );
    console.log(
      `[trend-ingest] Repeatable fan-out registered (every ${Math.round(
        INGEST_INTERVAL_MS / 60_000,
      )} min)`,
    );
  },
));

console.log("[trend-ingest] Ready — listening for trend-ingest jobs");

export { trendIngestWorker };
