/**
 * Transcript backfill for the un-transcripted popular-creator backlog.
 *
 * Why this exists
 * ───────────────
 * ~1.9k `PublicCreatorVideo` rows for popular creators are `transcript IS NULL`
 * with `enrichedAt IS NOT NULL` — they were processed once, hit a media-fetch
 * 403 (expired IG CDN URL), and got stamped enriched with no transcript. The
 * daily enrich worker filters `enrichedAt IS NULL`, so it never revisits them;
 * ~1.9k are also soft-`retiredAt`, so the refresh workers (which filter
 * `retiredAt: null`) never refresh their URLs either. They are invisible to
 * every recurring loop.
 *
 * This is the SANCTIONED exception: an explicit, bounded, resumable drain that
 * selects `transcript IS NULL` popular rows INCLUDING retired ones, and runs
 * each through the SAME path as the durable worker fix — `enrichVideo` with the
 * re-scrape-on-403 recovery override (lib/inspiration/transcript-recovery.ts).
 * The daily loop's own filters are left untouched.
 *
 * Guarantees
 * ──────────
 *  - THROTTLED + BATCHED: `batchSize` rows per DB fetch, `batchDelayMs` between
 *    batches, single-post scrapes at the "bulk" looter2 budget tier — spreads
 *    the scrape load over hours and never bursts the provider.
 *  - RESUMABLE / IDEMPOTENT: selection excludes rows already done (transcript
 *    set) or dead-lettered (unEnrichable). A stop/restart resumes naturally;
 *    within a run a cursor advances past rows left transient/unsupported so they
 *    are not reprocessed this pass (they retry on the NEXT run).
 *  - DRY-RUN / CANARY: `dryRun` performs the scrape + ASR (to MEASURE recovery)
 *    but writes NOTHING. `canarySample` forces dry-run over a small sample and
 *    reports the recovery rate so the full drain can be authorised on evidence.
 *  - COST PREDICTABILITY: the summary reports the full backlog size and the
 *    expected single-post scrape-call count for a full drain (≤ 1 per row).
 *  - ASR BUDGET METERING (R7 + Finding 2 + task #63): the drain reserves a
 *    CONSERVATIVE per-row minute estimate (`asrMinutesPerRow`, default 2) against
 *    the shared DAILY ASR budget BEFORE each row (so a large `--limit` drain
 *    contributes its own consumption and is stopped by the daily cap), then
 *    SETTLES that reservation against real consumption: RELEASE for any row that
 *    consumed no real ASR — cache hit, dead / unsupported / no-media, scrape- or
 *    ASR-transient, still-unfetchable fresh URL, or a thrown row; RECONCILE to
 *    Groq's real reported audio duration for a row that transcribed (task #63 now
 *    supplies the real per-clip length post-transcribe, so the shared counter —
 *    which the LIVE enrich worker also reads — reflects TRUE minutes instead of
 *    the flat upper-bound estimate). A definitively-silent clip processed audio
 *    of unknown length, so it keeps the estimate. The upfront estimate remains
 *    the GATE (and the operator-facing per-run `--max-asr-minutes` cap stays on
 *    the conservative estimate); only the shared DAILY reservation is reconciled
 *    to real minutes.
 *
 * Pure data layer — no CLI parsing. `scripts/backfill-transcripts.ts` wraps it.
 */
import { prisma } from "@/lib/prisma";
import {
  enrichVideo,
  writePublicCreatorVideoEmbedding,
  type EnrichableVideo,
} from "@/lib/inspiration/enrich";
import {
  recoverAwareTranscribe,
  defaultMarkUnEnrichable,
  RECOVERY_REASON,
  type RecoverAndRetryDeps,
  type RecoveryResult,
} from "@/lib/inspiration/transcript-recovery";
import {
  assertWithinDailyAsrBudget,
  reserveDailyAsrBudget,
} from "@/lib/inspiration/asr-budget";

/** Platforms the single-post re-scrape recovery supports (IG only today). */
export type BackfillPlatform = "INSTAGRAM" | "TIKTOK";

