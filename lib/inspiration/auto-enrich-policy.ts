/**
 * Auto-enrichment POLICY — the pure decision layer behind "every video scraped
 * from any source is enriched automatically".
 *
 * Split out from the two queue-touching producers
 * (`lib/inspiration/auto-enrich.ts`, `lib/inspiration/auto-enrich-trend.ts`)
 * so the rules that actually cost money — *which* platforms may be queued, and
 * *how often* the same batch may be re-queued — are exhaustively unit-testable
 * without a Redis mock, and so both producers provably share ONE copy of them.
 *
 * ─── Rule 1: never queue doomed work ────────────────────────────────────────
 *
 * A job that can never succeed is not a feature, it is a cost leak plus a
 * churning claim sentinel. Enrichment's only expensive step (Groq ASR) needs a
 * `mediaUrl`, and a `mediaUrl` only ever comes from a platform scraper.
 * `lib/platform-display.ts#isScrapablePlatform` is the repo's existing answer
 * to "does this platform have a scraper", and it is the source the admin
 * **NO SCRAPER** badge already renders from (`lib/inspiration/creator-hub.ts`).
 *
 * FACEBOOK is the live case: it genuinely has no backend and none is planned
 * (20 rows, 0 videos), so enqueueing enrichment for it is pure waste.
 *
 * YouTube USED to be in the same bucket — four places said "no scraper", and
 * production agreed (127 rows, 0 `PublicCreatorVideo`, 0 `TrendVideo`). That
 * changed on 2026-09-02 when `lib/scrape/youtube-inspiration.ts` landed the
 * official YouTube Data API v3 source, so YouTube rows now acquire real
 * videos with captions and belong in the enrichable set (caption-only, same
 * shape as TikTok — the Data API exposes no downloadable media file, so ASR
 * is still never possible).
 *
 * So enrichment enqueues are gated on {@link isEnrichablePlatform}.
 *
 * WHY A SEPARATE PREDICATE and not a direct `isScrapablePlatform` call: the two
 * answer different questions and are free to diverge. "Can the scrape worker
 * refresh this creator?" is a UI affordance question; "is there any chance an
 * enrichment job for this row does useful work?" is a spend question. They
 * happen to have the same answer today, which is asserted by a test — so the
 * day a read-only enricher lands for a non-scrapable platform, that test fails
 * loudly and a human decides, instead of the gate silently widening.
 *
 * ─── Rule 2: a budget denial is NOT a permanent failure ─────────────────────
 *
 * This file deliberately contains **no** budget lookup and **no** negative
 * cache. Enqueueing is not a metered operation — it is one Redis `add()` — and
 * conflating "today's ASR minutes are spent" with "this row is hopeless" is
 * precisely the bug task #46 was about. The repo already models the two states
 * separately and correctly, and auto-enqueue reuses BOTH rather than inventing
 * a third:
 *
 *   - `asrDeferredUntil`  — RETRYABLE. Set by `enrichVideo` when ASR was
 *     skipped SOLELY because the shared daily budget
 *     (`lib/inspiration/asr-budget.ts`, 500 min/day) was exhausted. The row
 *     stays `enrichedAt IS NULL` and is re-claimed once the budget resets.
 *   - `unEnrichable` + `unEnrichableReason` — TERMINAL. Set only when
 *     `classifyEnrichError` returns a terminal verdict (content policy,
 *     unsupported media, persistent 4xx, 501).
 *
 * ─── Rule 3: enqueueing must be idempotent AND bounded over time ────────────
 *
 * BullMQ's `add()` with an existing jobId is a SILENT NO-OP — it XADDs a
 * `duplicated` event and returns the id without storing or queueing anything
 * (bullmq 5.80.2 `addStandardJob`; the full writeup lives on `videoMirrorJobId`
 * in `lib/queue.ts`). Because `removeOnFail` RETAINS the key, a static jobId
 * wedges a path permanently. {@link autoEnrichJobId} therefore uses the
 * already-proven **content hash + UTC date** shape from
 * `lib/scrape/refresh-public-creator.ts`:
 *
 *     <prefix>-<YYYY-MM-DD>-<sha256(sorted ids).slice(0,12)>
 *
 * Which gives exactly the two properties this feature needs:
 *   - WITHIN a UTC day, the same video set collapses to ONE job no matter how
 *     many producers fire — a re-scrape, a double-paste, and a retry are one
 *     enqueue, so a request storm is structurally impossible.
 *   - ACROSS days the key rotates, so a row that was budget-deferred yesterday
 *     is re-enqueueable today. The bound is therefore **≤ 1 job per video-set
 *     per UTC day**, which is what the enqueue-count-over-simulated-time tests
 *     assert.
 */
