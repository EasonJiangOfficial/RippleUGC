import { Queue } from "bullmq";
import { prisma } from "@/lib/prisma";
import { warmupReminderAccounts, warmupReminderSelect } from "@/lib/posts/warmup-reminder-eligibility";
import { createHash } from "crypto";
import { createId } from "@paralleldrive/cuid2";
import {
  MIRROR_FAILURE_COOLDOWN_MS,
  type VideoMirrorSource,
} from "@/lib/inspiration/video-mirror";
import type { AskRetrievalContext } from "@/lib/inspiration/ask";
import type { ReferenceVideoType } from "@prisma/client";
import { getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { failFastQueue } from "@/lib/redis-fail-fast";

export const postQueue = new Queue("publish-post", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 10_000, // 10s → 20s → 40s
    },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
});

export interface PublishJobData {
  scheduledPostId: string;
  /**
   * When set, this is a SINGLE-TARGET RETRY job (the "Post again" button / the
   * email retry link), not a full scheduled publish. The worker routes it to
   * `retryPublishTarget(scheduledPostId, retryTargetId)` instead of the
   * publish-all-targets loop, so the slow PFM publish + poll runs in the
   * long-running worker (no Vercel 300s cap) rather than inline in the request.
   * retryPublishTarget's atomic FAILED→PUBLISHING claim makes a re-enqueue /
   * double-click / BullMQ retry unable to double-post.
   */
  retryTargetId?: string;
}

/**
 * Enqueue a single-target retry to the publish worker and return immediately.
 * No jobId dedup is needed — the rate limit bounds spam and the atomic
 * FAILED→PUBLISHING claim in retryPublishTarget makes a duplicate enqueue a
 * no-op (the loser's claim returns count 0). Kept off the default 3-attempt
 * backoff: a handled failure is recorded by retryPublishTarget and the job
 * completes; we don't want BullMQ silently re-running a publish.
 */
export async function enqueueRetryTarget(
  scheduledPostId: string,
  retryTargetId: string,
): Promise<void> {
  await postQueue.add(
    "publish-post",
    { scheduledPostId, retryTargetId },
    { attempts: 1 },
  );
}

/**
 * TOMBSTONE (2026-08-08) — THE ENGAGEMENT QUEUE LIVED HERE.
 *
 * `engagementQueue` (BullMQ "engagement-session") carried the browser-bot's
 * like/follow/comment sessions. Its producer (POST /api/accounts/[id]/engagement)
 * and consumer (the engagement-session Worker + the Patchright engine) went in
 * the 2026-07-12 Tier B strip; the Queue instance survived only so
 * `app/api/posts/[id]/route.ts` could do a defensive `getJob(...)` on
 * cancel/reschedule. That call site is gone too, so the queue is gone.
 *
 * The `EngagementSession` TABLE is deliberately still in the schema — it holds
 * historical bot rows that were NOT verified empty in production, and it is not
 * one of the four warmup models this deletion dropped.
 */

// ─── Video matching queue ───────────────────────────────────────────────────

export const matchQueue = new Queue("match-videos", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 100 },
  },
});

export interface MatchJobData {
  userId: string;
  force?: boolean; // re-hash even if hash exists
  /** Planner path only: how many recovery/stale follow-ups led here (lib/matching/run-user-matching.ts stops at 3). */
  followUpAttempt?: number;
}

/**
 * Build a per-user match job id that collapses a burst of triggers into one
 * job WITHOUT permanently blocking later triggers.
 *
 * BullMQ treats `add()` with an existing jobId as a no-op — and a completed
 * job stays in the `removeOnComplete` retention set (50 jobs) long after it
 * ran. A purely static `match-user-${userId}` id therefore silently drops
 * every later trigger for that user until 50 newer match jobs evict the
 * stale completed row (audit codex review). Appending a coarse 60-second
 * time bucket keeps burst-dedup (multiple webhooks within the same minute
 * collapse) while guaranteeing a trigger that arrives after the previous
 * job finished still enqueues.
 */
export function matchJobId(userId: string): string {
  const bucket = Math.floor(Date.now() / 60_000);
  return `match-user-${userId}-${bucket}`;
}

/**
 * TOMBSTONE (2026-08-08) — THE WARMUP QUEUE LIVED HERE AND IS GONE FOR GOOD.
 *
 * `warmupQueue` (BullMQ "warmup-session"), `WarmupJobData` and `cancelWarmupJobs`
 * fed the automated browser-bot warmup: the publish worker enqueued
 * `warmup-pre-<postId>-<accountId>` / `warmup-post-…` jobs around each publish,
 * and cancel/reschedule removed them. The bot ENGINE went in the 2026-07-12 Tier
 * B strip; the queue, its job type and the cancel helper went on 2026-08-08 with
 * the rest of the in-app warmup product (zero rows, zero users — see the
 * tombstone in lib/posts/warmup-gate.ts).
 *
 * "Warmup" now means the PARTNER'S PHONE FARM: external fulfilment, no in-app
 * jobs, billed with the post on the premium rail. Do not re-add a queue for it.
 */

// ─── Post warm-up reminder queue ────────────────────────────────────────────
// A delayed job fired ~5 minutes before a scheduled post goes live. The worker
// emails the post owner telling them to warm up (open + scroll) the accounts
// the post will publish to, so the post lands more naturally. Modeled on the
// warmup queue; the deterministic jobId `reminder-<postId>` lets reschedule /
// cancel / delete find and remove it (see cancelPostReminderJob).

/**
 * How far before go-live the reminder fires. Set to 7 min (not 5) so the
 * EmailOutbox drain lag — the reminder worker writes to the outbox, which a
 * separate worker flushes on a ~60s tick, on top of BullMQ delayed-job pickup —
 * doesn't eat into the heads-up window. 7 min leaves a real ~6 min buffer.
 */
export const POST_REMINDER_LEAD_MS = 7 * 60 * 1000;

export const postReminderQueue = new Queue("post-reminder", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 30_000 },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 500 },
  },
});

export interface PostReminderJobData {
  scheduledPostId: string;
}

/** Deterministic jobId so reschedule/cancel/delete can target the reminder. */
export function postReminderJobId(postId: string): string {
  return `reminder-${postId}`;
}

/**
 * Cancel the queued warm-up reminder for a post. Safe to call even if no
 * reminder was ever queued (e.g. the post was <5 min out at creation, or the
 * job already ran) — "job not found" is swallowed.
 */
export async function cancelPostReminderJob(postId: string): Promise<void> {
  try {
    const job = await postReminderQueue.getJob(postReminderJobId(postId));
    if (job) await job.remove();
  } catch {
    // Job not found or already completed — not an error condition.
  }
}

/**
 * Schedule the warm-up reminder for a post, or no-op if it's too soon.
 *
 * Fires POST_REMINDER_LEAD_MS before `scheduledAt`. No-ops when the post is
 * already inside the lead window (a reminder would fire immediately / after
 * publish, which is pointless). BullMQ treats a duplicate jobId as a no-op, so
 * callers that re-run for an existing post (reschedule) must
 * cancelPostReminderJob() first, then call this.
 */
export async function enqueuePostReminder(
  postId: string,
  scheduledAt: Date,
  now: number = Date.now(),
): Promise<void> {
  const delayMs = scheduledAt.getTime() - now - POST_REMINDER_LEAD_MS;
  if (delayMs <= 0) return;
  const post = await prisma.scheduledPost.findUnique({ where: { id: postId }, select: warmupReminderSelect });
  if (warmupReminderAccounts(post).length === 0) return;
  await postReminderQueue.add(
    "post-reminder",
    { scheduledPostId: postId } satisfies PostReminderJobData,
    { delay: delayMs, jobId: postReminderJobId(postId) },
  );
}


// ─── Stripe Connect payout queue ────────────────────────────────────────────

export type StripeConnectPayoutJobData =
  | { kind: "fund"; payCycleId?: string; payCycleFundingId?: string }
  | { kind: "reconcile-funding" }
  | { kind: "strand-recovery" }
  | { kind: "transfer" }
  | { kind: "track-payouts" };

export const stripeConnectPayoutQueue = new Queue("stripe-connect-payouts", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 60_000,
    },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 1_000 },
  },
});

// ─── Wise batch-payout queue ────────────────────────────────────────────────
// Automatic batch payout when a WISE-routed pay cycle closes: one `batch` job per
// cycle (jobId `wise-batch-<payCycleId>` dedups a double-close), plus hourly
// `track-payouts` (reconcile stale SENT rows) and `strand-recovery` (alert on a
// CLOSED WISE cycle whose rows never got claimed) observer ticks — mirrors the
// stripe-connect-payouts queue shape.
export const wiseBatchPayoutQueue = new Queue("wise-batch-payouts", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 60_000,
    },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 1_000 },
  },
});

// ─── Scrape queue (runs on Railway worker to avoid Vercel IP blocks) ────────

