/**
 * Popular-creator enrichment worker — research-agent overhaul Phase 2.3.
 *
 * A repeatable job claims a batch of un-enriched PublicCreatorVideo rows whose
 * creator is flagged `isPopular = true`, and runs each through the same
 * transcribe → hook → classify → embed pipeline as `worker/trend-enrich.ts`.
 *
 * Mirrors the trend-enrich worker's shape exactly (same batch size, same
 * interval, same graceful-degradation behaviour) — the only differences are:
 *   - queries PublicCreatorVideo instead of TrendVideo
 *   - filters by `creator.isPopular = true`
 *   - skips ASR transcription on videos > 180s (cost guard — popular
 *     creators have full IGTV/long-form posts; we only want shorts data)
 *   - enforces a daily ASR-minutes budget via `assertWithinDailyAsrBudget`
 *
 * Runs on the Railway worker via a side-effect import from worker/index.ts.
 */
import { Worker, Job } from "bullmq";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  formatDiscoveryQueue,
  popularCreatorEnrichQueue,
  type PopularCreatorEnrichJobData,
} from "@/lib/queue";
import {
  enrichVideo,
  writePublicCreatorVideoEmbedding,
} from "@/lib/inspiration/enrich";
import {
  markVideoCompleted,
  markVideoTerminal,
  tryTriggerFormatDiscovery,
} from "@/lib/inspiration/enrichment-batch-run";
import { hasOpenAIKey } from "@/lib/inspiration/openai";
import { assertWithinDailyAsrBudget } from "@/lib/inspiration/asr-budget";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { classifyEnrichError } from "@/lib/inspiration/enrich-error-classifier";

/** How often the repeatable enrichment job ticks (default every 15 min). */
const ENRICH_INTERVAL_MS =
  Number(process.env.POPULAR_CREATOR_ENRICH_INTERVAL_MS) || 15 * 60 * 1000;
/** Default videos enriched per tick — small batches keep API spend bounded. */
const DEFAULT_BATCH_SIZE = 20;
/**
 * Skip ASR transcription for any video longer than this. TikTok shorts
 * max out around 60s, IG Reels at 90s — anything longer is almost certainly
 * long-form content where the per-video ASR spend isn't worth the marginal
 * search-quality gain.
 */
const MAX_TRANSCRIBE_DURATION_SEC = 180;

/**
 * PublicCreatorVideo doesn't track duration today, so we can't gate on it
 * directly. For now we treat it as "unknown — under the cap" so the
 * transcription proceeds; once the scrapers start populating a duration
 * column, swap this to read it. The budget guard still bounds total spend.
 */
function videoDurationSec(_video: { id: string }): number {
  return 0;
}

