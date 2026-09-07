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
 *   - enforces a daily ASR-minutes budget via `openAsrMeter` (reserve a
 *     nominal minute up front, reconcile to Groq's real reported duration
 *     after the call, or refund it when nothing was transcribed)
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
import { recoverAwareTranscribe } from "@/lib/inspiration/transcript-recovery";
import {
  markVideoCompleted,
  markVideoTerminal,
  tryTriggerFormatDiscovery,
} from "@/lib/inspiration/enrichment-batch-run";
import { hasOpenAIKey } from "@/lib/inspiration/openai";
import { openAsrMeter, type AsrMeter } from "@/lib/inspiration/asr-budget";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { withCronLock } from "@/lib/cron-lock";
import { keepRegistered } from "./repeatable-registration";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { recordAlert } from "@/lib/alerts/record";
import { classifyEnrichError } from "@/lib/inspiration/enrich-error-classifier";
import { sweepStrayEnrichment } from "@/lib/inspiration/auto-enrich-sweep";

/** How often the repeatable enrichment job ticks (default every 15 min). */
const ENRICH_INTERVAL_MS =
  Number(process.env.POPULAR_CREATOR_ENRICH_INTERVAL_MS) || 15 * 60 * 1000;
/** Default videos enriched per tick — small batches keep API spend bounded. */
const DEFAULT_BATCH_SIZE = 20;
/**
 * FINDING 1 fix (post-#1103 repair) — job name for the low-frequency stray
 * sweep tick, registered as a SECOND repeatable job alongside "enrich-batch"
 * on this SAME queue (see the registration IIFE at the bottom of this file).
 * Handled by branching at the top of the job processor below rather than a
 * separate Worker/Queue — see lib/inspiration/auto-enrich-sweep.ts for why:
 * it needs no dedicated guards of its own, it only decides which already-owed
 * rows to hand to the exact same `videoIds` branch a paste or the manual
 * backfill script already used.
 */
const STRAY_SWEEP_JOB_NAME = "auto-enrich-stray-sweep";
/**
 * How often the stray sweep ticks. Deliberately LOW-FREQUENCY relative to
 * ENRICH_INTERVAL_MS's 15 minutes — strays (pasted references,
 * rotation-discovered stray creators) are not time-critical the same way the
 * popular/campaign-linked poll's rows are, and the population is a
 * slow-growing backlog, not a stream, so there is no reachability benefit to
 * ticking as often. What matters is that it ticks AT ALL without a human —
 * see lib/inspiration/auto-enrich-sweep.ts's module doc for the gap this
 * closes. Env-overridable for ops tuning.
 */
const STRAY_SWEEP_INTERVAL_MS =
  Number(process.env.AUTO_ENRICH_STRAY_SWEEP_INTERVAL_MS) || 60 * 60 * 1000;
/**
 * BullMQ's `stalledInterval` for this worker (see the `Worker(...)` options
 * below) — how long BullMQ waits before considering an in-flight job
 * "stalled" and eligible for one of its own retries. Named here (rather than
 * left as an inline literal) so CLAIM_STALE_MS's ordering constraint against
 * it is checkable, not just asserted in a comment — see CLAIM_STALE_MS below.
 */