import { createHash } from "node:crypto";
import { utcDateKey } from "@/lib/date-utc";
import { isScrapablePlatform } from "@/lib/platform-display";

/**
 * Platforms an enrichment job can do real work for.
 *
 * Kept as an explicit list (rather than inlining the predicate) so the
 * capability matrix is greppable from the policy that spends money on it:
 *
 * | platform  | scraper                    | mediaUrl at scrape | ASR possible |
 * |-----------|----------------------------|--------------------|--------------|
 * | INSTAGRAM | RapidAPI instagram-looter2 | yes (9,930/10,135) | yes          |
 * | TIKTOK    | RapidAPI tiktok-api23      | no — Akamai 403    | caption-only |
 * | YOUTUBE   | YouTube Data API v3        | no — no media file | caption-only |
 * | FACEBOOK  | **none**                   | n/a                | **never**    |
 *
 * TikTok and YouTube are included deliberately even though they yield no
 * transcript today:
 * the enrich pass still writes a caption embedding (~$0.00002) that the
 * pgvector retrieval path needs, and the mediaUrl gap is a *mirror* concern
 * (`lib/inspiration/video-mirror.ts`, "mirror on first play, never in bulk"),
 * not an enrichment one. Resolving TikTok media URLs at ingest would add one
 * metered `tiktok-api23` call PER VIDEO — explicitly rejected in
 * `lib/scrape/tiktok-inspiration.ts` as ~15x spend — and this module never
 * does it.
 */
export const ENRICHABLE_PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const;

/**
 * True when queueing enrichment for a row on `platform` can possibly do work.
 *
 * Case-insensitive and null-safe: an unknown / missing platform answers
 * `false` (fail CLOSED — never spend on a row we can't classify).
 */
export function isEnrichablePlatform(
  platform: string | null | undefined,
): boolean {
  if (!platform) return false;
  const upper = platform.toUpperCase();
  return (ENRICHABLE_PLATFORMS as readonly string[]).includes(upper);
}

/**
 * Why an auto-enrich enqueue did or did not happen. Returned rather than
 * logged-and-swallowed so call sites and tests can assert on the decision
 * instead of scraping console output.
 */
export type AutoEnrichDecision =
  /** Enqueue it. */
  | { enqueue: true; jobId: string; videoIds: string[] }
  /** Nothing new was created — the common no-op on a re-scrape. */
  | { enqueue: false; reason: "no-videos" }
  /** Platform has no scraper/enricher — see {@link isEnrichablePlatform}. */
  | { enqueue: false; reason: "platform-not-enrichable"; platform: string }
  /** Caller already knows the row is finished or permanently dead. */
  | { enqueue: false; reason: "already-resolved" };

/** Inputs to {@link planAutoEnrich}. */
export interface AutoEnrichPlanInput {
  /**
   * jobId namespace identifying the producer + its subject, e.g.
   * `rotation-enrich-<creatorId>` or `reference-enrich-<platform>`. The UTC
   * date and content hash are appended by {@link autoEnrichJobId}.
   */
  jobIdPrefix: string;
  /** Platform of the rows. A single batch is always one platform. */
  platform: string | null | undefined;
  /** Ids of rows that should be enriched. Duplicates are collapsed. */
  videoIds: readonly string[];
  /**
   * Set by callers that hold the row's state (e.g. the reference-from-url
   * upsert, which selects `enrichedAt`/`unEnrichable` back). `true` means the
   * row is already enriched or terminally dead, so there is nothing to queue.
   * Omitted by batch producers, which only ever pass BRAND-NEW row ids.
   */
  alreadyResolved?: boolean;
  /** Injectable clock so a test can sit either side of a UTC day boundary. */
  now?: Date;
}

/**
 * Decide whether to enqueue, and with what jobId. Pure — no Redis, no DB, no
 * clock of its own.
 *
 * Order matters: `no-videos` is checked FIRST because it is the overwhelmingly
 * common case (every re-scrape that found nothing new) and must never be
 * reported as a platform rejection in logs.
 */