export const scrapeQueue = new Queue("scrape-creator", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface ScrapeJobData {
  creatorId: string;
}

// ─── Transcribe queue (runs on the Railway scrape worker — has yt-dlp) ──────
// On-demand Whisper transcription of a reference video — PublicCreatorVideo
// (per-creator scraped video) OR TrendVideo (niche-wide discovered corpus);
// see ReferenceVideoType. The Next.js route (POST /api/transcribe) handles
// the inline fast path (a working mediaUrl that downloads on Vercel) and
// otherwise enqueues here so the heavy resolve(yt-dlp) → download → Groq path
// runs on the worker that installs the yt-dlp binary (worker/scrape.ts). The
// jobId is deterministic (`transcribe-<videoId>`, namespaced per type — see
// transcribeJobId) so repeated polls from the client never pile up: BullMQ
// treats add() with an existing jobId as a no-op. removeOnComplete is kept
// small but non-zero so a just-finished job's row is briefly retained — the
// client's NEXT poll reads the cached transcript from the DB (200), not from
// BullMQ, so retention size doesn't gate re-enqueue correctness.

export const transcribeQueue = new Queue("transcribe-video", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface TranscribeJobData {
  videoId: string;
  /**
   * Optional — absent on jobs enqueued by pre-deploy code (in-flight across
   * this change landing) and on any caller that omits it. The worker treats a
   * missing value as PUBLIC_CREATOR_VIDEO (transcribeFromMedia's own
   * back-compat default in lib/transcription.ts), so an old in-flight job
   * keeps transcribing correctly instead of throwing on an undefined type.
   */
  referenceType?: ReferenceVideoType;
  /**
   * Optional: a direct media URL the route already resolved (and paid for)
   * before handing an oversize video to the worker. The worker tries it
   * first and falls through to its normal rungs if it has expired. Absent on
   * every other enqueue, so their payload is byte-identical to before.
   */
  hintMediaUrl?: string;
}

/**
 * Deterministic jobId so re-enqueues (client polling) dedup to one job.
 *
 * Emits the EXACT legacy `transcribe-<videoId>` shape when `referenceType` is
 * PUBLIC_CREATOR_VIDEO or omitted — preserving that shape keeps de-dup
 * working against jobs already sitting in Redis across this deploy. A
 * TREND_VIDEO job instead gets a namespaced `transcribe-TREND_VIDEO-<videoId>`
 * id: cuids aren't scoped per table, so an un-namespaced id could collide
 * across a TrendVideo and a PublicCreatorVideo row that happen to share a
 * cuid, pinning one table's video to the other's job.
 */
export function transcribeJobId(
  videoId: string,
  referenceType?: ReferenceVideoType,
): string {
  if (referenceType === "TREND_VIDEO") {
    return `transcribe-TREND_VIDEO-${videoId}`;
  }
  return `transcribe-${videoId}`;
}

/**
 * Enqueue an idempotent transcription job for a reference video
 * (PublicCreatorVideo when `referenceType` is omitted/PUBLIC_CREATOR_VIDEO,
 * TrendVideo when it's TREND_VIDEO — see TranscribeJobData).
 *
 * The deterministic jobId means a client polling POST /api/transcribe every
 * 5s re-enqueues the SAME job id on each call — BullMQ no-ops the duplicate,
 * so the job runs exactly once until it completes/fails out of retention.
 */
export async function enqueueTranscription(
  videoId: string,
  referenceType?: ReferenceVideoType,
  { hintMediaUrl }: { hintMediaUrl?: string } = {},
): Promise<void> {
  // ⛳ NOT a bare `add()` — see `addWithoutCorpse`. `attempts: 2` +
  // `removeOnFail: { count: 200 }` means a job that exhausts its retries (a
  // Groq 500, a yt-dlp resolve failure) is RETAINED under this static id, and
  // every later POST /api/transcribe then returned success while enqueuing
  // nothing at all — until 200 newer failures happened to evict it. Only
  // `failed` counts as a corpse here: a just-completed job is retained on
  // purpose so the client's next poll can read the cached transcript.
  await addWithoutCorpse(
    transcribeQueue,
    "transcribe-video",
    // The jobId stays deterministic: the hint never changes which job it is.
    { videoId, referenceType, hintMediaUrl } satisfies TranscribeJobData,
    { jobId: transcribeJobId(videoId, referenceType) },
    ["failed"],
  );
}

// ─── Example-video queue (lightweight single-video metadata fetch) ──────────
// Runs on the Railway worker — fetches one trending-format example video's
// metadata + thumbnail from a pasted post URL. Separate from scrapeQueue:
// no full-profile scrape, just oEmbed → yt-dlp for a single video.

export const exampleVideoQueue = new Queue("fetch-example-video", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface ExampleVideoJobData {
  exampleVideoId: string;
}

// ─── Trend ingestion queue (Inspiration Creators v2) ───────────────────────
// Continuous niche-wide UGC scraping. A repeatable job fans out one
// trend-ingest job per Niche; the worker scrapes trending TikTok + Instagram
// videos and upserts TrendVideo rows + appends a TrendVideoMetric sample.
// Runs on the Railway worker to avoid Vercel IP blocks.

export const trendIngestQueue = new Queue("trend-ingest", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 30_000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface TrendIngestJobData {
  /** Niche to ingest. Omitted on the repeatable "fan-out" tick job. */
  nicheId?: string;
  /** Marks the repeatable scheduler tick that fans out per-niche jobs. */
  fanout?: boolean;
}

// ─── Trend enrichment queue (Inspiration Creators v2) ───────────────────────
// A repeatable job claims a batch of un-enriched TrendVideos and runs the
// transcribe → hook → classify → embed pipeline. Separate from ingestion so
// scraping never blocks on slow OpenAI calls.

export const trendEnrichQueue = new Queue("trend-enrich", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 1, // enrichment is best-effort — no retry storms on missing media
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface TrendEnrichJobData {
  /** Max videos to enrich in this batch. Defaults applied in the worker. */
  batchSize?: number;
}

// ─── Popular-creator enrichment queue (research-agent overhaul Phase 2.3) ───
// Mirrors trendEnrichQueue but operates on PublicCreatorVideo rows whose
// creator is flagged isPopular. A repeatable job claims batches of
// un-enriched rows (enrichedAt IS NULL) and flows them through the same
// transcribe → hook → classify → embed pipeline as TrendVideo. Cost-guarded:
// videos > 180s skip transcription; a daily ASR-minutes budget caps
// total ASR spend.

export const popularCreatorEnrichQueue = new Queue("popular-creator-enrich", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 1, // enrichment is best-effort — no retry storms on missing media
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface PopularCreatorEnrichJobData {
  /** Max videos to enrich in this batch. Defaults applied in the worker. */
  batchSize?: number;
  /** Optional specific PublicCreatorVideo IDs (used by the backfill script). */
  videoIds?: string[];
}

// ─── Popular-creator daily sync queue (incremental scrape worker) ───────────
// A BullMQ daily worker pulls each PublicCreator(isPopular=true)'s latest
// videos via the existing scrape helpers, upserts via the unique constraint
// (creatorId, platformVideoId), and enqueues only newly-inserted rows into
// popularCreatorEnrichQueue for same-day ASR/OpenAI enrichment.
//
// Why a separate queue from scrapeQueue: scrapeQueue's PATCH-triggered
// refreshPublicCreator runs the full IG fallback chain (web → RapidAPI →
// Graph API) which burns extra requests. The daily sync uses one direct
// RapidAPI/yt-dlp call per creator with a 2-second pace, keeping the daily
// run cheap and well under platform rate limits.

export const popularCreatorDailySyncQueue = new Queue(
  "popular-creator-daily-sync",
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    defaultJobOptions: {
      // Best-effort daily run — retries would amplify cost without helping
      // (the next day's tick already re-syncs everyone via the overlap
      // window). One attempt is plenty.
      attempts: 1,
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 100 },
    },
  },
);

export interface PopularCreatorDailySyncJobData {
  /** Optional single creator id — used by the admin one-shot endpoint. */
  creatorId?: string;
}

// ─── Popular-creator metric refresh queue (post-mortem #4 codex revision) ───
// Tiered, capped refresh worker that keeps per-video view/like/comment counts
// current on the PublicCreatorVideo corpus WITHOUT the brute-force 90-day
// full-scan path (which would burn ~80k API calls/day on our corpus).
//
// Tiers:
//   tier 1 (daily)        — videos posted in the last 14 days
//   tier 2 (every 3 days) — videos posted in the last 30 days
//   tier 3 (every 7 days) — videos posted in the last 90 days
//
// Each tick picks rows where `lastMetricSyncAt < now() - tierInterval` ORDER
// BY `lastMetricSyncAt ASC`, capped at METRIC_REFRESH_DAILY_CAP (default 1000)
// per run. 500 ms pacing between videos keeps platform rate limits happy.
//
// Triggered by a 06:00 UTC cron in worker/index.ts.

export const popularCreatorMetricRefreshQueue = new Queue(
  "popular-creator-metric-refresh",
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    defaultJobOptions: {
      // Best-effort daily run — retries amplify cost without helping (the
      // next tier tick re-picks any missed videos by lastMetricSyncAt ASC).
      attempts: 1,
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 100 },
    },
  },
);

export interface PopularCreatorMetricRefreshJobData {
  /** Optional cap override — defaults to METRIC_REFRESH_DAILY_CAP env var. */
  dailyCap?: number;
}

// ─── Format discovery queue (research-agent overhaul Phase 3) ───────────────
// A daily repeatable job clusters enriched videos across TrendVideo +
// PublicCreatorVideo by embedding cosine similarity. Clusters that pass
// quality + three-layer dedup checks become auto-published TrendingFormats
// (autoGenerated=true). Admin can also trigger a one-shot run via
// /api/admin/inspiration/discover-formats. Runs on the Railway worker.

export const formatDiscoveryQueue = new Queue("format-discover", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 1, // best-effort — daily cadence means a missed tick is fine
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 100 },
  },
});

export interface FormatDiscoveryJobData {
  /**
   * Optional override on the daily auto-publish cap. Falls back to
   * FORMAT_DISCOVERY_DAILY_MAX (default 5). Hard upper-bound clamped in
   * the worker so a misconfigured trigger can't auto-publish hundreds.
   */
  maxAutoPublished?: number;
}

// ─── Inspiration Ask queue (Inspiration Creators v2) ────────────────────────
// Pasted-link transcription needs yt-dlp, which cannot run in a Vercel
// serverless function, so the Ask RAG chat is async. POST /api/inspiration/ask
// does the pgvector retrieval, creates a pending TrendAskQuery row, and
// enqueues a job here. The Railway worker (worker/inspiration-ask.ts) calls
// OpenAI Responses (`gpt-5.6-luna` @ `reasoning: { effort: "max" }` as of
// 2026-07-31, optional `web_search` on the generative tier) and writes the
// answer back.

export const inspirationAskQueue = new Queue("inspiration-ask", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 15_000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 200 },
  },
});

