/**
 * Automatic enrichment enqueue for `PublicCreatorVideo` — the phase-2 half of
 * the owner's two-phase requirement.
 *
 * > *"every time a video is scraped from any source it should be enriched; if
 * > it takes a while to enrich then scrape necessary things first for the user
 * > then queue an enrichment of the videos automatically"*
 *
 * Phase 1 (what the user sees) is written synchronously by the upsert itself
 * plus `lib/inspiration/fast-fields.ts`. Phase 2 is this: ONE fire-and-forget
 * Redis `add()` immediately after that write, so no admin ever presses a
 * button and no row waits on a poll it isn't even in scope for.
 *
 * ## No new queue, no worker change
 *
 * `popularCreatorEnrichQueue` already exists (`lib/queue.ts`) and its job
 * payload already has the exact hook this needs:
 * `PopularCreatorEnrichJobData.videoIds`. The worker's `videoIds` branch
 * (`worker/popular-creator-enrich.ts`) deliberately **bypasses the popularity
 * /campaign scope filter** that the recurring 15-minute poll applies — it
 * matches on `id = ANY(...)` and keeps only the `enrichedAt IS NULL AND
 * unEnrichable = false` + claim-sentinel + `asrDeferredUntil` guards. That is
 * precisely "from any source": a stray creator's video (a pasted reference,
 * say) is reachable through this branch — never through the recurring
 * poll's default (unscoped-id) query, which excludes strays on purpose.
 *
 * ## Cost
 *
 * This module adds **zero** provider calls. Enrichment is already strictly
 * once-per-video — the worker's claim query filters `enrichedAt IS NULL` — so
 * auto-enqueue removes *latency*, it does not add *calls*. What it changes is
 * WHEN the existing spend happens (sooner) and WHICH rows are reachable at all
 * (strays, previously never). The only genuinely metered step behind it is
 * Groq ASR, already capped at `ASR_DAILY_MINUTES_LIMIT` (500 min/day) by
 * `lib/inspiration/asr-budget.ts`, whose reserve→reconcile→refund meter and
 * `asrDeferredUntil` deferral this path reuses untouched. It does NOT resolve
 * TikTok media URLs, which would be one metered RapidAPI call per video.
 *
 * ## Failure semantics
 *
 * Never throws. A Redis outage must not turn a successful scrape — or a user's
 * successful "paste a reference link" — into an error, and must not hang it
 * either (see `AUTO_ENRICH_ENQUEUE_TIMEOUT_MS`). A `false` return is not worth
 * surfacing: the row is still `enrichedAt = null`, so it stays reachable —
 * it does NOT strand.
 *
 * FINDING 1 (post-#1103 repair) — the corrected version of the claim above.
 * This module fires this enqueue AT MOST ONCE per write (create-branch only,
 * best-effort, <=`AUTO_ENRICH_ENQUEUE_TIMEOUT_MS`). Before the fix below, the
 * comment here asserted a safety net for a lost enqueue that provably did NOT
 * exist for the population this module exists to serve: an `isPopular`/
 * campaign-linked row genuinely does get picked up by "the recurring poll"
 * (its default, unscoped-id branch matches it), but a STRAY row — a pasted
 * reference's synthetic never-popular creator, or any other creator that is
 * neither popular nor campaign-linked — matches NEITHER that poll's scope
 * NOR (on a re-paste) `resolvePublicCreatorVideoFromUrl`'s own early-return
 * on `findExistingReference`. And "`scripts/backfill-auto-enrich.ts` picks it
 * up" was equally false: that script is registered in no worker, cron, or
 * queue — it does nothing unless a human runs it.
 *
 * The actual, now-true safety net for a lost enqueue:
 *   - popular / campaign-linked row → the recurring 15-minute poll
 *     (`worker/popular-creator-enrich.ts`'s default, unscoped-id branch).
 *   - EVERY OTHER row (stray creators — pasted references chief among them)
 *     → the low-frequency repeatable stray sweep
 *     (`lib/inspiration/auto-enrich-sweep.ts`, registered as
 *     `STRAY_SWEEP_JOB_NAME` in `worker/popular-creator-enrich.ts`), which
 *     re-finds any row still `enrichedAt IS NULL` and re-enqueues it through
 *     this SAME `videoIds` branch, on its own, without a human.
 * `scripts/backfill-auto-enrich.ts` still exists for manual/ops use (e.g. an
 * immediate bounded catch-up), but it is no longer load-bearing for
 * correctness — the sweep is.
 */