/**
 * An ASR-minute reservation (R7 + Finding 2). `allowed` gates whether the row may
 * proceed under the daily cap; `release()` REFUNDS the reserved minutes when the
 * row turns out to consume no real ASR, so the shared daily counter reflects real
 * consumption. Structurally compatible with `AsrBudgetReservation` from
 * `lib/inspiration/asr-budget.ts` (the production default forwards its handle).
 */
export interface AsrMinuteReservation {
  allowed: boolean;
  release: () => Promise<void>;
  /**
   * Reconcile the reserved (conservative upfront estimate) minutes to the REAL
   * audio length Groq reported for the row, once known — so the shared daily
   * counter reflects true consumption instead of the upper-bound estimate.
   * Optional (dry-run / injected test reservations may omit it); the default
   * forwards `AsrBudgetReservation.reconcile`. Called only for a row that
   * actually consumed ASR and reported a positive duration.
   */
  reconcile?: (actualSec: number) => Promise<void>;
}

/** One backlog row, as loaded for processing. */
export interface BacklogRow {
  id: string;
  caption: string | null;
  mediaUrl: string | null;
  transcript: string | null;
  platform: string | null;
  postUrl: string | null;
  platformVideoId: string | null;
}

interface Logger {
  log: (msg: string) => void;
  warn: (msg: string) => void;
}

export interface TranscriptBackfillOptions {
  /** Total cap on rows processed this run. Default 500. */
  limit?: number;
  /** Rows fetched + processed per batch. Default 25. */
  batchSize?: number;
  /** Delay between batches (ms) to spread scrape load. Default 60_000. */
  batchDelayMs?: number;
  /** No DB writes — scrape + ASR still run so the recovery rate is measurable. */
  dryRun?: boolean;
  /**
   * Canary mode: force dry-run over a sample of this many rows (default 25 when
   * set without a value) and report the recovery rate WITHOUT committing.
   */
  canarySample?: number;
  /** Creator platform to drain. Default INSTAGRAM (the only recoverable one). */
  platform?: BackfillPlatform;

  // ── Injectable seams (production leaves these undefined) ──
  /** Load one batch of candidates. Default = prisma cursor query. */
  loadBatch?: (
    cursorId: string | null,
    take: number,
    platform: BackfillPlatform,
  ) => Promise<BacklogRow[]>;
  /** Count the full backlog (for extrapolation). Default = prisma count. */
  countBacklog?: (platform: BackfillPlatform) => Promise<number>;
  /** Recovery deps (scraper / transcriber / writers) threaded to enrichVideo. */
  recoveryDeps?: RecoverAndRetryDeps;
  /** Per-batch ASR budget circuit-breaker. Default = assertWithinDailyAsrBudget(0). */
  checkAsrBudget?: () => Promise<boolean>;
  /**
   * Conservative per-row ASR-minute estimate reserved against the shared DAILY
   * ASR budget BEFORE each row is processed (R7). This is the stopgap that lets
   * the backfill meter its OWN consumption: there is no real per-clip duration
   * yet (task #63 — `videoDurationSec` is hardcoded to 0 worker-wide), so we
   * reserve a safe upper bound per row instead of the true minutes. Default 2
   * (a short IG reel is well under 2 min of audio). Set 0 to disable metering.
   */
  asrMinutesPerRow?: number;
  /**
   * Operator hard cap (R7) on total ESTIMATED ASR minutes for THIS run. When the
   * next row's estimate would push the run total over this cap, the drain stops
   * cleanly (resumable on the next run). Undefined = no per-run cap (the daily
   * budget is still enforced via `reserveAsrMinutes`).
   */
  maxAsrMinutes?: number;
  /**
   * Injectable ASR reservation seam (R7 + Finding 2). Given the per-row minute
   * estimate, returns a reservation: `allowed` says whether it fit under the
   * daily cap, and `release()` refunds it when the row consumed no real ASR.
   * Default reserves against the shared daily ASR budget (`reserveDailyAsrBudget`,
   * forwarding its refund handle); in dry-run / canary the default is a no-op that
   * always allows and refunds nothing, so a measurement pass never consumes real
   * budget.
   */
  reserveAsrMinutes?: (minutes: number) => Promise<AsrMinuteReservation>;
  logger?: Logger;
  sleep?: (ms: number) => Promise<void>;
}