export interface InspirationAskJobData {
  /** The TrendAskQuery row to write the answer back to. */
  askQueryId: string;
  /** The user's research question. */
  question: string;
  /**
   * Retrieved grounding context (top-K videos) — built by the API route.
   *
   * `context.widened` (lib/inspiration/ask.ts#AskRetrievalContext) is part of
   * this payload's contract and NOT a detail the worker may ignore: it is TRUE
   * when retrieval padded — a keyword miss that re-ran without its token
   * predicates, a pgvector set entirely below the similarity floor, or a result
   * set hanging on one low-signal caption word. Because retrieval widens rather
   * than returning empty, `context.videoBlocks.length > 0` alone no longer
   * means the corpus answered, so the worker's `hasCorpusContext` input to
   * `classifyAskModelTier` must be
   * `context.videoBlocks.length > 0 && !context.widened` — otherwise padded
   * citations keep cancelling the web grant on questions the corpus genuinely
   * cannot answer. It rides INSIDE `context` (not as a sibling field) so the
   * flag can never drift from the citations it describes; a job enqueued before
   * this shipped carries `undefined`, which is falsy and reads as the
   * pre-change behaviour.
   */
  context: AskRetrievalContext;
  /**
   * TikTok/Instagram/YouTube links detected in the question (capped to
   * lib/inspiration/ask-links.ts#MAX_ASK_VIDEO_LINKS by the route). Fetched
   * + transcribed on the worker (needs yt-dlp) and injected as first-class
   * context alongside the corpus. Undefined/empty when none were found.
   */
  videoUrls?: string[];
  /**
   * Count of additional valid video links found beyond the cap — surfaced as
   * a note in the final answer; those links themselves are never processed.
   */
  excessVideoLinkCount?: number;
  /**
   * True when the route's retrieval found nothing (no corpus hits AND no
   * pasted video links). The job is still enqueued (owner directive: never
   * refuse just because the internal index is empty) — this flag tells the
   * worker to thread `ASK_EMPTY_CORPUS_NOTE` (lib/inspiration/ask.ts) into the
   * prompt and force the generative (web-capable) tier via
   * `classifyAskModelTier`'s `emptyCorpus` option, so the agent answers from
   * trained knowledge + web research instead of a canned refusal.
   * Undefined/false in the normal (non-empty-corpus) case.
   */
  corpusEmpty?: boolean;
  /**
   * True when the route DELIBERATELY SKIPPED retrieval because the question is
   * about the pasted links and nothing else — see `referencesSpecificVideos`
   * (lib/agent/ripple-agent-route.ts).
   *
   * ⚠️ NOT the same as `corpusEmpty`, and the two can never both be true.
   * `corpusEmpty` means retrieval RAN and found nothing, so the worker should
   * reach for the web. `linkOnly` means retrieval was never asked for, because
   * the transcripts behind `videoUrls` are the complete evidence — reaching for
   * the web there would re-introduce exactly the unrelated grounding this flag
   * exists to remove. It tells the worker two things: thread
   * `ASK_LINK_ONLY_NOTE` (lib/inspiration/ask.ts) into the prompt instead, and
   * WRITE CITATIONS for the resolved links back onto the row — the one case
   * where the worker owns that column, because a pasted video is not resolved
   * to a row until the worker has run.
   *
   * Undefined on every job enqueued before this shipped, which reads as the
   * previous always-retrieve behaviour.
   */
  linkOnly?: boolean;
  /**
   * ⛳ MAY THE AGENT OFFER TO ADD PLANNER ROWS FOR THIS ASK?
   *
   * Set by `POST /api/inspiration/ask` from its own `fullAgent` flag — so this
   * carries the SERVER'S OWN tier split onto the queue rather than asking the
   * worker to re-decide entitlement from a userId.
   *
   * ⚠️ CORRECTED 2026-08-29. This said the route is *"guarded by
   * `requireMaxUser()`"*, that the flag is `isMax`, and that *"there is no
   * PRO/LITE tiering on main and `lib/plan-entitlement.ts` does not exist
   * here"*. ALL THREE ARE FALSE. `requireMaxUser` is a tombstone with zero
   * non-test callers; `lib/plan-entitlement.ts` is a real module; and `LITE`
   * is in the `Plan` enum (prisma/schema.prisma).
   *
   * What the route really does: ADMIT on `requireSoftwareFeatureUser()`
   * (LITE / PRO / MAX / ADMIN), then set this from
   * `fullAgent = isProTierFeatureEligible(user)` — PRO / MAX / ADMIN, and NOT
   * a trial-funded account, because the trial's entitlement is auto-posting /
   * auto-warmup / auto-editing only (owner, 2026-08-14). A paying LITE
   * subscriber is admitted to research but gets no proposals and a citation
   * cap. `rippleAgentAccess` (lib/agent/ripple-agent-route.ts) mirrors the
   * SAME two predicates on the client, via `proFeaturesAvailable` /
   * `softwareFeaturesAvailable` on the `/api/user/plan` payload.
   *
   * Undefined on every job enqueued before this shipped, which is falsy and
   * reads as "no propose tool" — the safe direction. The worker additionally
   * requires something proposable to exist; see `propose` in
   * worker/inspiration-ask.ts.
   */
  canPropose?: boolean;
}

// ─── Media-URL backfill queue (post-mortem #2) ──────────────────────────────
// Re-scrapes PublicCreatorVideo / TrendVideo rows with `mediaUrl IS NULL` and
// either fixes the mediaUrl or marks the row `unEnrichable = true` with an
// auditable reason. Triggered manually from the admin UI; not repeatable —
// each invocation processes a bounded batch (default 50 rows) so an
// accidental double-click doesn't slam the scrape APIs.

export const mediaUrlBackfillQueue = new Queue("media-url-backfill", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // Best-effort, idempotent — the next run picks up anything we missed.
    attempts: 1,
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 50 },
  },
});

export interface MediaUrlBackfillJobData {
  /** Cap on rows processed per run. Default 50. */
  limit?: number;
  /** Restrict to one platform. Omitted → process both. */
  platform?: "INSTAGRAM" | "TIKTOK";
  /** Which table to backfill. Defaults to "PublicCreatorVideo". */
  table?: "PublicCreatorVideo" | "TrendVideo";
  /** Dry-run mode — log decisions but don't write. */
  dryRun?: boolean;
}

// ─── Inspiration video mirror queue (lazy play-triggered byte mirror) ───────
// The play route (app/api/inspiration/video/[id]/play/route.ts) resolves a live
// Instagram CDN URL, serves playback immediately, and enqueues ONE job here to
// copy the bytes into S3 in the background. Every later play of that video is
// then served from S3 with zero RapidAPI cost and no expiry. Runs on the
// Railway worker for the same reason scrapeQueue does: Instagram CDN fetches
// from Vercel IPs get blocked, and a 100 MB download has no business inside a
// serverless request. See lib/inspiration/video-mirror.ts for the full design.

export const videoMirrorQueue = new Queue("inspiration-video-mirror", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // Two attempts, for two different reasons depending on `strategy`:
    //
    //   - "direct-fetch" (Instagram): the payload carries a signed CDN URL
    //     that is alive right now, so a retry is only worth it for a transient
    //     network/S3 blip — and a slow backoff would just let the URL expire.
    //     More attempts would burn bandwidth re-downloading a URL already gone.
    //   - "yt-dlp" (TikTok): the payload carries a PAGE url, which never
    //     expires, so expiry is not the limiter here. Two stays because the
    //     RapidAPI flakiness this queue used to absorb with a long backoff is
    //     now absorbed IN-PROCESS instead — see
    //     lib/inspiration/video-mirror.ts#TIKTOK_RESOLVE_ATTEMPTS, which makes
    //     five resolve calls inside ONE job attempt. What is left for this
    //     retry to cover is a genuinely different failure (a CDN blip on the
    //     byte download, an S3 hiccup), not a 204 from the resolve endpoint.
    //     The real retry governor for a doomed post is still the row's 24h
    //     `videoMirrorAttemptedAt` cooldown
    //     (lib/inspiration/video-mirror.ts#MIRROR_FAILURE_COOLDOWN_MS), which
    //     re-opens the job on a later play — not this attempt count.
    //
    // WHY 5 s AND NOT 10 s. The old 10 s existed to space out RapidAPI resolve
    // retries, and it was the single largest block of dead air on a first
    // TikTok play: production timings (2026-07-26, complete BullMQ history)
    // showed 15 of 22 TikTok jobs retrying, with enqueue→last-attempt-start of
    // 10.6–13.7 s — i.e. ~10 s during which NOTHING ran while the user watched
    // "Preparing this video…". That spacing job moved in-process, so this
    // backoff only needs to outlast a transient network/S3 blip. 5 s is also
    // strictly better for the Instagram "direct-fetch" case, whose payload is a
    // signed CDN URL actively expiring while we wait.
    //
    // `removeOnFail` RETAINS an exhausted job's key, which is why the jobId is
    // bucketed by that same cooldown — see `videoMirrorJobId` below. Re-adding
    // a retained jobId is a silent no-op in bullmq, so a static id would make
    // the cooldown above unreachable.
    attempts: 2,
    backoff: { type: "fixed", delay: 5_000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
});

/**
 * One mirror job. Carries a STRATEGY because the two platforms hand the
 * worker a different kind of url:
 *
 *   - **Instagram** (`direct-fetch`) hands over a CDN URL the route just
 *     resolved and verified as alive; the worker simply GETs it.
 *   - **TikTok** (`yt-dlp` — the wire value is a legacy name kept for
 *     backward compatibility with in-flight jobs; nothing downstream spawns
 *     yt-dlp any more) hands over the post PAGE url instead. The worker
 *     resolves a directly-fetchable CDN url via tiktok-api23's RapidAPI
 *     `/api/download/video` endpoint (no proxy, no subprocess — see
 *     lib/inspiration/video-mirror.ts#mirrorTikTokVideoToStorage), then GETs
 *     it exactly like the Instagram path above.
 *
 * `strategy` is OPTIONAL and absence means `"direct-fetch"`. That is not
 * cosmetic: jobs enqueued before this field existed are still sitting in Redis,
 * and they must keep running the Instagram path unchanged.
 */
