/**
 * Trend-enrich worker — Inspiration Creators v2, layer 3.
 *
 * A repeatable job claims a batch of un-enriched TrendVideos (enrichedAt IS
 * NULL) and runs each through the transcribe → hook → classify → embed
 * pipeline in `lib/inspiration/enrich.ts`.
 *
 * Enrichment is best-effort and degrades gracefully: missing GROQ_API_KEY
 * skips transcription, missing OPENAI_API_KEY skips embeddings, and format
 * classification is a pure keyword heuristic (always available, no key). If no
 * keys are configured at all the worker still runs (caption-only hook +
 * heuristic format), just without transcripts or embeddings.
 *
 * Runs on the Railway worker via a side-effect import from worker/index.ts.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { trendEnrichQueue, type TrendEnrichJobData } from "@/lib/queue";
import { enrichTrendVideo } from "@/lib/inspiration/enrich";
import { transcribeFromUrlWithOutcome } from "@/lib/inspiration/transcribe";
import { openAsrMeter } from "@/lib/inspiration/asr-budget";
import { hasOpenAIKey } from "@/lib/inspiration/openai";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { withCronLock } from "@/lib/cron-lock";
import { keepRegistered } from "./repeatable-registration";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";


/** How often the repeatable enrichment job ticks (default every 15 min). */
const ENRICH_INTERVAL_MS =
  Number(process.env.TREND_ENRICH_INTERVAL_MS) || 15 * 60 * 1000;
/** Default videos enriched per tick — small batches keep API spend bounded. */
const DEFAULT_BATCH_SIZE = 20;

/** Per-row result flags the batch loop accumulates into its counters. */
interface TrendEnrichOneOutcome {
  enriched: boolean;
  hasTranscript: boolean;
  hasEmbedding: boolean;
}

/**
 * Enrich ONE TrendVideo with the shared daily-ASR budget metered around the
 * transcription step. Exported so the metering lifecycle — reserve a nominal
 * minute up front, gate transcription on `meter.allowed`, reconcile to Groq's
 * real reported duration on success (or refund on skip/failure), and ALWAYS
 * settle in a `finally` — can be driven directly by tests. The batch loop calls
 * this once per claimed row.
 */
