/**
 * Media-URL backfill worker — post-mortem #2.
 *
 * Wraps `runBackfill` from lib/inspiration/backfill-mediaurls.ts as a BullMQ
 * processor so the admin "Backfill missing mediaUrls" button can fire-and-
 * forget instead of holding a 90+ second HTTP request open. The worker is
 * not repeatable — only the admin route enqueues jobs.
 *
 * Cost guard
 * ──────────
 * Each row triggers (at most) one creator-feed scrape, with a 2-second pace
 * between rows and a hard `limit` per job (default 50). A 50-row batch
 * therefore takes ~100 s in the worst case where every row belongs to a
 * different creator. That's well under the 30-min BullMQ stall window and
 * stays under any platform's per-minute rate limit.
 *
 * Registered via side-effect import from worker/index.ts so Railway picks it
 * up alongside the publish + enrich workers.
 */
import { Worker, Job } from "bullmq";
import {
  mediaUrlBackfillQueue,
  type MediaUrlBackfillJobData,
} from "@/lib/queue";
import { runBackfill } from "@/lib/inspiration/backfill-mediaurls";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const mediaUrlBackfillWorker = new Worker<MediaUrlBackfillJobData>(
  "media-url-backfill",
  withWorkerAlerts<MediaUrlBackfillJobData, unknown>(
    {
      source: ALERT_SOURCES.MEDIA_URL_BACKFILL,
      code: ALERT_CODES.SCRAPE_FAILED,
      buildContext: (job) => ({
        limit: job.data.limit,
        platform: job.data.platform,
        table: job.data.table,
        dryRun: job.data.dryRun,
      }),
    },
    async (job: Job<MediaUrlBackfillJobData>) => {
      console.log(
        `[media-url-backfill] starting job=${job.id} limit=${
          job.data.limit ?? "default"
        } platform=${job.data.platform ?? "all"} table=${
          job.data.table ?? "PublicCreatorVideo"
        } dryRun=${job.data.dryRun ?? false}`,
      );

      const summary = await runBackfill({
        limit: job.data.limit,
        dryRun: job.data.dryRun,
        platform: job.data.platform,
        table: job.data.table,
        // Logger seam: route through console so we get the same structured
        // JSON lines the CLI emits.
        logger: {
          log: (msg) => console.log(msg),
          warn: (msg) => console.warn(msg),
        },
      });

      console.log(
        `[media-url-backfill] job=${job.id} done — ${JSON.stringify(summary)}`,
      );
      return summary;
    },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    // Serial — the 2-second per-row pacing in runBackfill already gates
    // scrape API pressure; concurrent backfill jobs would compound it.
    concurrency: 1,
    // Worst case: 50 rows × 2s per row plus per-creator scrape time —
    // call it ~10 minutes. 30 min stall window is comfortable headroom.
    stalledInterval: 10 * 60 * 1000,
    maxStalledCount: 1,
  },
);

attachWorkerEventAlerts(
  mediaUrlBackfillWorker,
  ALERT_SOURCES.MEDIA_URL_BACKFILL,
);

mediaUrlBackfillWorker.on("completed", (job) => {
  console.log(`[media-url-backfill] Job ${job.id} completed`);
});

mediaUrlBackfillWorker.on("failed", (job, err) => {
  console.error(
    `[media-url-backfill] Job ${job?.id} failed:`,
    err.message,
  );
});

console.log(
  "[media-url-backfill] Ready — listening for media-url-backfill jobs",
);

export { mediaUrlBackfillWorker, mediaUrlBackfillQueue };