export interface VideoMirrorJobData {
  /** Row id in the table named by `source`. */
  readonly videoId: string;
  /**
   * The table `videoId` lives in. `PLATFORM_POST` (a member's own post, the
   * coach slideout) rides both queues: the live one on a coach's click, the
   * warm one from the `member-video-warm` cron (owner 2026-11-04).
   */
  readonly source: VideoMirrorSource;
  /**
   * Which tiktok-api23 daily-budget tier this job's resolve spends against.
   *
   * ABSENT MEANS `"interactive"`, matching `resolveTikTokPlayableUrl`'s own
   * parameter default — so every in-flight job already in Redis, and every
   * live play, behaves exactly as it did before this field existed.
   *
   * This field exists because its absence was a real, silent defect: before
   * it, `mirrorTikTokVideoToStorage` called `resolve(pageUrl, apiKey)` with no
   * tier at all, so EVERY mirror job — including any speculative/backfill work
   * routed through this queue — landed on the INTERACTIVE ceiling (6,000/day)
   * and was invisible to the bulk reserve. A warm pass on that path would have
   * eaten the exact top-1,200-calls/day reserve that exists to protect
   * user-facing scraping, and nothing at the enqueue site would have shown it.
   * Warm work now passes `"warm"` (blocked at 45% of the daily limit, see
   * lib/scrape/tiktok-api23-budget.ts), leaving bulk discovery and interactive
   * plays untouched.
   */
  readonly tier?: "interactive" | "bulk" | "warm";
  /**
   * True when this job is SPECULATIVE — enqueued at ingest, by the backfill
   * script, or by the member-video warm cron, for a video nobody has asked to
   * watch yet.
   *
   * The only thing it changes downstream is which cooldown column a FAILURE
   * stamps (see lib/inspiration/video-mirror.ts#runVideoMirrorJob and
   * PublicCreatorVideo.videoMirrorWarmAttemptedAt); for PLATFORM_POST, which
   * has no warm column, a warm failure stamps NOTHING. That single bit is what
   * keeps a warm failure from converting a merely-cold row into a 24h dead end
   * for a real user. Absent === false === a live, user-triggered mirror.
   */
  readonly warm?: boolean;
  /**
   * Set only by the member-video warm cron: the token (`p:<uuid>`) this job's
   * claim holds. When the job fails, the warm worker turns that claim into
   * "failed", atomically and only while the claim still holds this token
   * (lib/inspiration/member-video-warm.ts#runWarmVideoMirrorJobSettled), so a
   * sibling copy is tried next. Nothing is ever refunded.
   */
  readonly memberWarmToken?: string;
  /**
   * Set only by the member-video warm cron: the failed-mark TTL the TICK
   * computed (max(7 days, its backfill window)), so the mark is right even
   * when the consuming worker's env differs. Older jobs fall back to the env.
   */
  readonly memberWarmFailedTtlSec?: number;
  /**
   * Direct CDN URL (Instagram). Present iff strategy is "direct-fetch".
   *
   * The URL the route JUST resolved and verified as alive. Passed in
   * deliberately so the worker never has to re-resolve — a re-resolve would
   * mean a second paid RapidAPI single-post scrape and would defeat the whole
   * point of mirroring. Re-validated against the host allowlist worker-side
   * before any fetch (lib/inspiration/video-mirror.ts#isMirrorableSourceUrl).
   */
  readonly sourceUrl?: string;
  /**
   * Platform PAGE url (e.g. https://www.tiktok.com/@u/video/123). Present iff
   * strategy is "yt-dlp". Never fetched directly — handed to tiktok-api23's
   * RapidAPI resolve endpoint as the `url` query param, which returns a
   * directly-fetchable CDN url in response.
   */
  readonly pageUrl?: string;
  /** Absent === "direct-fetch" (backward compatible with jobs already in Redis). */
  readonly strategy?: "direct-fetch" | "yt-dlp";
}

/**
 * Deterministic, COOLDOWN-BUCKETED jobId — THE single-flight primitive for
 * mirroring.
 *
 * BullMQ treats `add()` with an existing jobId as a no-op, so ten people
 * clicking the same video at the same time produce exactly ONE download: the
 * first enqueue creates the job, the other nine collapse into it. Namespaced by
 * source because cuids are not scoped per table (same reasoning as
 * `transcribeJobId` above — an un-namespaced id could pin one table's video to
 * another's job).
 *
 * ## Why the time bucket is NOT optional — do NOT reinstate a static id
 *
 * "Existing" in BullMQ means the job's HASH KEY is still in Redis, not that the
 * job is still runnable. This queue sets `removeOnFail: { count: 500 }`, so a
 * job that has exhausted its attempts is RETAINED, key intact. Re-adding that
 * same jobId then runs NOTHING while still resolving successfully — bullmq's
 * `addStandardJob` script (5.80.2,
 * node_modules/bullmq/dist/cjs/scripts/addStandardJob-9.js) does
 *
 *     if rcall("EXISTS", jobIdKey) == 1 then
 *         return handleDuplicatedJob(jobIdKey, jobId, ...)
 *     end
 *
 * and `handleDuplicatedJob` only XADDs a `duplicated` event and returns the id.
 * It never calls `storeJob` and never pushes onto the wait list, and `add()`
 * does not remove a finished job first. So the enqueue is a silent no-op.
 *
 * With a static id that made the 24h retry cooldown UNREACHABLE. Once a row's
 * `videoMirrorAttemptedAt` aged past `MIRROR_FAILURE_COOLDOWN_MS`,
 * `shouldEnqueueVideoMirror` flipped true forever, every play "enqueued" a
 * no-op job, and nothing ever re-stamped the row — so it flipped true again on
 * the next play, permanently. For Instagram that was survivable (the RapidAPI
 * re-scrape still plays the video). For TikTok the mirror is the ONLY path to
 * playable bytes, so the row answered 202 `preparing` on every play forever and
 * the player polled its 60s ceiling and gave up — exactly the never-resolving
 * spinner this feature exists to eliminate.
 *
 * The bucket width is therefore the cooldown ITSELF, not an arbitrary interval:
 * a new bucket begins at the same moment `shouldEnqueueVideoMirror` starts
 * saying yes again, so the jobId is fresh precisely when — and only when — a
 * retry is genuinely wanted. WITHIN a bucket the id is unchanged, so burst
 * single-flight is exactly as strong as it was. (`matchJobId` above applies the
 * same trick with a 60s bucket, for the same underlying reason.)
 *
 * ## The `force` bucket — what makes the Retry button honest
 *
 * A user who hits Retry on a `tiktok-mirror-failed` panel is asking for
 * ANOTHER attempt right now, inside the 24h cooldown. Both de-dup layers stand
 * in the way: `shouldEnqueueVideoMirror` says no (the route overrides that
 * explicitly), and — the subtler one — the cooldown-bucketed id above is still
 * the SAME string as the failed job whose key `removeOnFail` retained, so
 * `add()` would be the silent no-op documented above and the button would do
 * visibly nothing for a full day. `force` therefore switches to a SEPARATE id
 * namespace (`video-mirror-force-…`) bucketed at
 * {@link VIDEO_MIRROR_FORCE_BUCKET_MS}, so a forced retry is a genuinely new
 * job while repeated clicks inside one bucket still collapse into one download.
 * The distinct `force-` prefix (rather than just a different bucket width)
 * keeps the two namespaces from ever colliding on an integer.
 *
 * `now` is injectable so a test can sit either side of a bucket boundary
 * deterministically; production always passes the real clock.
 */
export function videoMirrorJobId(
  videoId: string,
  source: VideoMirrorJobData["source"],
  now: number = Date.now(),
  opts: { force?: boolean } = {},
): string {
  const width = opts.force ? VIDEO_MIRROR_FORCE_BUCKET_MS : MIRROR_FAILURE_COOLDOWN_MS;
  const bucket = Math.floor(now / width);
  const ns = opts.force ? "force-" : "";
  return `video-mirror-${ns}${source}-${videoId}-${bucket}`;
}

/**
 * Bucket width for USER-FORCED mirror retries (the Retry button). Ten minutes
 * is short enough that a person who waits and tries again gets a real new
 * attempt, and long enough that mashing the button is one job, not twenty.
 */
export const VIDEO_MIRROR_FORCE_BUCKET_MS = 10 * 60 * 1000;

/**
 * Hard cap on how long a playback request will wait for the mirror enqueue.
 *
 * This is NOT a latency budget we expect to spend — a warm Redis `add()` is a
 * single round trip (low single-digit ms), so in the healthy path this timer
 * never fires. It exists because the producer connection deliberately does NOT
 * set `maxRetriesPerRequest` and leaves ioredis's offline queue enabled (see
 * lib/redis-connection.ts): when Redis is unreachable, `add()` does not reject,
 * it stays PENDING across reconnect attempts. Awaiting that unbounded would
 * hold the playback response open for as long as the outage lasts.
 */
const VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS = 1_000;

/**
 * Race an enqueue confirmation against {@link VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS},
 * warning ONLY when the deadline genuinely wins.
 *
 * ═══ THE BUG THIS EXISTS TO KILL ═══════════════════════════════════════════
 * All three enqueue helpers used to build the timeout promise inline and then
 * `Promise.race([accepted, timedOut])` — and never cleared the timer. `race`
 * settles on the fast path, but the pending `setTimeout` keeps its callback,
 * so ~1s after every HEALTHY enqueue it fired anyway and logged
 * "Redis unreachable or saturated". `resolve(false)` on an already-settled race
 * is harmless; the `console.warn` is not.
 *
 * The result was an outage warning per successful job — the precise inversion
 * of what these lines are for. The whole point of the NOT-CONFIRMED log is that
 * it appears when, and only when, a job may never have reached a worker. A
 * warning that fires on success trains everyone to ignore the one line that
 * means something, and buries the real signal in noise proportional to traffic.
 *
 * `finally` is load-bearing: it clears the timer whichever side wins, including
 * when `accepted` rejects.
 */
