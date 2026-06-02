/**
 * Trend-ingest worker — Inspiration Creators v2, layer 1.
 *
 * Processes "trend-ingest" jobs. A repeatable scheduler job (`fanout: true`)
 * fans out one per-niche job for every Niche; each per-niche job runs
 * `ingestNiche` to scrape trending TikTok + Instagram videos and upsert
 * TrendVideo + TrendVideoMetric rows.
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


/** How often the repeatable fan-out job ticks (default hourly). */
const INGEST_INTERVAL_MS =
  Number(process.env.TREND_INGEST_INTERVAL_MS) || 60 * 60 * 1000;

/** Per-niche video cap — overridable via env to control API spend. */
function maxVideosPerNiche(): number {
  const v = Number(process.env.TREND_INGEST_MAX_VIDEOS_PER_NICHE);
  return Number.isFinite(v) && v > 0 ? v : undefined!;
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
      // Spend guardrail / kill switch: hashtag trend ingestion sweeps every
      // niche every tick (hourly) and falls back to RapidAPI when yt-dlp
      // returns nothing — the closest thing to a "scrape everything on a
      // timer" cost driver. Set TREND_INGEST_ENABLED=false to halt it without
      // a redeploy (mirrors the other crons' kill switches).
      if (process.env.TREND_INGEST_ENABLED === "false") {
        console.log("[trend-ingest] disabled via TREND_INGEST_ENABLED=false — skipping fan-out");
        return { fannedOut: 0, disabled: true };
      }
      const niches = await prisma.niche.findMany({ select: { id: true } });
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
        `metrics=${result.metricsAppended} errors=${result.errors.length}`,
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