export interface TranscriptBackfillSummary {
  scanned: number;
  /** enrichVideo cross-table cache short-circuit (free transcript). */
  cacheHits: number;
  /** Stored URL still worked — transcribed without any re-scrape. */
  storedUrlWorked: number;
  /** Re-scrape returned a live URL AND the retry transcribed. */
  recovered: number;
  /** Re-scrape returned a live URL but the clip had no speech (dead-lettered). */
  recoveredNoSpeech: number;
  /** Stored URL fetched fine but the clip had no speech (dead-lettered, no re-scrape). */
  storedNoSpeech: number;
  /** Re-scrape returned a live URL but ASR still couldn't fetch it (dead-lettered). */
  stillUnfetchable: number;
  /** Post gone / no media — dead-lettered. */
  dead: number;
  /** Scrape or ASR transient — left for the next run. */
  transient: number;
  /** Non-IG / missing postUrl — left as-is. */
  unsupported: number;
  /** Rows with no transcript and no recovery decision (empty/error stored URL). */
  otherNoTranscript: number;
  /** Rows flipped to unEnrichable this run. */
  markedUnEnrichable: number;
  /** Total ESTIMATED ASR minutes reserved this run (R7 — conservative upper bound). */
  estimatedAsrMinutes: number;
  /** Re-scrapes that returned a live URL (recovered + noSpeech + stillUnfetchable). */
  freshUrlObtained: number;
  dryRun: boolean;
  stoppedEarly: boolean;
  stopReason?: string;
  /** Full backlog size (count of transcript-null popular rows). */
  backlogTotal: number;
  /** Expected single-post scrape calls for a FULL drain (≤ 1 per row). */
  expectedScrapeCallsForFullBacklog: number;
  /** recovered / scanned as a percentage — the canary headline. Null if scanned 0. */
  recoveryRatePct: number | null;
  /** dead / scanned as a percentage — the unrecoverable ceiling signal. */
  deadRatePct: number | null;
}

const DEFAULT_LIMIT = 500;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_BATCH_DELAY_MS = 60_000;
const DEFAULT_CANARY_SAMPLE = 25;
/**
 * Conservative default per-row ASR-minute estimate (R7). A short IG reel is well
 * under 2 minutes of audio; this is a safe upper bound reserved before each row
 * until task #63 provides a real per-clip duration. Over-estimating errs toward
 * stopping the drain SOONER, which is the safe direction for a cost guard.
 */