export function planAutoEnrich(
  input: AutoEnrichPlanInput,
): AutoEnrichDecision {
  const videoIds = [...new Set(input.videoIds)].filter(
    (id) => typeof id === "string" && id.length > 0,
  );
  if (videoIds.length === 0) return { enqueue: false, reason: "no-videos" };

  if (input.alreadyResolved) {
    return { enqueue: false, reason: "already-resolved" };
  }

  if (!isEnrichablePlatform(input.platform)) {
    return {
      enqueue: false,
      reason: "platform-not-enrichable",
      platform: String(input.platform ?? "UNKNOWN"),
    };
  }

  return {
    enqueue: true,
    jobId: autoEnrichJobId(input.jobIdPrefix, videoIds, input.now),
    videoIds,
  };
}

/**
 * Deterministic `<prefix>-<UTC date>-<12 hex>` jobId. See "Rule 3" above for
 * why both halves of the suffix are load-bearing.
 *
 * The hash is over the SORTED, de-duplicated id list, so producers that
 * discover the same rows in a different order still collapse to one job.
 */
export function autoEnrichJobId(
  prefix: string,
  videoIds: readonly string[],
  now: Date = new Date(),
): string {
  const hash = createHash("sha256")
    .update([...new Set(videoIds)].sort().join(","))
    .digest("hex")
    .slice(0, 12);
  return `${prefix}-${utcDateKey(now)}-${hash}`;
}

/**
 * Hard cap on how long a caller will wait for the enqueue.
 *
 * NOT a latency budget we expect to spend — a warm Redis `add()` is a single
 * round trip. It exists because the PRODUCER connection deliberately leaves
 * ioredis's offline queue enabled and sets no `maxRetriesPerRequest` (see
 * `lib/redis-connection.ts`): when Redis is unreachable, `add()` does not
 * reject, it stays PENDING across reconnect attempts. Awaiting that unbounded
 * would hang a user-facing paste request — and, worse, hang the scrape worker's
 * per-creator loop — for the whole outage. Same value and same reasoning as
 * `VIDEO_MIRROR_ENQUEUE_TIMEOUT_MS` in `lib/queue.ts`.
 *
 * Losing this race is safe by construction: the row keeps `enrichedAt = null`,
 * so the 15-minute recurring poll (for in-scope creators) or the next
 * producer/backfill run (for strays) picks it up. Enrichment latency degrades;
 * correctness does not.
 */
export const AUTO_ENRICH_ENQUEUE_TIMEOUT_MS = 1_000;

/**
 * Race a never-rejecting enqueue against {@link AUTO_ENRICH_ENQUEUE_TIMEOUT_MS}.
 *
 * Shared by both queue producers. Returns `true` only when Redis actually
 * accepted the job. NEVER throws and NEVER leaves an unhandled rejection
 * behind — a late Redis error arriving after the timeout is consumed by the
 * inner `.catch`, because in this repo an unhandled rejection turns a
 * fully-green vitest run into `Errors 1 error` and exit 1.
 *
 * If the timeout wins, the underlying `add()` is left running: a late arrival
 * is harmless and in fact desirable, because the jobId is deterministic, so it
 * is still exactly one job.
 */
export async function raceEnqueue(
  add: () => Promise<unknown>,
  onError: (err: unknown) => void,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const accepted = (async () => add())()
      .then(() => true)
      .catch((err: unknown) => {
        onError(err);
        return false;
      });

    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), AUTO_ENRICH_ENQUEUE_TIMEOUT_MS);
      // Never hold a serverless invocation (or a vitest worker) open on this.
      if (typeof timer === "object" && typeof timer.unref === "function") {
        timer.unref();
      }
    });

    return await Promise.race([accepted, timedOut]);
  } catch (err) {
    // Only reachable if `add` throws synchronously (e.g. a closed queue).
    onError(err);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Guard asserting the enrichment gate has not silently drifted from the
 * scrape-capability gate the admin **NO SCRAPER** badge renders from.
 *
 * Exported (rather than living only in the test) so the invariant is
 * documented where the policy is, and so a future read-only enricher has one
 * obvious place to record a deliberate divergence.
 */
export function enrichableMatchesScrapable(platform: string): boolean {
  return isEnrichablePlatform(platform) === isScrapablePlatform(platform);
}