async function confirmEnqueue(
  accepted: Promise<boolean>,
  warnNotConfirmed: () => void,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      warnNotConfirmed();
      resolve(false);
    }, VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS);
    // Don't hold the process (or a serverless invocation) open on this timer
    // once the response has been sent.
    if (typeof timer === "object" && typeof timer.unref === "function") {
      timer.unref();
    }
  });

  try {
    return await Promise.race([accepted, timedOut]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * `queue.add()` — but never a silent no-op onto a DEAD job key.
 *
 * ═══ THE BUG THIS EXISTS TO KILL ═══════════════════════════════════════════
 * BullMQ's "an existing jobId is a no-op" is the single-flight guarantee the
 * mirror jobIds are built on (see {@link videoMirrorJobId}). It is only a
 * *guarantee* while the retained job is still WORK — waiting, delayed or
 * active. Once the job reaches `completed` or `failed` its key is RETAINED
 * (`removeOnComplete` / `removeOnFail`), and re-adding that id does nothing at
 * all: `add()` resolves, the caller sees success, and no worker will ever run
 * anything. Verified against bullmq 5.81.2.
 *
 * That is survivable when a terminal job also stamped the row's
 * `videoMirrorAttemptedAt`, because the play route then reports
 * `tiktok-mirror-failed` — an honest dead end — instead of `preparing`. But a
 * job can reach a retained terminal state WITHOUT ever stamping the row:
 *
 *   - BullMQ's stalled checker fails the job itself once `maxStalledCount` is
 *     exceeded. The processor NEVER RUNS, so `runVideoMirrorJob`'s bookkeeping
 *     never happens. This is not hypothetical — `SystemAlert`
 *     (source `worker/video-mirror`, code `WORKER_STALLED`) has recorded it
 *     repeatedly, e.g. three jobs on 2026-08-22.
 *   - the outcome write itself fails, which `recordVideoMirrorOutcome`
 *     swallows on purpose.
 *
 * The row is then left with no `mirroredVideoKey` AND no
 * `videoMirrorAttemptedAt`, so `shouldEnqueueVideoMirror` says "yes, mirror
 * this" on every single play — and every one of those enqueues lands on the
 * dead key. The player is told `preparing`, polls its ~58 s ceiling against a
 * job that does not exist, fails, and does the same on the next click for the
 * rest of the 24 h id bucket. The Retry button cannot save it either: the
 * route's `retry=1` force path is gated on `!shouldEnqueueVideoMirror(row)`,
 * which is false here, so Retry re-enters this same dead id.
 *
 * The fix is to treat a terminal job as what it is — a corpse, not work —
 * and replace it. The real retry governor was never this key: it is the row's
 * `videoMirrorAttemptedAt` cooldown (see `videoMirrorQueue`'s `attempts`
 * comment), which is unaffected by this and still stops a doomed post from
 * being re-downloaded on every play.
 *
 * ⛳ GENERIC, AND USED BY THREE QUEUES (2026-09-06). The corpse class is not a
 * property of the video-mirror queues — it is a property of ANY static jobId
 * whose queue retains terminal jobs. `filmstrip-<videoId>` (removeOnFail 500)
 * and `transcribe-<videoId>` (attempts 2, removeOnFail 200) had exactly the
 * same shape: once the job failed, every later `enqueueFilmstrip` /
 * `enqueueTranscription` for that video resolved successfully and enqueued
 * NOTHING, so POST /api/transcribe answered 200 forever while no worker ever
 * ran, and the cover picker was dead for that video until 200/500 newer
 * failures evicted the corpse.
 */
async function addWithoutCorpse<T, R, N extends string>(
  queue: Queue<T, R, N>,
  // bullmq narrows `add`'s first argument through `ExtractNameType`, so take
  // the queue's OWN name type rather than a bare string.
  name: Parameters<Queue<T, R, N>["add"]>[0],
  data: Parameters<Queue<T, R, N>["add"]>[1],
  opts: { jobId: string; priority?: number },
  // Which retained terminal states count as a corpse. The video-mirror queues
  // replace BOTH, because a completed mirror job that never stamped the row is
  // as dead as a failed one. The filmstrip/transcribe callers pass
  // `["failed"]` ONLY: their queues retain a completed job so a poll arriving
  // just after the run can read its verdict / cached transcript, and replacing
  // that would re-run a metered Whisper transcription on every later poll.
  corpseStates: readonly string[] = ["completed", "failed"],
): Promise<boolean> {
  const job = await queue.add(name, data, opts);
  // Defensive: a job handle without `getState` (an older bullmq, a test
  // double) simply keeps the pre-existing behaviour.
  if (typeof job?.getState !== "function") return true;
  const state = await job.getState();
  if (!corpseStates.includes(state)) return true;
  try {
    await job.remove();
  } catch (err) {
    // A concurrent caller already swapped the corpse and its fresh job is
    // locked by a worker, so `remove()` refuses. That fresh job IS the work
    // this call wanted; only a corpse still sitting under the id is an error.
    const now = await job.getState().catch(() => state);
    if (corpseStates.includes(now)) throw err;
    return true;
  }
  await queue.add(name, data, opts);
  return true;
}

/**
 * Fire-and-forget enqueue of a background mirror. NEVER throws and never blocks
 * playback for more than {@link VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS}: a Redis outage
 * must not turn a working playback response into an error OR into a slow one —
 * the mirror is a side-effect, playback is the product.
 *
 * Returns true only when Redis actually accepted the job. A `false` return is
 * not a failure worth surfacing to the user: the row still has no
 * `mirroredVideoKey` and no `videoMirrorAttemptedAt` stamp, so the very next
 * play simply tries again.
 *
 * If the timeout wins the race the underlying `add()` is left running — it may
 * still land after we stop waiting, which is harmless and in fact desirable:
 * the jobId is deterministic, so a late arrival is still exactly one job.
 */
export async function enqueueVideoMirror(
  data: VideoMirrorJobData,
  opts: { force?: boolean } = {},
): Promise<boolean> {
  try {
    // `.catch` here (rather than relying on the outer try) guarantees the race
    // can never reject, and consumes a late rejection so a Redis error arriving
    // after the timeout can't surface as an unhandled rejection — which in this
    // repo means a green suite that still exits 1 (the `Errors N error` class).
    const accepted = addWithoutCorpse(videoMirrorQueue, "inspiration-video-mirror", data, {
        jobId: videoMirrorJobId(data.videoId, data.source, Date.now(), {
          force: opts.force,
        }),
      })
      .catch((err: unknown) => {
        console.warn(
          `[video-mirror] enqueue failed for ${data.source}/${data.videoId}:`,
          err instanceof Error ? err.message : String(err),
        );
        return false;
      });

    return await confirmEnqueue(accepted, () => {
        // THE SILENT DROP. Until this log existed, losing this race left NO
        // trace anywhere. `.add()` only REJECTS when Redis actively refuses;
        // the producer connection deliberately leaves ioredis's offline queue
        // enabled and sets no `maxRetriesPerRequest` (lib/redis-connection.ts),
        // so an UNREACHABLE Redis leaves `add()` PENDING rather than
        // rejecting. The `.catch` above therefore never fires, this timer
        // wins, and the caller receives a bare `false` that the play route
        // does not inspect — while the user is told "preparing" and polls for
        // 58 s against a job that was never queued. That failure mode is
        // invisible in the logs AND in the DB (no `videoMirrorAttemptedAt` is
        // stamped, because no worker ever saw a job), which is precisely the
        // shape of "N mirrored rows and zero mirror attempts in 7 days, with
        // nothing anywhere to look at". Warn, never throw: playback is the
        // product, the mirror is a side-effect.
        console.warn(
          `[video-mirror] enqueue NOT CONFIRMED within ${VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS}ms for ${data.source}/${data.videoId} — Redis unreachable or saturated; playback will report "preparing" but no worker may ever see this job`,
        );
    });
  } catch (err) {
    // Only reachable if `.add()` throws synchronously (e.g. a closed queue).
    console.warn(
      `[video-mirror] enqueue failed for ${data.source}/${data.videoId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

// ─── Warm (speculative, pre-play) video mirror queue ────────────────────────

/**
 * The SEPARATE queue every speculative mirror goes to — warm-at-ingest and the
 * backfill script alike. Live plays keep {@link videoMirrorQueue} to
 * themselves.
 *
 * ## Why a second queue and not `priority` on the existing one
 *
 * BullMQ priority WOULD have given the right FETCH order, and that part is not
 * in doubt — verified in the shipped Lua rather than taken from the docs
 * (bullmq 5.81.2, `scripts/moveToActive-11.js`):
 *
 *     local jobId = rcall("RPOPLPUSH", waitKey, activeKey)
 *     ...
 *     if jobId then prepareJobForProcessing(...)
 *     else jobId = moveJobFromPrioritizedToActive(KEYS[3], activeKey, ...) end
 *
 * An UNPRIORITIZED job goes on the `wait` LIST and is drained STRICTLY BEFORE
 * anything in the `prioritized` ZSET. `enqueueVideoMirror` passes no priority,
 * so every live play is already unprioritized — giving warm jobs `priority: 1`
 * would put an arbitrarily deep warm backlog behind every live play at the
 * fetch step, as a hard ordering guarantee rather than a weighted heuristic.
 *
 * That is necessary and NOT sufficient, which is the whole reason this queue
 * exists: **priority orders the fetch, it does not preempt work already in a
 * slot.** The live worker runs `concurrency: 4`, and since #1101 a TikTok job
 * holds its slot for up to ~7 s of in-process resolve retries
 * (`TIKTOK_RESOLVE_ATTEMPTS`) plus the byte download. With warm jobs sharing
 * that pool, a live play arriving when all 4 slots hold warm work waits for a
 * slot to drain — plausibly 10–15 s, i.e. WORSE than the ~10.3 s first-play
 * latency #1101 just bought. No priority value can fix that; only a separate
 * concurrency pool can.
 *
 * A separate queue also gives independent Redis key spaces (so the two
 * jobId namespaces cannot collide) and lets the warm worker carry its own
 * `limiter` — which on a SHARED queue would have been actively harmful, since
 * `WorkerOptions.limiter` throttles the whole worker and would have rate-
 * limited live plays identically.
 *
 * Warm jobs are ALSO given an explicit low priority below, purely as
 * defence-in-depth: it costs nothing, and if these two queues are ever
 * merged by a later refactor the ordering guarantee survives the mistake.
 */
export const VIDEO_MIRROR_WARM_QUEUE_NAME = "inspiration-video-mirror-warm";

/**
 * Priority for warm jobs. Any value ≥ 1 puts a job in the `prioritized` ZSET,
 * which BullMQ drains only after the unprioritized `wait` list is empty — see
 * the Lua quoted above. The specific number is immaterial; being non-zero is
 * the whole point.
 */
export const VIDEO_MIRROR_WARM_PRIORITY = 1;

export const videoMirrorWarmQueue = new Queue(VIDEO_MIRROR_WARM_QUEUE_NAME, {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // ONE attempt, unlike the live queue's two. A warm job has no user waiting
    // on it and no expiring URL to race, so the reason the live queue retries
    // does not apply; and the cost of being wrong is asymmetric — a second
    // attempt would double the metered RapidAPI spend of the failure case
    // (5 more resolve calls) to rescue work that will simply be re-picked by a
    // later warm pass anyway, for free, once the warm cooldown lapses.
    attempts: 1,
    // Keep far fewer completed jobs than the live queue: a backfill can push
    // thousands of jobs through here in a day and the retained hashes are pure
    // Redis memory. Failures are retained a little longer because they are the
    // ones worth inspecting.
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 200 },
  },
});

/**
 * Enqueue a SPECULATIVE mirror. Same never-throws / bounded-wait contract as
 * {@link enqueueVideoMirror}, and the same deterministic-jobId single-flight —
 * but on the warm queue, at the warm budget tier, flagged `warm: true`.
 *
 * The jobId reuses {@link videoMirrorJobId} unchanged. Sharing the string
 * across two queues is safe and deliberate: BullMQ namespaces every key by
 * queue name (`bull:<queue>:<jobId>`), so the two never collide, while reusing
 * the cooldown-bucketed scheme means a warm enqueue inherits exactly the same
 * burst single-flight and the same "a retained failed job's key does not
 * wedge the id forever" property the live path depends on.
 *
 * Note what this does NOT do: it does not de-dup against a job already sitting
 * in the LIVE queue for the same video. That is intentional — the two queues
 * are independent by design — and it is covered where it actually matters, in
 * the worker, which re-reads the row and skips a video that has been mirrored
 * since the job was enqueued. Queue-time de-dup could not have covered it
 * anyway: a warm job enqueued at ingest may not run for hours.
 */
export async function enqueueVideoMirrorWarm(
  data: Omit<VideoMirrorJobData, "warm" | "tier">,
): Promise<boolean> {
  const payload: VideoMirrorJobData = { ...data, warm: true, tier: "warm" };
  try {
    const accepted = addWithoutCorpse(videoMirrorWarmQueue, VIDEO_MIRROR_WARM_QUEUE_NAME, payload, {
        jobId: videoMirrorJobId(data.videoId, data.source, Date.now()),
        priority: VIDEO_MIRROR_WARM_PRIORITY,
      })
      .catch((err: unknown) => {
        console.warn(
          `[video-mirror-warm] enqueue failed for ${data.source}/${data.videoId}:`,
          err instanceof Error ? err.message : String(err),
        );
        return false;
      });

    return await confirmEnqueue(accepted, () => {
        // Same silent drop as the live queue above, same reasoning — a warm
        // job that Redis never confirmed is the one that leaves a row
        // unmirrored with nothing in the logs to explain why.
        console.warn(
          `[video-mirror-warm] enqueue NOT CONFIRMED within ${VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS}ms for ${data.source}/${data.videoId} — Redis unreachable or saturated; this row may never be mirrored`,
        );
    });
  } catch (err) {
    console.warn(
      `[video-mirror-warm] enqueue failed for ${data.source}/${data.videoId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

// ─── Email outbox queue (post-mortem #12) ───────────────────────────────────
// A repeatable scheduler job ticks every 60 s and drains the EmailOutbox
// table. Producers (lib/notifications.ts senders) enqueue rows; the worker
// (worker/email-outbox.ts) calls the provider chain. See lib/email/outbox.ts
// for the full lifecycle + the codex revision around ambiguous results.

export const emailOutboxQueue = new Queue("email-outbox", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // Best-effort scheduler tick — the next tick will pick up anything we
    // missed, so retries would amplify cost without helping. The drain
    // itself is idempotent (PENDING rows only).
    attempts: 1,
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 100 },
  },
});

export interface EmailOutboxJobData {
  /** Override the default batch size in the worker (50). */
  batchSize?: number;
}

// ─── Lesson video transcode queue ───────────────────────────────────────────
// A course lesson's uploaded video is re-encoded to a web-sane rendition
// (1080p / 30fps / H.264 CRF 23 / AAC 128k / +faststart) on the Railway worker
// and the rendition is served to students, while the original is KEPT. Enqueued
// by the lesson PATCH route the moment a new `videoPath` is attached — which is
// the single point BOTH upload paths (the single presigned PUT and the
// multipart complete flow) converge on, so one hook covers both.
//
// Runs on the worker because it is a multi-GB download plus a CPU-bound ffmpeg
// run: it cannot fit in a Vercel function under any timeout, and it must not
// share a heap with the Next app. See lib/community/lesson-transcode.ts for the
// decision core and the design rationale.

export const lessonTranscodeQueue = new Queue("lesson-transcode", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // TWO attempts, and the second one is for infrastructure only. The job
    // itself classifies its failures: a media verdict (undecodable source, no
    // video stream) is TERMINAL — the handler records FAILED and RETURNS rather
    // than throwing, so it never reaches attempt 2. What retries is a
    // download/upload/tool blip, which a minute of backoff genuinely fixes.
    //
    // More than two would be actively harmful. An attempt here can be an hour
    // of x264 on a 5 GB source; retrying a deterministic encode failure three
    // more times spends hours of a shared worker's CPU to arrive at the same
    // answer, while a lesson that will not transcode is ALREADY playing fine
    // from its original.
    attempts: 2,
    backoff: { type: "fixed", delay: 60_000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 200 },
  },
});

export interface LessonTranscodeJobData {
  /** The Lesson row to transcode for. */
  readonly lessonId: string;
  /**
   * The EXACT source object key this job was enqueued for.
   *
   * Carried in the payload rather than re-read from the row, and that is
   * load-bearing: the worker adopts its rendition with a CONDITIONAL update
   * (`where: { id, videoPath: sourcePath }`). If the leader replaced the video
   * while this job was encoding, the condition matches zero rows and the
   * rendition is discarded instead of being attached to a lesson it does not
   * belong to. Without the payload carrying the source, the job could not tell
   * "the video I encoded" from "the video that is there now" — and a student
   * would be served the wrong lesson's footage.
   */
  readonly videoPath: string;
}

/**
 * Deterministic job id — idempotency layer two.
 *
 * Keyed on (lesson, SOURCE OBJECT), because that pair is precisely what "the
 * same asset" means. BullMQ treats `add()` with an existing job id as a no-op
 * (see the long note on `videoMirrorJobId` above for the shipped Lua), so:
 *
 *   - a leader who saves the same lesson five times enqueues ONE transcode;
 *   - a NEW upload mints a new uuid key, hence a new id, hence a new job —
 *     re-uploading is never wedged by the previous file's job;
 *   - a job that exhausted its attempts is RETAINED by `removeOnFail`, so
 *     re-attaching THE SAME failed video is a silent no-op. That is the
 *     desired behaviour here and the opposite of the video-mirror case: there
 *     the retained key wedged a retry users actively wanted, whereas a lesson
 *     video that ffmpeg could not encode is already playing from its original
 *     and re-running an hour of CPU to fail identically helps nobody. The
 *     escape hatch is a real re-upload (new key), not a time bucket — which is
 *     why this id deliberately has NO bucket.
 *
 * The source key is HASHED rather than embedded: keys contain `/` and a
 * server-minted uuid, and bullmq 5.58.7+ rejects ids containing a colon
 * outright. A 16-hex-char sha1 prefix is collision-free at any plausible scale
 * and contains no separator that any layer could misparse.
 */
export function lessonTranscodeJobId(
  lessonId: string,
  videoPath: string,
): string {
  const digest = createHash("sha1").update(videoPath).digest("hex").slice(0, 16);
  return `lesson-transcode-${lessonId}-${digest}`;
}

/**
 * Fire-and-forget enqueue. NEVER throws, and never blocks the leader's save for
 * more than {@link VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS}.
 *
 * Same contract and same reasoning as `enqueueVideoMirror`: the producer Redis
 * connection leaves ioredis's offline queue enabled, so during an outage
 * `add()` does not reject — it stays pending across reconnects. Awaiting that
 * unbounded would hang a lesson PATCH for as long as Redis is down, turning an
 * optimisation into an outage. A `false` return costs the lesson nothing: it
 * keeps `videoTranscodeStatus = PENDING` and plays from its original, and the
 * backfill script re-enqueues stuck PENDING rows.
 *
 * ## The two `false`s are NOT the same event, and both are logged
 *
 * `false` means "Redis did not confirm this job", which arrives two ways:
 *
 *   - REJECTED — Redis answered and refused. The `.catch` warns.
 *   - UNCONFIRMED — Redis never answered at all. `add()` is still pending when
 *     the timer fires, so the `.catch` never runs. This path used to `resolve(
 *     false)` with NO log of any kind, and because a dropped enqueue also
 *     writes nothing to the DB (the row is already PENDING either way, which is
 *     indistinguishable from "queued, not yet picked up"), the job vanished
 *     with no trace in the logs OR the database. That is the same defect that
 *     was fixed for `enqueueVideoMirror`/`enqueueVideoMirrorWarm`; it was left
 *     here because this is a different subsystem. It is fixed here now.
 *
 * The caller sees only the boolean, so the WARN is what tells an operator
 * which of the two happened — and the lesson PATCH route logs the `false`
 * itself, so a stuck PENDING row can be traced to the save that caused it.
 * Still never throws: a Redis outage must not fail a leader's save.
 */
export async function enqueueLessonTranscode(
  data: LessonTranscodeJobData,
): Promise<boolean> {
  try {
    const accepted = lessonTranscodeQueue
      .add("lesson-transcode", data, {
        jobId: lessonTranscodeJobId(data.lessonId, data.videoPath),
      })
      .then(() => true)
      .catch((err: unknown) => {
        console.warn(
          `[lesson-transcode] enqueue failed for lesson ${data.lessonId}:`,
          err instanceof Error ? err.message : String(err),
        );
        return false;
      });

    return await confirmEnqueue(accepted, () => {
        // THE SILENT DROP, same shape as the two video-mirror enqueues. An
        // UNREACHABLE Redis leaves `add()` PENDING rather than rejecting, so
        // the `.catch` above never fires and this timer wins. Warn, never
        // throw: the leader's save is the product, the transcode is an
        // optimisation.
        console.warn(
          `[lesson-transcode] enqueue NOT CONFIRMED within ${VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS}ms for lesson ${data.lessonId} — Redis unreachable or saturated; the lesson stays PENDING and plays from its original until scripts/enqueue-lesson-transcodes.ts re-enqueues it`,
        );
    });
  } catch (err) {
    console.warn(
      `[lesson-transcode] enqueue failed for lesson ${data.lessonId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

// ─── Drive watch queue ──────────────────────────────────────────────────────

export const driveWatchQueue = new Queue("drive-watch", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 1, // polling job — no retries needed
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 100 },
  },
});

// ─── Discord trending-drops queue (U7, tmp/PLAN-discord-trending-drops.md §6.2) ─
//
// ONE queue, `concurrency: 1` on the worker side (worker/trending-drops.ts) —
// the plan's ENTIRE cross-guild rate-limit bound and shared-bot-token
// limiter: "It needs no Redis token bucket and no X-RateLimit-Bucket
// bookkeeping." Shared by BOTH triggers (the scheduled sweep and /trending),
// which is exactly why `concurrency: 1` alone is sufficient — everything that
// could ever call Discord for this feature funnels through this one queue.
//
// Two job "kinds" share the queue (mirrors StripeConnectPayoutJobData's
// discriminated-union pattern in this same file) rather than two queues,
// because they must serialize against EACH OTHER too — a scheduled drop and
// a `/trending` selection racing on the same config's Discord calls is
// exactly the concurrency the plan bounds to 1:
//   - "deliver"       — drive ONE DiscordTrendDelivery row through
//                        lib/discord/trending/deliver.ts's state machine
//                        (embed -> transcript -> thread -> chunks).
//                        jobId is COOLDOWN-BUCKETED per delivery (see
//                        `discordTrendDeliveryJobId` / `enqueueTrendDelivery`
//                        below) — a re-enqueue within one bucket (burst
//                        dedup: the resume cron, or a retried claim, while a
//                        job for that id is still pending/active) is a
//                        BullMQ no-op, the same `enqueueTranscription` dedup
//                        pattern used above. A STATIC `jobId = deliveryId`
//                        was tried first and was E-1: the state machine is
//                        persist-and-end, so a 429/5xx job COMPLETES rather
//                        than throwing, `removeOnComplete: { count: 500 }`
//                        retains that id, and every later re-enqueue for
//                        that same delivery — including every resume-cron
//                        tick and every admin "Retry now" click — silently
//                        no-opped forever.
//   - "manual-trigger" — the WORK behind one `/trending` invocation
//                        (selection + claim + per-video "deliver" enqueues),
//                        moved OFF the Discord webhook route entirely because
//                        it returns a type-5 deferral (lib/discord/commands/
//                        handle.ts) and the actual work — plus the
//                        interaction follow-up PATCH — has to happen
//                        somewhere durable. No deterministic jobId: each
//                        command invocation is its own one-off unit of work,
//                        and idempotency is already guaranteed downstream by
//                        claimTrendDelivery's unique-constraint claim.
export interface DiscordTrendDropDeliverJobData {
  readonly kind: "deliver";
  readonly deliveryId: string;
}

export interface DiscordTrendDropManualTriggerJobData {
  readonly kind: "manual-trigger";
  readonly feedConfigId: string;
  /** The Discord interaction token — needed for the follow-up PATCH
   *  (plan §8.3, §15 item 1). Opaque; never logged in full. */
  readonly interactionToken: string;
  readonly applicationId: string;
  /** ISO timestamp of when the SLASH COMMAND was invoked (not when this job
   *  started) — the clock the 15-minute interaction-token ceiling runs
   *  against, so a queue backlog is measured from the right origin. */
  readonly requestedAt: string;
}

export type DiscordTrendDropJobData =
  | DiscordTrendDropDeliverJobData
  | DiscordTrendDropManualTriggerJobData;

export const discordTrendDropQueue = new Queue<DiscordTrendDropJobData>("discord-trend-drop", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // Persist-and-end handles RETRYABLE outcomes at the delivery-state level
    // (deliver.ts sets nextAttemptAt + the resume cron re-enqueues) — BullMQ's
    // own retry is only a second line of defense against the job THROWING
    // (an unexpected error, a dropped DB connection), not the normal
    // 429/5xx path, which the job handles itself and returns from cleanly.
    attempts: 3,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 500 },
  },
});

/**
 * Bucket width for the delivery-drive queue's jobId — matches the resume
 * cron's cadence (worker/index.ts, `cron.schedule("*\/5 * * * *", ...)`), so
 * the NEXT resume-sweep tick always lands in a fresh bucket relative to the
 * job that set the row's `nextAttemptAt`, instead of colliding with that
 * job's id in the `removeOnComplete: { count: 500 }` retention set.
 *
 * ## Why a static `jobId = deliveryId` was E-1
 *
 * `deliver.ts`'s state machine is persist-and-end: a 429/5xx (or a
 * still-waiting transcript/ASR-budget/thread step) writes `nextAttemptAt`
 * and the job COMPLETES normally — it never throws. BullMQ's `add()` on an
 * existing jobId is a documented no-op once that id's hash key is still in
 * Redis (retained-completed or retained-failed, same mechanism): it only
 * XADDs a `duplicated` event and returns, never calling `storeJob`, never
 * pushing onto the wait list (see `videoMirrorJobId`'s doc comment above for
 * the verbatim bullmq source). With a static id equal to `deliveryId` for
 * the row's entire lifetime, EVERY re-enqueue after the very first tick was
 * therefore a silent no-op: the every-5-minute resume cron
 * (worker/trending-drops.ts#runTrendingDropResumeSweep) could never advance
 * a stalled delivery past its first phase-batch, and the admin/brand "Retry
 * now" routes returned `{success:true}` while queuing nothing.
 *
 * The fix mirrors `videoMirrorJobId` exactly: bucket the id by wall-clock
 * time so a re-enqueue from a genuinely later moment gets a fresh id, while
 * calls within one bucket still collapse (burst dedup unchanged).
 */
export const TREND_DELIVERY_RETRY_BUCKET_MS = 5 * 60 * 1000;

/**
 * Bucket width for an explicit "Retry now" action — short enough that
 * mashing the button collapses into one job, long enough that a genuine
 * retry click gets a fresh id even if it lands inside the same normal
 * bucket as the job that just blocked. Mirrors
 * `VIDEO_MIRROR_FORCE_BUCKET_MS`'s reasoning exactly.
 */
export const TREND_DELIVERY_FORCE_BUCKET_MS = 10 * 60 * 1000;

/** Deterministic, cooldown-bucketed jobId for one delivery-drive job — see
 *  {@link TREND_DELIVERY_RETRY_BUCKET_MS}'s doc comment for why this is not
 *  a static `deliveryId`. Shape mirrors {@link videoMirrorJobId}. */
export function discordTrendDeliveryJobId(
  deliveryId: string,
  now: number = Date.now(),
  opts: { force?: boolean } = {},
): string {
  const width = opts.force ? TREND_DELIVERY_FORCE_BUCKET_MS : TREND_DELIVERY_RETRY_BUCKET_MS;
  const bucket = Math.floor(now / width);
  const ns = opts.force ? "force-" : "";
  return `discord-trend-delivery-${ns}${deliveryId}-${bucket}`;
}

/** Enqueue one delivery-drive job. jobId is cooldown-bucketed — see
 *  {@link TREND_DELIVERY_RETRY_BUCKET_MS}'s doc comment for why a static
 *  `deliveryId` silently broke both the resume cron and "Retry now". Pass
 *  `{ force: true }` for an explicit, user-triggered immediate retry. */
export async function enqueueTrendDelivery(
  deliveryId: string,
  opts: { force?: boolean } = {},
): Promise<void> {
  await discordTrendDropQueue.add(
    "discord-trend-drop",
    { kind: "deliver", deliveryId } satisfies DiscordTrendDropDeliverJobData,
    { jobId: discordTrendDeliveryJobId(deliveryId, Date.now(), opts) },
  );
}

/** Enqueue one `/trending` manual-trigger job (selection + claim + the
 *  interaction follow-up). No jobId — see the type's doc comment. */
export async function enqueueTrendManualTrigger(
  data: Omit<DiscordTrendDropManualTriggerJobData, "kind">,
): Promise<void> {
  await discordTrendDropQueue.add("discord-trend-drop", {
    kind: "manual-trigger",
    ...data,
  } satisfies DiscordTrendDropManualTriggerJobData);
}

// ─── Cover filmstrip queue ──────────────────────────────────────────────────
// `VideoCoverPicker` scrubs a server-rendered sprite of stills instead of a
// `<video>` element, because a browser cannot decode most of what this product
// is uploaded (iPhone `.mov`/HEVC, Mac `.mov`/ProRes). ffmpeg renders that
// sprite. See lib/posts/filmstrip.ts for the whole design.
//
// It runs HERE and not in the route for the same reason `lesson-transcode`
// does: ffmpeg has never run inside the Next app, and @ffmpeg-installer's
// per-platform binary is not traced into a Vercel function — a route that
// works locally and ENOENTs in production is worse than a spinner. The job
// itself is light (seeked range reads, seconds), so unlike a lesson encode a
// creator IS waiting on it; that is what sizes the worker's concurrency, not
// this file.

export const filmstripQueue = new Queue("video-filmstrip", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    // TWO, and the second is for infrastructure only. The handler classifies
    // its own failures: a media verdict (no video stream, no readable
    // duration) RETURNS `{ ok: false }` rather than throwing, so it completes
    // on attempt 1 and the route reads that verdict and refuses honestly. What
    // retries is an expired signed URL or a network blip.
    attempts: 2,
    backoff: { type: "fixed", delay: 5_000 },
    // Kept long enough that a poll arriving after the job finished can still
    // read a terminal verdict off the completed job.
    removeOnComplete: { count: 200 },
    // NOT removed on failure. The jobId is `filmstrip:<videoId>`, so a
    // retained failed job is what stops every 2-second poll from enqueuing the
    // same doomed work again.
    removeOnFail: { count: 500 },
  },
});

// The payload type is defined ONCE, beside the handler that reads it.
export type { FilmstripJobData } from "@/lib/posts/filmstrip";
import type { FilmstripJobData } from "@/lib/posts/filmstrip";

/**
 * One job per video, so polling cannot fan out.
 *
 * ⛔ NO COLON. BullMQ builds its Redis keys by joining on `:` and REJECTS a
 * custom job id containing one — `Error: Custom Id cannot contain :`. The first
 * live run of the cover picker died on exactly that, and it fails at `add()`
 * time, so the route 500s and the picker spins rather than showing frames.
 */
export function filmstripJobId(videoId: string): string {
  return `filmstrip-${videoId}`;
}

/** Enqueue the filmstrip render. Idempotent: BullMQ ignores a duplicate jobId
 *  while the previous one is still waiting, active, completed or failed. */
export async function enqueueFilmstrip(
  videoId: string,
  /** Set by the route when it re-queues a failed render; see FILMSTRIP_MAX_RERUNS. */
  reruns?: number,
): Promise<void> {
  // ⛳ NOT a bare `add()` — see `addWithoutCorpse`. `removeOnFail: { count:
  // 500 }` retains a failed render under this static id, so a later enqueue
  // resolved successfully and produced NO runnable work; the picker answered
  // `{status:"failed", reason:"render-failed"}` for that video for as long as
  // the corpse survived. Only `failed` is a corpse: a completed job is
  // retained on purpose so a late poll can still read its verdict.
  //
  // `app/api/videos/[id]/filmstrip/route.ts` calls this when there is no job,
  // and again for a FAILED job older than its retry cooldown — that second
  // call is what this corpse swap exists for.
  await addWithoutCorpse(
    filmstripQueue,
    "video-filmstrip",
    (reruns ? { videoId, reruns } : { videoId }) satisfies FilmstripJobData,
    { jobId: filmstripJobId(videoId) },
    ["failed"],
  );
}

// ─── Boosted-handoff cover still ────────────────────────────────────────────
/**
 * ONE JPEG of the creator's chosen cover frame, for the BOOSTED (Google Sheet)
 * rail — where the thing that reads the row is a person, not Post for Me.
 *
 * ## Why this queue exists at all
 *
 * The API rail can send a bare `frameMs` and let the platform decode it; only a
 * CROP needs pixels, and `worker/cover-render.ts` renders that inside the
 * publish job. A BOOSTED post never reaches the publish worker, and a human
 * partner cannot decode a millisecond offset — so the frame has to become an
 * image somewhere else, and ffmpeg only exists on the worker.
 *
 * ## Why the enqueue is LAZY (the route), not eager (the sheet writer)
 *
 * `lib/sheets/handoff-writer.ts` is PRISMA/FETCH-ONLY on purpose. Importing
 * this module there would put a Redis connection in its import graph — opened
 * at import time, in every unit test that touches the writer. So the cell holds
 * a stable link, and the FIRST click enqueues (and briefly waits for) the
 * render. Every later click is a HEAD on an object that is already there.
 *
 * ## Job id
 *
 * Keyed on the video AND the framing, so re-cropping a cover is a NEW job
 * rather than a duplicate BullMQ silently drops — the whole failure mode the
 * idempotent jobId otherwise creates. NO COLON, for the reason
 * `filmstripJobId` documents.
 */
export const coverStillQueue = new Queue("cover-still", {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 5_000 },
    removeOnComplete: { count: 200 },
    // Retained on failure: the jobId is derived from the framing, so a kept
    // failed job is what stops a partner refreshing a doomed link from
    // re-enqueuing the same broken render forever.
    removeOnFail: { count: 500 },
  },
});

export interface CoverStillJobData {
  readonly videoId: string;
}

/** @see coverStillQueue for why the framing is part of the id. */
export function coverStillJobId(videoId: string, cropTag: string): string {
  return `cover-still-${videoId}-${cropTag}`;
}

/** Enqueue the cover-still render. Idempotent for one (video, framing). */
export async function enqueueCoverStill(
  videoId: string,
  cropTag: string,
): Promise<void> {
  await coverStillQueue.add(
    "cover-still",
    { videoId } satisfies CoverStillJobData,
    { jobId: coverStillJobId(videoId, cropTag) },
  );
}

// ─── Tracking-only first scrape (2026-11-05) ────────────────────────────────
/**
 * Owner, 2026-11-05: "If users attach new accounts ... and it's not already
 * scraped, then you need to scrape it". A coach adds a student's account by
 * username (PUBLIC_HANDLE) and, before this queue, it waited for the next
 * `public-handle-feed-refresh` tick (every 30 min). This is ONE job per account
 * that runs the tick's own per-account step now (refreshOnePublicHandleAccount,
 * lib/sync/public-handle-refresh.ts) on the enrich worker, the role that runs
 * that tick.
 *
 * Spend: the job takes the tick's hourly gate key, so it IS that hour's attempt
 * and the next tick skips the row. It only scans an account never scanned for
 * its current deal + handle; anything else is left to the tick.
 *
 * Job id: one per account, NO COLON (see `filmstripJobId`). A double click or a
 * retry while the job waits or runs collapses onto it. `removeOnComplete` /
 * `removeOnFail` free the id once it ends, so a LATER re-point of the same
 * account to another deal can queue its own first scrape. One attempt: a failed
 * job is not retried, the tick picks the account up.
 */
export const PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE = "public-handle-first-scrape";

export const publicHandleFirstScrapeQueue = new Queue(PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE, {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  },
});

export interface PublicHandleFirstScrapeJobData {
  readonly accountId: string;
}

export function publicHandleFirstScrapeJobId(accountId: string): string {
  return `public-handle-first-${accountId}`;
}

export async function enqueuePublicHandleFirstScrape(accountId: string): Promise<void> {
  await publicHandleFirstScrapeQueue.add(
    PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE,
    { accountId } satisfies PublicHandleFirstScrapeJobData,
    { jobId: publicHandleFirstScrapeJobId(accountId) },
  );
}

// ─── Video import queue ─────────────────────────────────────────────────────
// POST /api/videos/import (the app, and the MCP `import_video` tool through
// it) enqueues; worker/video-import.ts downloads a Drive or file URL through
// lib/net/safe-fetch.ts and stores it as a Video. In the worker, not the
// route: a 500 MB download does not fit a 60 s MCP request.
//
// Three attempts: the handler throws UnrecoverableError for anything a retry
// cannot fix (not shared, not a video, too large, a blocked address), so only
// network failures use the two retries. The job id is random and is the
// importId the user polls; the status route checks job.data.userId.
export const VIDEO_IMPORT_QUEUE = "video-import";

export const videoImportQueue = new Queue(VIDEO_IMPORT_QUEUE, {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 15_000 },
    // A day, so a late poll still reads the verdict. The count is only a
    // backstop: a global count of 1000 could evict a user's job within the
    // hour under load.
    removeOnComplete: { age: 24 * 3600, count: 50_000 },
    removeOnFail: { age: 24 * 3600, count: 50_000 },
  },
});