const DEFAULT_ASR_MINUTES_PER_ROW = 2;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The backlog selection — the single source of truth for both the batch loader
 * and the count. `transcript: null` + popular + not-yet-dead-lettered, INCLUDING
 * retired rows (retiredAt is deliberately NOT filtered — this backfill is the
 * sanctioned exception to the refresh workers' `retiredAt: null` scope).
 */
function backlogWhere(platform: BackfillPlatform) {
  return {
    transcript: null,
    unEnrichable: false,
    creator: { isPopular: true, platform },
  } as const;
}

async function defaultLoadBatch(
  cursorId: string | null,
  take: number,
  platform: BackfillPlatform,
): Promise<BacklogRow[]> {
  const rows = await prisma.publicCreatorVideo.findMany({
    where: backlogWhere(platform),
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take,
    ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    select: {
      id: true,
      caption: true,
      mediaUrl: true,
      transcript: true,
      postUrl: true,
      platformVideoId: true,
      creator: { select: { platform: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    caption: r.caption,
    mediaUrl: r.mediaUrl,
    transcript: r.transcript,
    platform: r.creator?.platform ?? null,
    postUrl: r.postUrl,
    platformVideoId: r.platformVideoId,
  }));
}

function defaultCountBacklog(platform: BackfillPlatform): Promise<number> {
  return prisma.publicCreatorVideo.count({ where: backlogWhere(platform) });
}

/**
 * Drain (a bounded slice of) the un-transcripted popular-creator backlog through
 * the re-scrape-on-403 recovery path. Returns a summary suitable for a canary
 * decision or an ops log.
 */
export async function runTranscriptBackfill(
  options: TranscriptBackfillOptions = {},
): Promise<TranscriptBackfillSummary> {
  const isCanary = options.canarySample !== undefined;
  const dryRun = options.dryRun === true || isCanary;
  const platform: BackfillPlatform = options.platform ?? "INSTAGRAM";
  const limit = isCanary
    ? Math.max(1, options.canarySample ?? DEFAULT_CANARY_SAMPLE)
    : options.limit ?? DEFAULT_LIMIT;
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
  const batchDelayMs = options.batchDelayMs ?? DEFAULT_BATCH_DELAY_MS;
  const logger = options.logger ?? {
    log: (m: string) => console.log(m),
    warn: (m: string) => console.warn(m),
  };
  const sleep = options.sleep ?? defaultSleep;
  const loadBatch = options.loadBatch ?? defaultLoadBatch;
  const countBacklog = options.countBacklog ?? defaultCountBacklog;
  const checkAsrBudget =
    options.checkAsrBudget ?? (() => assertWithinDailyAsrBudget(0));
  // R7: per-row conservative ASR-minute estimate + reservation seam. In dry-run
  // the default reservation is a no-op (a canary measures without consuming real
  // budget); a live drain reserves against the shared daily ASR counter so it
  // contributes its own consumption and is stopped by the daily cap.
  const asrMinutesPerRow = Math.max(
    0,
    options.asrMinutesPerRow ?? DEFAULT_ASR_MINUTES_PER_ROW,
  );
  const maxAsrMinutes = options.maxAsrMinutes;
  const reserveAsrMinutes: (minutes: number) => Promise<AsrMinuteReservation> =
    options.reserveAsrMinutes ??
    (dryRun
      ? async () => ({
          allowed: true,
          release: async () => {},
          reconcile: async () => {},
        })
      : async (minutes: number) => {
          const reservation = await reserveDailyAsrBudget(minutes * 60);
          return {
            allowed: reservation.allowed,
            release: reservation.release,
            // Forward the real reconcile handle so a processed row's booking is
            // corrected from the estimate to Groq's actual reported duration.
            reconcile: reservation.reconcile,
          };
        });

  const backlogTotal = await countBacklog(platform);

  const summary: TranscriptBackfillSummary = {
    scanned: 0,
    cacheHits: 0,
    storedUrlWorked: 0,
    recovered: 0,
    recoveredNoSpeech: 0,
    storedNoSpeech: 0,
    stillUnfetchable: 0,
    dead: 0,
    transient: 0,
    unsupported: 0,
    otherNoTranscript: 0,
    markedUnEnrichable: 0,
    estimatedAsrMinutes: 0,
    freshUrlObtained: 0,
    dryRun,
    stoppedEarly: false,
    backlogTotal,
    expectedScrapeCallsForFullBacklog: backlogTotal,
    recoveryRatePct: null,
    deadRatePct: null,
  };

  logger.log(
    `[backfill-transcripts] platform=${platform} dryRun=${dryRun} ` +
      `canary=${isCanary} limit=${limit} batchSize=${batchSize} ` +
      `batchDelayMs=${batchDelayMs} backlogTotal=${backlogTotal}`,
  );

  // Per-row recovery decision, captured by the onDecision hook below.
  let lastDecision: RecoveryResult | null = null;

  // Build the recovery deps once. In dry-run every writer is a no-op; the
  // scrape + ASR still run so the recovery rate is measured honestly.
  const baseRecoveryDeps: RecoverAndRetryDeps = { ...(options.recoveryDeps ?? {}) };
  const userOnDecision = baseRecoveryDeps.onDecision;
  baseRecoveryDeps.onDecision = (r) => {
    lastDecision = r;
    userOnDecision?.(r);
  };
  // Groq's real reported audio length for the row currently being processed,
  // captured so its ASR reservation can be reconciled from the conservative
  // upfront estimate down to actual minutes (task #63: real per-clip duration
  // now exists post-transcribe). `undefined` = no ASR reported a duration this
  // row. Reset per row below; composed with any caller-provided onAsrDuration.
  let capturedAsrDurationSec: number | null | undefined;
  const userOnAsrDuration = baseRecoveryDeps.onAsrDuration;
  baseRecoveryDeps.onAsrDuration = (sec) => {
    capturedAsrDurationSec = sec;
    userOnAsrDuration?.(sec);
  };
  if (dryRun) {
    baseRecoveryDeps.persistMediaUrl = async () => {};
    baseRecoveryDeps.markUnEnrichable = async () => {};
  }

  // Every POSITIVELY-permanent dead-letter (no-speech AND dead/no-media) is
  // performed by the backfill POST-settle (never mid-flow inside
  // recoverAwareTranscribe / recoverAndRetryTranscript), so a transient downstream
  // enrichVideo failure leaves the row retryable instead of stranded. Resolve the
  // writer once — the injected/dry-run no-op when present, else the prisma default.
  const markUnEnrichableWriter =
    baseRecoveryDeps.markUnEnrichable ?? defaultMarkUnEnrichable;

  const noop = async () => {};

  let cursorId: string | null = null;
  let processed = 0;
  let stopDrain = false;

  while (processed < limit && !stopDrain) {
    if (!(await checkAsrBudget())) {
      summary.stoppedEarly = true;
      summary.stopReason = "asr-budget-exhausted";
      logger.warn(
        "[backfill-transcripts] ASR daily budget exhausted — stopping; resume on the next run",
      );
      break;
    }

    const take = Math.min(batchSize, limit - processed);
    const rows = await loadBatch(cursorId, take, platform);
    if (rows.length === 0) break;

    for (const row of rows) {
      // R7: per-run estimated-minutes hard cap (operator-facing). Checked BEFORE
      // reserving so an over-cap run stops without consuming this row's estimate;
      // the row is left unprocessed (cursor not advanced) → retried next run.
      if (
        asrMinutesPerRow > 0 &&
        maxAsrMinutes !== undefined &&
        summary.estimatedAsrMinutes + asrMinutesPerRow > maxAsrMinutes
      ) {
        summary.stoppedEarly = true;
        summary.stopReason = "asr-run-cap-reached";
        logger.warn(
          `[backfill-transcripts] per-run ASR cap reached ` +
            `(${summary.estimatedAsrMinutes}/${maxAsrMinutes} est. min) — stopping; resume on the next run`,
        );
        stopDrain = true;
        break;
      }

      // R7: reserve this row's conservative estimate against the shared DAILY
      // ASR budget. A denied reservation means the daily cap would be exceeded —
      // the reservation is already rolled back, so stop cleanly (resumable). The
      // handle is captured so Finding 2's post-settle release can refund a row
      // that consumed no real ASR.
      let reservation: AsrMinuteReservation = {
        allowed: true,
        release: async () => {},
      };
      if (asrMinutesPerRow > 0) {
        reservation = await reserveAsrMinutes(asrMinutesPerRow);
        if (!reservation.allowed) {
          summary.stoppedEarly = true;
          summary.stopReason = "asr-budget-exhausted";
          logger.warn(
            "[backfill-transcripts] daily ASR budget exhausted mid-drain — stopping; resume on the next run",
          );
          stopDrain = true;
          break;
        }
        summary.estimatedAsrMinutes += asrMinutesPerRow;
      }

      cursorId = row.id;
      processed++;
      summary.scanned++;
      lastDecision = null;
      capturedAsrDurationSec = undefined;

      // Finding 2: whether this row actually consumed real ASR (Groq processed
      // audio). Rows that did not must refund their reservation post-settle so
      // the shared daily counter reflects real consumption. A thrown row (below)
      // committed no successful ASR, so it stays false.
      let consumedAsr = false;

      try {
        const video: EnrichableVideo = {
          id: row.id,
          caption: row.caption,
          mediaUrl: row.mediaUrl,
          transcript: row.transcript,
          platform: row.platform,
          platformVideoId: row.platformVideoId,
          postUrl: row.postUrl,
        };

        const res = await enrichVideo(
          video,
          {
            persistScalars: dryRun
              ? noop
              : async ({ transcript, hook, format, enrichedAt }) => {
                  await prisma.publicCreatorVideo.update({
                    where: { id: row.id },
                    data: { transcript, hook, format, enrichedAt },
                  });
                },
            persistEmbedding: dryRun
              ? noop
              : async (embedding) => {
                  await writePublicCreatorVideoEmbedding(row.id, embedding);
                },
          },
          { transcribe: (v) => recoverAwareTranscribe(v, baseRecoveryDeps) },
        );

        consumedAsr = rowConsumedAsr(
          res.skippedReason,
          res.hasTranscript,
          lastDecision,
        );
        tallyRow(summary, res.skippedReason, res.hasTranscript, lastDecision);

        // Finding 1 (stored no-speech) + Round 3 (recovered no-speech) + the
        // dead-branch fix: dead-letter a POSITIVELY-permanent row (no-speech OR a
        // gone/no-media post) AFTER it has fully settled — never mid-flow inside
        // recoverAwareTranscribe / recoverAndRetryTranscript — so a transient
        // downstream enrichVideo failure (which would have thrown above, skipping
        // this) leaves the row retryable instead of stranded. All deferred
        // outcomes mark identically; the reason distinguishes them (stored-url
        // no-speech / re-scraped-url no-speech / post-gone / no-media). The
        // ambiguous `still-unfetchable` outcome is intentionally NOT deferred here
        // — it stays retryable. Best-effort: a failed mark just means a later drain
        // re-attempts the row.
        const deferredReason = deferredUnEnrichableReason(lastDecision);
        if (deferredReason) {
          try {
            await markUnEnrichableWriter(row.id, deferredReason);
            summary.markedUnEnrichable++;
          } catch (markErr) {
            logger.warn(
              `[backfill-transcripts] post-settle unEnrichable mark failed for ${row.id}: ` +
                (markErr instanceof Error ? markErr.message : String(markErr)),
            );
          }
        }
      } catch (err) {
        summary.transient++;
        logger.warn(
          `[backfill-transcripts] row ${row.id} threw (left for next run): ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }

      // Finding 2 + task #63: settle the reservation against REAL consumption.
      //  - No real ASR → refund, so the shared daily counter is not over-booked
      //    (which would starve the live worker's transcription for the rest of
      //    the UTC day).
      //  - Consumed real ASR AND Groq reported a duration → reconcile the
      //    conservative upfront estimate DOWN (or up) to the true minutes, so the
      //    shared daily counter reflects real consumption instead of the flat
      //    estimate. A consumed row with no reported duration (a silent clip)
      //    keeps the estimate. The per-run `estimatedAsrMinutes` tally is left at
      //    the estimate on purpose — the operator-facing per-run cap stays
      //    conservative; only the shared DAILY reservation is reconciled to real.
      if (asrMinutesPerRow > 0) {
        if (!consumedAsr) {
          await reservation.release();
          summary.estimatedAsrMinutes -= asrMinutesPerRow;
        } else if (
          typeof capturedAsrDurationSec === "number" &&
          capturedAsrDurationSec > 0
        ) {
          await reservation.reconcile?.(capturedAsrDurationSec);
        }
      }

      if (processed >= limit) break;
    }

    if (processed < limit && !stopDrain && rows.length === take) {
      await sleep(batchDelayMs);
    }
  }

  summary.freshUrlObtained =
    summary.recovered + summary.recoveredNoSpeech + summary.stillUnfetchable;
  summary.recoveryRatePct =
    summary.scanned > 0 ? round1((summary.recovered / summary.scanned) * 100) : null;
  summary.deadRatePct =
    summary.scanned > 0 ? round1((summary.dead / summary.scanned) * 100) : null;

  logger.log(`[backfill-transcripts] summary ${JSON.stringify(summary)}`);
  return summary;
}

/**
 * Did this row actually consume real ASR — i.e. did Groq fetch AND process audio
 * (Finding 2)? Only such rows should retain their reserved minutes against the
 * shared daily budget; every other outcome processed no audio and must refund.
 *
 * Consumed ⇔ a definitive audio-processed transcribe outcome:
 *   - `storedUrlWorked`  (stored URL → transcript),
 *   - `recovered`        (fresh URL → transcript),
 *   - `recovered-no-speech` / `stored-no-speech` (audio processed, but silent).
 * NOT consumed: cache hit / no-content (never transcribed), dead / unsupported /
 * scrape-transient / retry-transient / still-unfetchable (Groq never got the
 * bytes), and any stored URL that returned error/skipped (no transcript, no
 * decision).
 *
 * NOTE (divergence, logged as a concern): a silent clip DID process audio, so it
 * is billable ASR and is KEPT here — this differs from a looser reading that
 * treats "no speech" as zero cost. Keeping it is the cost-accurate, worker-safe
 * choice: under-counting real audio would let the worker over-run the real cap.
 */
function rowConsumedAsr(
  skippedReason: string | undefined,
  hasTranscript: boolean,
  decision: RecoveryResult | null,
): boolean {
  if (skippedReason === "cached" || skippedReason === "no-content") return false;
  if (decision) {
    switch (decision.decision) {
      case "recovered":
      case "recovered-no-speech":
      case "stored-no-speech":
        return true;
      default:
        // dead / unsupported / scrape-transient / retry-transient /
        // still-unfetchable — Groq never processed audio.
        return false;
    }
  }
  // No recovery decision → the stored URL transcribed directly. A transcript
  // means audio was processed; empty/error/skipped means it was not.
  return hasTranscript;
}

/**
 * If the settled row's recovery decision is a terminal, POSITIVELY-permanent
 * outcome whose dead-letter is DEFERRED to post-settle, return the
 * `unEnrichableReason` to write; otherwise null. All deferred paths defer
 * identically — the recovery core emits the decision with `markedUnEnrichable:false`
 * and writes NOTHING mid-flow; the backfill marks `unEnrichable` AFTER the row
 * settles so a transient downstream enrichVideo throw leaves it retryable:
 *   - `stored-no-speech`    (Finding 1) → the stored URL fetched but was silent;
 *   - `recovered-no-speech` (Round 3)   → a re-scraped URL fetched but was silent;
 *   - `dead`                → the post is positively gone (404 / private) or
 *     exposes no video CDN URL; the backfill re-selects on `transcript IS NULL`,
 *     so without the mark it would re-scrape a gone post every drain. The reason
 *     is carried on the decision (post-deleted-or-unavailable / scrape-returned-
 *     no-media) and written verbatim.
 * NOTE: `still-unfetchable` is deliberately NOT here — a fresh URL Groq still
 * can't fetch is ambiguous (geo / private / transient CDN 403), so it stays
 * retryable, never dead-lettered. Taken as a param so the check is not defeated
 * by the caller's control-flow narrowing of the closure-mutated `lastDecision`.
 */
function deferredUnEnrichableReason(decision: RecoveryResult | null): string | null {
  switch (decision?.decision) {
    case "stored-no-speech":
      return RECOVERY_REASON.NO_SPEECH_STORED;
    case "recovered-no-speech":
      return RECOVERY_REASON.NO_SPEECH;
    case "dead":
      return decision.reason ?? RECOVERY_REASON.DEAD;
    default:
      return null;
  }
}

/** Classify one processed row into the summary buckets. */
function tallyRow(
  summary: TranscriptBackfillSummary,
  skippedReason: string | undefined,
  hasTranscript: boolean,
  decision: RecoveryResult | null,
): void {
  if (skippedReason === "cached") {
    summary.cacheHits++;
    return;
  }

  if (decision) {
    if (decision.markedUnEnrichable) summary.markedUnEnrichable++;
    switch (decision.decision) {
      case "recovered":
        summary.recovered++;
        return;
      case "recovered-no-speech":
        summary.recoveredNoSpeech++;
        return;
      case "stored-no-speech":
        summary.storedNoSpeech++;
        return;
      case "still-unfetchable":
        summary.stillUnfetchable++;
        return;
      case "dead":
        summary.dead++;
        return;
      case "unsupported":
        summary.unsupported++;
        return;
      case "scrape-transient":
      case "retry-transient":
        summary.transient++;
        return;
    }
  }

  // No recovery decision fired (the stored URL never hit a media-fetch 403).
  if (hasTranscript) {
    summary.storedUrlWorked++;
  } else {
    // Stored URL returned empty/error/skipped, or transcription was skipped —
    // not dead-lettered, retryable on the next run.
    summary.otherNoTranscript++;
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