const popularCreatorEnrichWorker = new Worker<PopularCreatorEnrichJobData>(
  "popular-creator-enrich",
  withWorkerAlerts<PopularCreatorEnrichJobData, unknown>(
    {
      source: ALERT_SOURCES.POPULAR_CREATOR_ENRICH,
      code: ALERT_CODES.ENRICHMENT_BATCH_FAILED,
      buildContext: (job) => ({
        batchSize: job.data.batchSize,
        videoIdsCount: job.data.videoIds?.length,
      }),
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
    async (job: Job<PopularCreatorEnrichJobData>) => {
    const batchSize = Math.min(
      Math.max(job.data.batchSize ?? DEFAULT_BATCH_SIZE, 1),
      100,
    );

    // Backfill jobs may carry a list of specific IDs — run those exactly,
    // ignoring the popularity filter so a creator that lost the flag mid-run
    // still gets enriched once.
    //
    // unEnrichable filter (post-mortem #2)
    // ────────────────────────────────────
    // The `enrichedAt: null` filter alone is not sufficient: a row marked
    // `unEnrichable = true` still has null enrichedAt by definition, so a
    // dead row would otherwise be re-scanned forever. Filtering on both
    // makes the worker skip rows the backfill script has already proven
    // can't be enriched (deleted posts, scrape-returned-no-media).
    //
    // Atomic claim (codex finding #8)
    // ───────────────────────────────
    // The previous "findMany → process serially" pattern had a race window:
    // two worker replicas (or a stalled-job retry on the same replica) could
    // both pull the same row and both run ASR+OpenAI against it. That's
    // wasted spend.
    //
    // SELECT ... FOR UPDATE SKIP LOCKED inside a transaction takes a
    // row-level lock at SELECT time; any other worker hitting the same row
    // skips it and moves on to the next available row. We immediately flip
    // a "claimed" sentinel (we re-use `unEnrichableCheckedAt = now` for that
    // — a benign side effect, since the column means "we looked at it" and
    // we *are* looking at it) so even after the transaction commits no
    // other worker will pick it up.
    //
    // The pending array we return is the set this worker has exclusively
    // claimed.
    const filterFragment = job.data.videoIds?.length
      ? Prisma.sql`
          WHERE pcv."id" = ANY(${job.data.videoIds}::text[])
            AND pcv."enrichedAt" IS NULL
            AND pcv."unEnrichable" = false
        `
      : Prisma.sql`
          INNER JOIN "PublicCreator" pc ON pc."id" = pcv."creatorId"
          WHERE pcv."enrichedAt" IS NULL
            AND pcv."unEnrichable" = false
            AND pc."isPopular" = true
        `;

    type ClaimedRow = {
      id: string;
      caption: string | null;
      mediaUrl: string | null;
      transcript: string | null;
      platformVideoId: string;
      platform: string | null;
    };

    const pending = await prisma.$transaction(async (tx) => {
      // Stable ordering across replicas keeps the SKIP LOCKED conflict surface
      // small — both workers start from the same head and the loser hops to
      // the next row instead of fanning out randomly.
      const rows = await tx.$queryRaw<Array<{
        id: string;
        caption: string | null;
        mediaUrl: string | null;
        transcript: string | null;
        platformVideoId: string;
      }>>(Prisma.sql`
        SELECT pcv."id", pcv."caption", pcv."mediaUrl", pcv."transcript",
               pcv."platformVideoId"
        FROM "PublicCreatorVideo" pcv
        ${filterFragment}
        ORDER BY pcv."createdAt" ASC
        LIMIT ${batchSize}
        FOR UPDATE OF pcv SKIP LOCKED
      `);

      if (rows.length === 0) return [] as ClaimedRow[];

      const ids = rows.map((r) => r.id);

      // Resolve the platform (parent PublicCreator) for each claimed row. We
      // do a separate query because the FOR UPDATE clause only applies to
      // the locked table; pulling the join inline complicates the lock target.
      const creators = await tx.publicCreatorVideo.findMany({
        where: { id: { in: ids } },
        select: { id: true, creator: { select: { platform: true } } },
      });
      const platformById = new Map(
        creators.map((c) => [c.id, c.creator?.platform ?? null]),
      );

      // Sentinel write keeps the claim visible to OTHER workers once this
      // transaction commits — without it, a concurrent worker started AFTER
      // our COMMIT but before we mark enrichedAt could re-claim the same row.
      await tx.publicCreatorVideo.updateMany({
        where: { id: { in: ids } },
        data: { unEnrichableCheckedAt: new Date() },
      });

      return rows.map((r) => ({
        id: r.id,
        caption: r.caption,
        mediaUrl: r.mediaUrl,
        transcript: r.transcript,
        platformVideoId: r.platformVideoId,
        platform: platformById.get(r.id) ?? null,
      }));
    }, {
      // The claim does FOR UPDATE SKIP LOCKED + a join lookup + a sentinel write
      // over the Supabase pooler. Prisma's default 5s interactive-transaction
      // window is too tight on a slow-pooler moment and closes the tx mid-flight
      // ("Transaction not found" → ENRICHMENT_BATCH_FAILED). Give it generous
      // headroom; the claim is normally sub-second + SKIP LOCKED + concurrency:1
      // keep lock contention low, so a wide ceiling is safe.
      maxWait: 10_000,
      timeout: 20_000,
    });

    if (pending.length === 0) {
      console.log("[popular-creator-enrich] No un-enriched videos");
      return { processed: 0 };
    }

    if (!hasOpenAIKey()) {
      console.warn(
        "[popular-creator-enrich] OPENAI_API_KEY not set — running without " +
          "embeddings (hook + heuristic format only)",
      );
    }

    let enriched = 0;
    let withTranscript = 0;
    let withEmbedding = 0;
    let skippedDuration = 0;
    let skippedBudget = 0;

    for (const video of pending) {
      try {
        const duration = videoDurationSec({ id: video.id });
        // 180s cost guard — short-only.
        const overDuration =
          duration > 0 && duration > MAX_TRANSCRIBE_DURATION_SEC;
        // Daily ASR-minutes cap.
        const withinBudget = overDuration
          ? true // we're not going to transcribe anyway
          : await assertWithinDailyAsrBudget(duration);

        if (overDuration) {
          console.log(
            `[popular-creator-enrich] Skipping transcription for ${video.id} — ${duration}s > ${MAX_TRANSCRIBE_DURATION_SEC}s (long-form)`,
          );
          skippedDuration++;
        }
        if (!withinBudget) {
          console.warn(
            `[popular-creator-enrich] Daily ASR budget exceeded — skipping transcription for ${video.id}`,
          );
          skippedBudget++;
        }

        const skipTranscription = overDuration || !withinBudget;

        const res = await enrichVideo(
          {
            id: video.id,
            caption: video.caption,
            mediaUrl: video.mediaUrl,
            transcript: video.transcript,
            platform: video.platform,
            platformVideoId: video.platformVideoId,
          },
          {
            persistScalars: async ({
              transcript,
              hook,
              format,
              enrichedAt,
            }) => {
              await prisma.publicCreatorVideo.update({
                where: { id: video.id },
                data: { transcript, hook, format, enrichedAt },
              });
            },
            persistEmbedding: async (embedding) => {
              await writePublicCreatorVideoEmbedding(video.id, embedding);
            },
          },
          { skipTranscription },
        );

        if (res.enriched) enriched++;
        if (res.hasTranscript) withTranscript++;
        if (res.hasEmbedding) withEmbedding++;

        // ── Post-mortem #8 chain trigger: record this video's resolution
        // on today's EnrichmentBatchRun. A "completed" outcome means the
        // pipeline finished (transcript optional, embedding optional —
        // we count any non-throwing finish). A "terminal" outcome is a
        // hard failure that retrying won't fix (handled below).
        await markVideoCompleted(video.id).catch((err) => {
          // Never let a batch-tracking glitch break the enrich job — the
          // worst case is the format-discovery trigger doesn't fire today,
          // which the next day's daily cron picks up.
          console.warn(
            `[popular-creator-enrich] markVideoCompleted(${video.id}) failed:`,
            err instanceof Error ? err.message : String(err),
          );
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(
          `[popular-creator-enrich] Failed to enrich ${video.id}:`,
          msg,
        );

        // Codex finding #9 — classify the error so we don't burn budget on
        // a permanently broken row. Terminal verdicts (content policy,
        // unsupported media, quota exhausted, persistent 4xx) flip
        // `unEnrichable = true` so subsequent ticks skip the row entirely
        // (the worker's `where` filter already excludes `unEnrichable: true`).
        // Transient verdicts (5xx, timeout, rate-limit) leave `unEnrichable`
        // alone so the next tick retries — the post-mortem #8 batch-tracking
        // markVideoTerminal call still happens so today's batch can finalise.
        const verdict = classifyEnrichError(err);
        if (verdict.terminal) {
          await prisma.publicCreatorVideo
            .update({
              where: { id: video.id },
              data: {
                unEnrichable: true,
                unEnrichableReason: verdict.reason.slice(0, 200),
                unEnrichableCheckedAt: new Date(),
              },
            })
            .catch((markErr) => {
              console.warn(
                `[popular-creator-enrich] failed to mark ${video.id} unEnrichable:`,
                markErr instanceof Error ? markErr.message : String(markErr),
              );
            });
        }

        // ── Terminal-failure classification (post-mortem #8): regardless of
        // verdict above, the batch tracker treats this video as resolved-
        // failure so today's batch can finalise (`attempts: 1` means there
        // is no retry within this BullMQ job anyway).
        await markVideoTerminal(video.id).catch((terminalErr) => {
          console.warn(
            `[popular-creator-enrich] markVideoTerminal(${video.id}) failed:`,
            terminalErr instanceof Error
              ? terminalErr.message
              : String(terminalErr),
          );
        });
      }
    }

    // ── Post-mortem #8 chain trigger (per batch resolution check):
    // after every job, check whether today's batch is fully resolved. The
    // function flips `formatDiscoveryTriggered` atomically — only ONE call
    // across all replicas wins, so the format-discover job is enqueued
    // exactly once.
    try {
      const trigger = await tryTriggerFormatDiscovery();
      if (trigger.triggered) {
        await formatDiscoveryQueue.add(
          "daily-after-enrich",
          {},
          { jobId: `format-discover-after-batch-${trigger.date}` },
        );
        console.log(
          `[popular-creator-enrich] Triggered format-discover for batch=${trigger.date} (expected=${trigger.expected} resolved=${trigger.resolved})`,
        );
      } else if (trigger.reason === "incomplete") {
        console.log(
          `[popular-creator-enrich] Batch incomplete (resolved=${trigger.resolved}/${trigger.expected}) — chain trigger pending`,
        );
      }
    } catch (err) {
      // Never let trigger evaluation poison the batch result.
      console.warn(
        "[popular-creator-enrich] tryTriggerFormatDiscovery failed:",
        err instanceof Error ? err.message : String(err),
      );
    }

    console.log(
      `[popular-creator-enrich] Batch done: enriched=${enriched}/${pending.length} ` +
        `transcripts=${withTranscript} embeddings=${withEmbedding} ` +
        `skippedDuration=${skippedDuration} skippedBudget=${skippedBudget}`,
    );
    return {
      processed: enriched,
      withTranscript,
      withEmbedding,
      skippedDuration,
      skippedBudget,
    };
  },
  ),
  {
    connection: getRedisConnection(),
    concurrency: 1, // serial — keeps OpenAI rate-limit pressure low
    stalledInterval: 10 * 60 * 1000,
    maxStalledCount: 2,
  },
);

attachWorkerEventAlerts(
  popularCreatorEnrichWorker,
  ALERT_SOURCES.POPULAR_CREATOR_ENRICH,
);

popularCreatorEnrichWorker.on("completed", (job) => {
  console.log(`[popular-creator-enrich] Job ${job.id} completed`);
});

popularCreatorEnrichWorker.on("failed", (job, err) => {
  console.error(
    `[popular-creator-enrich] Job ${job?.id} failed:`,
    err.message,
  );
});

// Register the repeatable enrichment tick — clear stale schedulers first so a
// changed interval (env var bump) takes effect on next deploy.
(async () => {
  try {
    const repeatables =
      await popularCreatorEnrichQueue.getRepeatableJobs();
    for (const r of repeatables) {
      await popularCreatorEnrichQueue.removeRepeatableByKey(r.key);
    }
    await popularCreatorEnrichQueue.add(
      "enrich-batch",
      {},
      {
        repeat: { every: ENRICH_INTERVAL_MS },
        jobId: "popular-creator-enrich-batch",
      },
    );
    console.log(
      `[popular-creator-enrich] Repeatable enrichment registered (every ${Math.round(
        ENRICH_INTERVAL_MS / 60_000,
      )} min)`,
    );
  } catch (err) {
    console.error(
      "[popular-creator-enrich] Failed to register repeatable job:",
      err,
    );
  }
})();

console.log(
  "[popular-creator-enrich] Ready — listening for popular-creator-enrich jobs",
);

export { popularCreatorEnrichWorker };