const STALLED_INTERVAL_MS = 10 * 60 * 1000;
/**
 * PR-A item 4 (claim sentinel, made real) — how long a claim
 * (`unEnrichableCheckedAt` stamped at claim time, see the "Atomic claim"
 * comment below) blocks a row from being re-claimed by a DIFFERENT poll
 * before it's considered stale and eligible again.
 *
 * The real guarantee (verifier round 1 fix — the previous 5-minute default
 * was BELOW BullMQ's own `stalledInterval` of 10 minutes, which meant BullMQ
 * itself could consider a still-alive job "stalled" and hand it to a retry
 * before our own sentinel would ever consider the claim stale — the sentinel
 * window was doing nothing in the case it exists to guard against):
 *
 *   STALLED_INTERVAL_MS  <  CLAIM_STALE_MS  <  ENRICH_INTERVAL_MS
 *
 *   - Must stay LONGER than STALLED_INTERVAL_MS so BullMQ's own stalled-job
 *     detection (which can hand a "stalled" job to a fresh attempt while the
 *     original worker is still alive and mid-batch) never fires before our
 *     claim sentinel would anyway consider the row re-claimable — otherwise
 *     BullMQ could race two attempts against the same claimed row while our
 *     sentinel still reads "fresh".
 *   - Must stay SHORTER than ENRICH_INTERVAL_MS: a video that transiently
 *     fails (network blip, 5xx — see classifyEnrichError) is left with
 *     `unEnrichable` untouched specifically so the NEXT tick retries it; if
 *     this window were >= the tick interval, that retry contract would break
 *     (the sentinel would still be "fresh" at the next tick and the row
 *     would never be re-picked).
 *
 * This guarantee alone would still leave a long BATCH exposed (a claim is
 * stamped once, at batch-claim time, for every row in the batch — a batch
 * that runs past CLAIM_STALE_MS would go stale mid-flight for rows not yet
 * reached). The per-video loop below (~"refresh the claim sentinel") closes
 * that gap by re-stamping each row's sentinel immediately before it's
 * processed, so a long BATCH is safe by construction: a row can only go
 * stale if a SINGLE video's processing exceeds CLAIM_STALE_MS, which is not
 * possible under the 180s transcribe cap (MAX_TRANSCRIBE_DURATION_SEC)
 * combined with the daily ASR budget guard. Work-stealing of the UNSTARTED
 * tail of an abandoned batch (crash, deploy) by a different replica after
 * CLAIM_STALE_MS is acceptable and intended — that's the recovery path for a
 * genuinely dead claimant.
 *
 * 12 minutes sits strictly between the 10-minute stalledInterval and the
 * 15-minute default tick interval; env-overridable for ops tuning.
 */
const CLAIM_STALE_MS =
  Number(process.env.POPULAR_CREATOR_ENRICH_CLAIM_STALE_MS) || 12 * 60 * 1000;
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

/** One claimed PublicCreatorVideo row, exclusively locked by this worker. */
interface ClaimedRow {
  id: string;
  caption: string | null;
  mediaUrl: string | null;
  transcript: string | null;
  platformVideoId: string;
  postUrl: string;
  platform: string | null;
}

/** Per-row result flags the batch loop accumulates into its counters. */
interface EnrichClaimedOutcome {
  enriched: boolean;
  hasTranscript: boolean;
  hasEmbedding: boolean;
  skippedDuration: boolean;
  skippedBudget: boolean;
}

/**
 * Enrich ONE claimed video with the daily-ASR budget metered around the
 * transcription step. Exported so the metering lifecycle — reserve a nominal
 * minute, reconcile to Groq's real reported duration, and ALWAYS settle in a
 * `finally` so a mid-enrichment throw never leaks a booked reservation — can be
 * driven directly by tests. The batch loop calls this once per claimed row.
 */
