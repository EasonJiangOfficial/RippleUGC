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
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";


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
 * Exported so its decision table (no samples / recovered / WARN / ERROR) can
 * be driven directly by tests without standing up a queue.
 */
export async function checkIngestFreshness(niches: number): Promise<void> {
  try {
    const agg = await prisma.trendVideoMetric.aggregate({
      _max: { capturedAt: true },
    });
    const lastIngestAt = agg._max.capturedAt;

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

const trendIngestWorker = new Worker<TrendIngestJobData>(
  "trend-ingest",
  withWorkerAlerts<TrendIngestJobData, unknown>(
    {
      source: ALERT_SOURCES.TREND_INGEST,
      buildContext: (job) => ({
        fanout: job.data.fanout ?? false,
        nicheId: job.data.nicheId,
      }),
      mapError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/rate.?limit|429|too many requests/i.test(msg)) {
          return { code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" };
        }
        return;
      },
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

// Register the repeatable fan-out tick — clear any stale schedulers first.
(async () => {
  try {
    const repeatables = await trendIngestQueue.getRepeatableJobs();
    for (const r of repeatables) {
      await trendIngestQueue.removeRepeatableByKey(r.key);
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
  } catch (err) {
    console.error("[trend-ingest] Failed to register repeatable job:", err);
  }
})();

console.log("[trend-ingest] Ready — listening for trend-ingest jobs");

export { trendIngestWorker };