import { popularCreatorEnrichQueue } from "@/lib/queue";
import {
  planAutoEnrich,
  raceEnqueue,
  type AutoEnrichDecision,
  type AutoEnrichPlanInput,
} from "@/lib/inspiration/auto-enrich-policy";

/** What happened, for the caller's log line and for tests. */
export interface AutoEnrichResult {
  /** True only when Redis accepted the job. */
  enqueued: boolean;
  /** The decision the pure policy layer reached. */
  decision: AutoEnrichDecision;
  /** Set when the decision was "enqueue" but Redis said no (or timed out). */
  enqueueError?: string;
}

export interface EnqueueAutoEnrichInput extends AutoEnrichPlanInput {
  /** BullMQ job NAME (not the id) — shows up in the Bull board. */
  jobName: string;
  /** Prefix for the console line, e.g. `[PublicCreator Refresh]`. */
  logPrefix: string;
}

/**
 * Enqueue phase-2 enrichment for freshly-written `PublicCreatorVideo` rows.
 *
 * Idempotent: the jobId is `<prefix>-<UTC date>-<sha256(sorted ids)[0:12]>`, so
 * re-running the same producer over the same rows on the same day collapses
 * into exactly one job, while a genuinely different batch (or the same batch
 * tomorrow, after an ASR budget reset) gets a fresh key. See
 * `auto-enrich-policy.ts` "Rule 3" for why a static jobId would wedge this
 * permanently.
 *
 * Platform-gated: a row whose platform has no scraper/enricher (YouTube,
 * Facebook) is never queued — see "Rule 1".
 */
export async function enqueueAutoEnrich(
  input: EnqueueAutoEnrichInput,
): Promise<AutoEnrichResult> {
  const decision = planAutoEnrich(input);

  if (!decision.enqueue) {
    if (decision.reason === "platform-not-enrichable") {
      // Deliberately a log, not an alert: this is the DESIGNED outcome for a
      // no-scraper platform, not a fault. Alerting here would file thousands
      // of rows for a condition nobody can act on.
      console.log(
        `${input.logPrefix} Skipping enrichment enqueue — ${decision.platform} has no scraper/enricher (${input.videoIds.length} row(s))`,
      );
    }
    return { enqueued: false, decision };
  }

  let enqueueError: string | undefined;
  const enqueued = await raceEnqueue(
    () =>
      popularCreatorEnrichQueue.add(
        input.jobName,
        { videoIds: decision.videoIds },
        { jobId: decision.jobId },
      ),
    (err) => {
      enqueueError = err instanceof Error ? err.message : String(err);
      console.warn(
        `${input.logPrefix} Failed to enqueue enrichment for ${decision.videoIds.length} video(s) (job ${decision.jobId}): ${enqueueError} — they stay enrichedAt=null and will be picked up later`,
      );
    },
  );

  if (!enqueued && !enqueueError) {
    enqueueError = "enqueue timed out (Redis unreachable?)";
    console.warn(
      `${input.logPrefix} Enrichment enqueue timed out for ${decision.videoIds.length} video(s) (job ${decision.jobId}) — they stay enrichedAt=null and will be picked up later`,
    );
  }

  return { enqueued, decision, ...(enqueueError ? { enqueueError } : {}) };
}
