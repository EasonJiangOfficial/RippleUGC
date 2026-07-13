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
 *  - ASR BUDGET METERING (R7): the drain reserves a CONSERVATIVE per-row minute
 *    estimate (`asrMinutesPerRow`, default 2) against the shared DAILY ASR
 *    budget BEFORE each row, so a large `--limit` drain contributes its own
 *    consumption and is stopped by the daily cap — instead of reading the
 *    counter while adding nothing. A per-run `--max-asr-minutes` hard cap stops
 *    the drain once the estimated total would exceed it. Stopgap until task #63
 *    supplies a real per-clip duration (`videoDurationSec` is 0 worker-wide),
 *    so the estimate is a safe upper bound, not the true minutes.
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
  type RecoverAndRetryDeps,
  type RecoveryResult,
} from "@/lib/inspiration/transcript-recovery";
import {
  assertWithinDailyAsrBudget,
  reserveDailyAsrBudget,
} from "@/lib/inspiration/asr-budget";

/** Platforms the single-post re-scrape recovery supports (IG only today). */
export type BackfillPlatform = "INSTAGRAM" | "TIKTOK";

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
   * Injectable ASR reservation seam (R7). Given the per-row minute estimate,
   * returns whether the reservation fit under the daily cap. Default reserves
   * against the shared daily ASR budget (`reserveDailyAsrBudget`); in dry-run /
   * canary the default is a no-op that always returns `true`, so a measurement
   * pass never consumes real budget.
   */
  reserveAsrMinutes?: (minutes: number) => Promise<boolean>;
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
  const reserveAsrMinutes =
    options.reserveAsrMinutes ??
    (dryRun
      ? async () => true
      : async (minutes: number) =>
          (await reserveDailyAsrBudget(minutes * 60)).allowed);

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
  if (dryRun) {
    baseRecoveryDeps.persistMediaUrl = async () => {};
    baseRecoveryDeps.markUnEnrichable = async () => {};
  }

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
      // ASR budget. A false result means the daily cap would be exceeded — the
      // reservation is already rolled back, so stop cleanly (resumable).
      if (asrMinutesPerRow > 0) {
        if (!(await reserveAsrMinutes(asrMinutesPerRow))) {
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

        tallyRow(summary, res.skippedReason, res.hasTranscript, lastDecision);
      } catch (err) {
        summary.transient++;
        logger.warn(
          `[backfill-transcripts] row ${row.id} threw (left for next run): ` +
            (err instanceof Error ? err.message : String(err)),
        );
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