export type { VideoImportJobData } from "@/lib/videos/import-source";
import type { VideoImportJobData } from "@/lib/videos/import-source";

/** Enqueue one import. Returns the importId (the BullMQ job id). */
export async function enqueueVideoImport(data: VideoImportJobData): Promise<string> {
  const jobId = createId();
  await videoImportQueue.add(VIDEO_IMPORT_QUEUE, { userId: data.userId, source: data.source } satisfies VideoImportJobData, { jobId });
  return jobId;
}

// Every queue above: an operation waits at most QUEUE_READY_TIMEOUT_MS for
// Redis, so a request never hangs on an unreachable Redis (lib/redis-fail-fast.ts).
// A queue added to this file must be added here too.
for (const queue of [
  postQueue,
  matchQueue,
  postReminderQueue,
  stripeConnectPayoutQueue,
  wiseBatchPayoutQueue,
  scrapeQueue,
  transcribeQueue,
  exampleVideoQueue,
  trendIngestQueue,
  trendEnrichQueue,
  popularCreatorEnrichQueue,
  popularCreatorDailySyncQueue,
  popularCreatorMetricRefreshQueue,
  formatDiscoveryQueue,
  inspirationAskQueue,
  mediaUrlBackfillQueue,
  videoMirrorQueue,
  videoMirrorWarmQueue,
  emailOutboxQueue,
  lessonTranscodeQueue,
  driveWatchQueue,
  discordTrendDropQueue,
  filmstripQueue,
  coverStillQueue,
  publicHandleFirstScrapeQueue,
  videoImportQueue,
]) {
  failFastQueue(queue);
}