export async function enrichOneTrendVideo(video: {
  id: string;
}): Promise<TrendEnrichOneOutcome> {
  // Reserve a NOMINAL ASR minute up front so an over-budget day blocks
  // transcription before the Groq call; the meter reconciles it to Groq's
  // real reported duration after a successful transcribe, or refunds it
  // when nothing was transcribed (cached row / no media / skipped). This is
  // the SAME shared daily ASR cap the popular-creator worker + the
  // post-transcribe route draw on. Declared before the try so `finally`
  // always settles it, even on a throw.
  const meter = await openAsrMeter();
  try {
    const res = await enrichTrendVideo(video.id, {
      skipTranscription: !meter.allowed,
      // F4: an over-budget skip is a DEFERRAL, not a terminal finalize — the
      // row keeps `enrichedAt` null and is re-picked once the budget resets.
      // For the trend worker every skip IS a budget skip (no duration cap), so
      // this mirrors skipTranscription exactly.
      budgetDeferred: !meter.allowed,
      transcribe: async (v) => {
        const outcome = await transcribeFromUrlWithOutcome(v.mediaUrl);
        if (outcome.status === "ok") {
          meter.onAsrDuration(outcome.durationSec ?? null);
          return outcome.transcript;
        }
        // F3: a no-speech clip still PROCESSED audio — report its duration so
        // the meter reconciles/keeps the reservation instead of refunding it.
        if (outcome.status === "empty") {
          meter.onAsrDuration(outcome.durationSec ?? null);
        }
        return null;
      },
    });
    return {
      enriched: res.enriched,
      hasTranscript: res.hasTranscript,
      hasEmbedding: res.hasEmbedding,
    };
  } catch (err) {
    console.error(
      `[trend-enrich] Failed to enrich ${video.id}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { enriched: false, hasTranscript: false, hasEmbedding: false };
  } finally {
    // Reconcile to real minutes (or refund). settle() is best-effort and
    // swallows its own Redis errors, so it never breaks the batch.
    await meter.settle();
  }
}

const trendEnrichWorker = new Worker<TrendEnrichJobData>(
  "trend-enrich",
  withWorkerAlerts<TrendEnrichJobData, unknown>(
    {
      source: ALERT_SOURCES.TREND_ENRICH,
      code: ALERT_CODES.ENRICHMENT_BATCH_FAILED,
      buildContext: (job) => ({ batchSize: job.data.batchSize }),
      mapError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/groq|transcription/i.test(msg)) {
          return { code: ALERT_CODES.ASR_FAILED };
        }
        if (/openai|embedding/i.test(msg)) {
          return { code: ALERT_CODES.OPENAI_FAILED };
        }
        return;
      },
    },
    async (job: Job<TrendEnrichJobData>) => {
    const batchSize = Math.min(
      Math.max(job.data.batchSize ?? DEFAULT_BATCH_SIZE, 1),
      100,
    );

    // unEnrichable filter (post-mortem #2)
    // ────────────────────────────────────
    // A row marked `unEnrichable = true` still has null enrichedAt by
    // definition, so filtering only on enrichedAt would silently re-scan
    // dead candidates (no mediaUrl / deleted post) forever. The backfill
    // script sets unEnrichable=true on rows it can't recover, and this
    // filter keeps the worker from claiming them.
    // asrDeferredUntil gate (F4)
    // ──────────────────────────
    // A row skipped SOLELY because the daily ASR budget was exhausted is
    // deferred (asrDeferredUntil = next UTC reset) rather than finalized, so it
    // stays enrichedAt-null. Exclude such a row until its deferral has elapsed
    // (null = never deferred; a past timestamp = the budget has since reset), so
    // a budget-denied row is NOT re-picked the same day (no spin, no repeated
    // embedding spend) but IS re-picked and transcribed once the budget resets.
    const pending = await prisma.trendVideo.findMany({
      where: {
        enrichedAt: null,
        unEnrichable: false,
        OR: [
          { asrDeferredUntil: null },
          { asrDeferredUntil: { lte: new Date() } },
        ],
      },
      orderBy: { discoveredAt: "asc" },
      take: batchSize,
      select: { id: true },
    });

    if (pending.length === 0) {
      console.log("[trend-enrich] No un-enriched videos");
      return { processed: 0 };
    }

    if (!hasOpenAIKey()) {
      console.warn(
        "[trend-enrich] OPENAI_API_KEY not set — running without " +
          "transcription/embeddings (hook + heuristic format only)",
      );
    }

    let enriched = 0;
    let withTranscript = 0;
    let withEmbedding = 0;
    for (const video of pending) {
      const outcome = await enrichOneTrendVideo(video);
      if (outcome.enriched) enriched++;
      if (outcome.hasTranscript) withTranscript++;
      if (outcome.hasEmbedding) withEmbedding++;
    }

    console.log(
      `[trend-enrich] Batch done: enriched=${enriched}/${pending.length} ` +
        `transcripts=${withTranscript} embeddings=${withEmbedding}`,
    );
    return { processed: enriched, withTranscript, withEmbedding };
  },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 1, // serial — keeps OpenAI rate-limit pressure low
    stalledInterval: 10 * 60 * 1000,
    maxStalledCount: 2,
  },
);

attachWorkerEventAlerts(trendEnrichWorker, ALERT_SOURCES.TREND_ENRICH);

trendEnrichWorker.on("completed", (job) => {
  console.log(`[trend-enrich] Job ${job.id} completed`);
});

trendEnrichWorker.on("failed", (job, err) => {
  console.error(`[trend-enrich] Job ${job?.id} failed:`, err.message);
});

// Register the repeatable enrichment tick.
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
// ⛳ EXPORTED, NOT `void`ed (2026-09-06) — the same change made to
// worker/trend-ingest.ts, for the same measured reason. This promise settles
// AFTER a test that imports this module has finished, and its console.log then
// fires into a closing worker:
//
//   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
//   "onUserConsoleLog" was pending
//
// — ZERO failed tests and exit 1. The post-merge canary calls that `teardown`
// and does not page, but the push gate decides on the child's real exit code
// (correctly — its whole premise is that proof cannot come from parsed text),
// so a push is REFUSED for a run in which nothing failed. Measured here as
// `Tests 42858 passed | 0 failed` -> `test-gate: RED`.
//
// Production is unchanged: same tick, same lock, same catch. The export only
// gives a test something to await.
//
// ⛳ THE STANDING GAP IS CLOSED (2026-09-06, QA A8): `keepRegistered` re-runs
// this registration every 15 minutes for the life of the process. It used to
// run ONCE at module load with nothing to retry it, and `withCronLock` fails
// CLOSED on a Redis error (it warns and returns `{ ran: false }` WITHOUT
// throwing, so the old `.catch` never fired either) — so a Redis blip during
// boot left this queue with zero repeatables until the next deploy, silently.
// The body below is single-flight, remove-only-stale and a no-op when a
// correct repeatable exists, so re-running it is free.
export const trendEnrichRepeatableRegistration = keepRegistered("trend-enrich", () => withCronLock(
  "trend-enrich-repeatable-register",
  5 * 60 * 1000,
  async () => {
  const repeatables = await trendEnrichQueue.getRepeatableJobs();
  const mine = repeatables.filter((r) => r.name === "enrich-batch");
  for (const r of mine) {
    if (Number(r.every) !== ENRICH_INTERVAL_MS) {
      await trendEnrichQueue.removeRepeatableByKey(r.key);
    }
  }
  if (mine.some((r) => Number(r.every) === ENRICH_INTERVAL_MS)) {
    console.log("[trend-enrich] Repeatable enrichment already registered — leaving in place");
    return;
  }
  await trendEnrichQueue.add(
    "enrich-batch",
    {},
    { repeat: { every: ENRICH_INTERVAL_MS }, jobId: "trend-enrich-batch" },
  );
  console.log(
    `[trend-enrich] Repeatable enrichment registered (every ${Math.round(
      ENRICH_INTERVAL_MS / 60_000,
    )} min)`,
  );
}));

console.log("[trend-enrich] Ready — listening for trend-enrich jobs");

export { trendEnrichWorker };
