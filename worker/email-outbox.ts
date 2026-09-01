/**
 * Email-outbox worker — post-mortem #12.
 *
 * Side-effect import in worker/index.ts registers this worker. It ticks
 * every 60 s via a BullMQ repeatable scheduler job and calls
 * `drainOutbox({ batchSize: 50 })`. Per-row provider behaviour, the
 * ambiguous-result safeguard, and the suppression check are all in
 * lib/email/outbox.ts.
 *
 * Cheap by design: the drain query is bounded (PENDING + take: 50) and
 * runs once a minute — at peak load a backlog catches up in seconds.
 */
import { Worker, type Job } from "bullmq";
import { drainOutbox } from "@/lib/email/outbox";
import { emailOutboxQueue, type EmailOutboxJobData } from "@/lib/queue";
import { getWorkerConnection, getQueuePrefix } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const TICK_NAME = "email-outbox-tick";
/** 60 s — every tick scans the table. Aligns with daily/hourly producers
 * (token expiry cron, trial-end cron, publish worker). */
const TICK_INTERVAL_MS = 60_000;

const emailOutboxWorker = new Worker<EmailOutboxJobData>(
  "email-outbox",
  withWorkerAlerts<EmailOutboxJobData, void>(
    {
      source: ALERT_SOURCES.EMAIL_OUTBOX,
      code: ALERT_CODES.EMAIL_OUTBOX_DRAIN_FAILED,
    },
    async (job: Job<EmailOutboxJobData>) => {
      const batchSize = job.data.batchSize ?? 50;
      const result = await drainOutbox({ batchSize });
      if (result.sent + result.failed + result.unknown + result.retried > 0) {
        console.log(
          `[email-outbox] sent=${result.sent} failed=${result.failed} unknown=${result.unknown} retried=${result.retried}`,
        );
      }
    },
  ),
  {
    connection: getWorkerConnection(),
    prefix: getQueuePrefix(),
    // One drain at a time keeps the provider call rate sane and prevents
    // two replicas from racing on the same PENDING rows. (BullMQ uses
    // Redis BRPOPLPUSH semantics so a job is only handed to one worker,
    // but a per-replica concurrency cap of 1 keeps semantics obvious.)
    concurrency: 1,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
);

attachWorkerEventAlerts(emailOutboxWorker, ALERT_SOURCES.EMAIL_OUTBOX);

// ─── Repeatable scheduler — fire the drain every TICK_INTERVAL_MS ───────────
// Add once on worker boot. BullMQ dedupes repeatable jobs by jobId, so
// re-adding on each replica restart is safe.
void (async () => {
  try {
    await emailOutboxQueue.add(
      TICK_NAME,
      {},
      {
        jobId: TICK_NAME,
        repeat: { every: TICK_INTERVAL_MS },
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 100 },
      },
    );
    console.log(
      `[email-outbox] scheduled drain every ${TICK_INTERVAL_MS / 1000}s`,
    );
  } catch (err) {
    console.error("[email-outbox] failed to schedule repeatable job:", err);
  }
})();

emailOutboxWorker.on("completed", (job) => {
  // Quiet — every minute would flood logs.
  if (process.env.EMAIL_OUTBOX_VERBOSE) {
    console.log(`[email-outbox] tick ${job.id} completed`);
  }
});

emailOutboxWorker.on("failed", (job, err) => {
  console.error(`[email-outbox] tick ${job?.id} failed:`, err.message);
});

export { emailOutboxWorker };