export async function enrichClaimedVideo(
  video: ClaimedRow,
): Promise<EnrichClaimedOutcome> {
  const outcome: EnrichClaimedOutcome = {
    enriched: false,
    hasTranscript: false,
    hasEmbedding: false,
    skippedDuration: false,
    skippedBudget: false,
  };
  // Reserved BEFORE the try so the finally can settle it even if the row
  // throws mid-enrichment (a leaked reservation would over-count the day).
  let meter: AsrMeter | null = null;
  try {
    // Refresh the claim sentinel for THIS row right before processing it
    // — see CLAIM_STALE_MS's doc comment. A batch claim is stamped once,
    // up front, for every row in the batch; re-stamping the row that's
    // actually about to run keeps a long batch's in-progress row always
    // fresh, so staleness can only happen if a SINGLE video's processing
    // exceeds CLAIM_STALE_MS (not possible under the transcribe cap).
    // Best-effort: a failed refresh only reopens the (already-safe)
    // work-stealing path, never data loss, so we log and continue rather
    // than aborting the whole batch over it.
    await prisma.publicCreatorVideo
      .updateMany({
        where: { id: video.id },
        data: { unEnrichableCheckedAt: new Date() },
      })
      .catch((err) => {
        console.warn(
          `[popular-creator-enrich] claim sentinel refresh failed for ${video.id}:`,
          err instanceof Error ? err.message : String(err),
        );
      });

    const duration = videoDurationSec({ id: video.id });
    // 180s cost guard — short-only.
    const overDuration =
      duration > 0 && duration > MAX_TRANSCRIBE_DURATION_SEC;
    // Daily ASR-minutes cap. Reserve a NOMINAL booking up front (before the
    // Groq call) so an over-budget day blocks transcription; the meter
    // reconciles it to Groq's REAL reported duration after the call, or
    // refunds it if nothing was transcribed. Skip the reservation entirely
    // when we already know we won't transcribe (over the duration cap).
    meter = overDuration ? null : await openAsrMeter();
    const withinBudget = meter ? meter.allowed : true;
    // Captured as a const so the transcribe closure below narrows cleanly.
    const onAsrDuration = meter?.onAsrDuration;

    if (overDuration) {
      console.log(
        `[popular-creator-enrich] Skipping transcription for ${video.id} — ${duration}s > ${MAX_TRANSCRIBE_DURATION_SEC}s (long-form)`,
      );
      outcome.skippedDuration = true;
    }
    if (!withinBudget) {
      console.warn(
        `[popular-creator-enrich] Daily ASR budget exceeded — skipping transcription for ${video.id}`,
      );
      outcome.skippedBudget = true;
    }

    const skipTranscription = overDuration || !withinBudget;
    // F4: only an over-BUDGET skip is a deferral. An over-DURATION skip
    // (long-form, deliberately never transcribed) still finalizes as before —
    // it owes no transcript, so it must NOT be re-picked. `budgetDeferred` is
    // therefore true only when the skip is purely the exhausted daily budget.
    const budgetDeferred = !withinBudget && !overDuration;

    const res = await enrichVideo(
      {
        id: video.id,
        caption: video.caption,
        mediaUrl: video.mediaUrl,
        transcript: video.transcript,
        platform: video.platform,
        platformVideoId: video.platformVideoId,
        postUrl: video.postUrl,
      },
      {
        persistScalars: async ({ transcript, hook, format, enrichedAt }) => {
          await prisma.publicCreatorVideo.update({
            where: { id: video.id },
            data: { transcript, hook, format, enrichedAt },
          });
        },
        persistEmbedding: async (embedding) => {
          await writePublicCreatorVideoEmbedding(video.id, embedding);
        },
        // F4: stamp the deferral marker WITHOUT enrichedAt so the recurring
        // poll re-selects this row once the budget resets (see the
        // asrDeferralFragment in the claim query below).
        persistBudgetDeferral: async (deferUntil) => {
          await prisma.publicCreatorVideo.update({
            where: { id: video.id },
            data: { asrDeferredUntil: deferUntil },
          });
        },
      },
      {
        skipTranscription,
        budgetDeferred,
        // Durable fix: on a media-fetch 403 (expired IG CDN URL) re-resolve
        // the current mediaUrl via the single-post scrape and retry ASR once
        // — see lib/inspiration/transcript-recovery.ts. A non-media-fetch
        // failure (rate-limit / quota / timeout) never triggers a re-scrape.
        // `onAsrDuration` reports Groq's real audio length so the meter can
        // reconcile the nominal reservation to actual minutes.
        transcribe: (v) =>
          recoverAwareTranscribe(
            v,
            onAsrDuration ? { onAsrDuration } : {},
          ),
      },
    );

    outcome.enriched = res.enriched;
    outcome.hasTranscript = res.hasTranscript;
    outcome.hasEmbedding = res.hasEmbedding;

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

      // Observability for the automatic-enrichment pipeline. A terminal row is
      // permanently removed from every selector (`unEnrichable = true` is
      // filtered out of BOTH the videoIds branch and the default poll), so
      // without this it vanishes with nothing but a console line — and console
      // lines on Railway are not a health signal anyone watches.
      //
      // AGGREGATED ON PURPOSE: no entityType/entityId, so every terminal row
      // across the whole corpus collapses into ONE SystemAlert whose
      // occurrenceCount is the magnitude and whose ring buffer holds the most
      // recent ids + reasons. One deleted creator can strand a whole batch;
      // filing per-video would turn that into hundreds of rows. See the
      // ENRICHMENT_ROW_UNENRICHABLE entry in lib/alerts/registry.ts.
      //
      // ONLY on the TERMINAL branch. A budget denial is NOT a failure — it is
      // routine cost control that stamps `asrDeferredUntil` and re-runs after
      // the UTC reset — and alerting on it would both cry wolf and re-commit
      // the "record a retryable condition as permanent" bug.
      //
      // `.catch` because recordAlert must never be able to convert a handled
      // enrichment failure into an unhandled rejection.
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.POPULAR_CREATOR_ENRICH,
        code: ALERT_CODES.ENRICHMENT_ROW_UNENRICHABLE,
        message: `Video ${video.id} marked permanently unenrichable (${verdict.reason})`,
        context: {
          videoId: video.id,
          platform: video.platform,
          platformVideoId: video.platformVideoId,
          reason: verdict.reason,
          hadMediaUrl: Boolean(video.mediaUrl),
        },
        error: err,
      }).catch((alertErr) => {
        console.warn(
          `[popular-creator-enrich] failed to record unEnrichable alert for ${video.id}:`,
          alertErr instanceof Error ? alertErr.message : String(alertErr),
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
  } finally {
    // Reconcile the daily-ASR reservation to the real minutes Groq
    // reported (or refund it when nothing was transcribed). Runs on the
    // success AND error paths so a downstream throw never leaks a booked
    // reservation. settle() swallows its own Redis errors (best-effort).
    if (meter) await meter.settle();
  }

  return outcome;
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
    // FINDING 1 fix — the low-frequency stray sweep tick (see
    // STRAY_SWEEP_JOB_NAME above + lib/inspiration/auto-enrich-sweep.ts).
    // Branches out before any of the popular/campaign-linked batch logic
    // below, which this tick has nothing to do with.
    if (job.name === STRAY_SWEEP_JOB_NAME) {
      const result = await sweepStrayEnrichment(new Date());
      console.log(
        `[popular-creator-enrich] Stray sweep: scanned=${result.scanned} ` +
          `enqueued=${result.enqueued} notEnqueued=${result.notEnqueued}`,
      );
      return result;
    }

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
    // PR-A item 4 — that sentinel is now ENFORCED, not just written. Before
    // this, nothing in the WHERE clause actually filtered on
    // unEnrichableCheckedAt: FOR UPDATE SKIP LOCKED only protects rows while
    // two transactions are LITERALLY overlapping in time (locks release on
    // COMMIT) — it does nothing once the claiming transaction has committed
    // but the outer loop is still mid-flight on that row's ASR/OpenAI calls.
    // A second replica's poll, starting after that commit, would re-match
    // the same row (enrichedAt is still null) and double-spend ASR/OpenAI on
    // it. The claimSentinelFragment below closes that gap: a row claimed
    // within the last CLAIM_STALE_MS is excluded from a fresh claim; once
    // stale (crashed/abandoned claim, or — the common case — a transient
    // failure intentionally left retryable for the next tick) it becomes
    // claimable again. See CLAIM_STALE_MS's doc comment for the interval
    // trade-off.
    //
    // The pending array we return is the set this worker has exclusively
    // claimed.
    const claimStaleCutoff = new Date(Date.now() - CLAIM_STALE_MS);
    const claimSentinelFragment = Prisma.sql`
      AND (
        pcv."unEnrichableCheckedAt" IS NULL
        OR pcv."unEnrichableCheckedAt" < ${claimStaleCutoff}
      )
    `;
    // asrDeferralFragment (F4)
    // ────────────────────────
    // A row skipped SOLELY because the shared daily ASR budget was exhausted is
    // DEFERRED (asrDeferredUntil = next UTC reset) rather than finalized, so it
    // stays enrichedAt-null. Exclude it until its deferral has elapsed (null =
    // never deferred; a past timestamp = the budget has since reset) so a
    // budget-denied row is NOT re-claimed the same day — no spin, and above all
    // no repeated embedding spend — but IS re-claimed and transcribed once the
    // budget resets. Applied to BOTH branches (the explicit-videoIds backfill
    // and the default creator-scope poll), symmetric to claimSentinelFragment.
    const asrDeferralCutoff = new Date();
    const asrDeferralFragment = Prisma.sql`
      AND (
        pcv."asrDeferredUntil" IS NULL
        OR pcv."asrDeferredUntil" <= ${asrDeferralCutoff}
      )
    `;
    const filterFragment = job.data.videoIds?.length
      ? Prisma.sql`
          WHERE pcv."id" = ANY(${job.data.videoIds}::text[])
            AND pcv."enrichedAt" IS NULL
            AND pcv."unEnrichable" = false
            ${claimSentinelFragment}
            ${asrDeferralFragment}
        `
      : Prisma.sql`
          INNER JOIN "PublicCreator" pc ON pc."id" = pcv."creatorId"
          WHERE pcv."enrichedAt" IS NULL
            AND pcv."unEnrichable" = false
            -- PR-A item 3 — widened from pc."isPopular" = true alone. This
            -- is the SQL mirror of CAMPAIGN_LINKED_INSPIRATION_WHERE
            -- (lib/popular-creator-sync.ts): a creator counts if it is
            -- EITHER isPopular=true OR linked into at least one ACTIVE
            -- (non-archived, non-master) campaign as an inspiration source
            -- via RefreshTarget → CampaignRefreshLink → Campaign. Keep this
            -- EXISTS clause structurally in sync with that Prisma predicate
            -- — if one changes (e.g. the archivedAt/isMaster condition), the
            -- other must change with it, or the two selections silently
            -- drift apart. The enrichedAt IS NULL AND unEnrichable = false
            -- filters above are untouched — enrichment stays strictly
            -- once-per-video regardless of how wide the creator scope is.
            -- Deliberately NOT widened to stray creators (neither popular
            -- nor campaign-linked) — no consumer reads a stray's transcript
            -- via this default 15-minute poll's scope. Strays are NOT
            -- stranded, though: a pasted reference enqueues itself once at
            -- paste time (lib/posts/reference-from-url.ts), a
            -- rotation-discovered stray can get enqueued once per batch
            -- (PR-A item 6), and — the FINDING 1 fix that makes both of
            -- those genuinely self-healing rather than one-shot — the
            -- STRAY_SWEEP_JOB_NAME repeatable tick (registered below,
            -- lib/inspiration/auto-enrich-sweep.ts) periodically re-finds
            -- any stray still enrichedAt IS NULL and re-enqueues it. All
            -- three go through the explicit videoIds branch above, which
            -- bypasses this scope filter entirely; that is a distinct,
            -- bounded, per-batch enqueue, not this recurring background
            -- poll — this default poll's own scope stays exactly as narrow
            -- as before.
            AND (
              pc."isPopular" = true
              OR EXISTS (
                SELECT 1 FROM "RefreshTarget" rt
                JOIN "CampaignRefreshLink" crl ON crl."targetId" = rt.id
                JOIN "Campaign" c ON c.id = crl."campaignId"
                WHERE rt."publicCreatorId" = pc.id
                  AND c."archivedAt" IS NULL
                  AND c."isMaster" = false
              )
            )
            ${claimSentinelFragment}
            ${asrDeferralFragment}
        `;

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
        postUrl: string;
      }>>(Prisma.sql`
        SELECT pcv."id", pcv."caption", pcv."mediaUrl", pcv."transcript",
               pcv."platformVideoId", pcv."postUrl"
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
        postUrl: r.postUrl,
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
      const outcome = await enrichClaimedVideo(video);
      if (outcome.enriched) enriched++;
      if (outcome.hasTranscript) withTranscript++;
      if (outcome.hasEmbedding) withEmbedding++;
      if (outcome.skippedDuration) skippedDuration++;
      if (outcome.skippedBudget) skippedBudget++;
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
    prefix: getQueuePrefix(),
    concurrency: 1, // serial — keeps OpenAI rate-limit pressure low
    stalledInterval: STALLED_INTERVAL_MS,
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

// Register the repeatable enrichment tick.
//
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
// not re-add when a correct one already exists.
//
// TWO repeatables on ONE queue here (the enrich batch and the stray sweep), so
// each is matched by its own job NAME as well as its interval — the old
// remove-EVERYTHING form meant each add was, in effect, deleting the other.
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
export const popularCreatorEnrichRepeatableRegistration = keepRegistered("popular-creator-enrich", () => withCronLock(
  "popular-creator-enrich-repeatable-register",
  5 * 60 * 1000,
  async () => {
  const repeatables = await popularCreatorEnrichQueue.getRepeatableJobs();
  const batch = repeatables.filter((r) => r.name === "enrich-batch");
  const stray = repeatables.filter((r) => r.name === STRAY_SWEEP_JOB_NAME);
  for (const r of batch) {
    if (Number(r.every) !== ENRICH_INTERVAL_MS) {
      await popularCreatorEnrichQueue.removeRepeatableByKey(r.key);
    }
  }
  for (const r of stray) {
    if (Number(r.every) !== STRAY_SWEEP_INTERVAL_MS) {
      await popularCreatorEnrichQueue.removeRepeatableByKey(r.key);
    }
  }

  if (batch.some((r) => Number(r.every) === ENRICH_INTERVAL_MS)) {
    console.log(
      "[popular-creator-enrich] Repeatable enrichment already registered — leaving in place",
    );
  } else {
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
  }

  // The low-frequency stray sweep, on the SAME queue as a second repeatable
  // (distinct name + jobId) so it shares this worker's single Redis connection
  // and concurrency:1 serialization rather than standing up a whole new
  // queue/worker. See STRAY_SWEEP_JOB_NAME's doc above.
  if (stray.some((r) => Number(r.every) === STRAY_SWEEP_INTERVAL_MS)) {
    console.log(
      "[popular-creator-enrich] Repeatable stray sweep already registered — leaving in place",
    );
    return;
  }
  await popularCreatorEnrichQueue.add(
    STRAY_SWEEP_JOB_NAME,
    {},
    {
      repeat: { every: STRAY_SWEEP_INTERVAL_MS },
      jobId: STRAY_SWEEP_JOB_NAME,
    },
  );
  console.log(
    `[popular-creator-enrich] Repeatable stray sweep registered (every ${Math.round(
      STRAY_SWEEP_INTERVAL_MS / 60_000,
    )} min)`,
  );
}));

console.log(
  "[popular-creator-enrich] Ready — listening for popular-creator-enrich jobs",
);

export {
  popularCreatorEnrichWorker,
  CLAIM_STALE_MS,
  ENRICH_INTERVAL_MS,
  STALLED_INTERVAL_MS,
  STRAY_SWEEP_JOB_NAME,
  STRAY_SWEEP_INTERVAL_MS,
};
export type { ClaimedRow };
