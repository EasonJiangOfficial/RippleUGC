/**
 * Drain the un-transcripted popular-creator backlog by re-scraping each row's
 * CURRENT media URL (single-post looter2 /post, "bulk" tier) and retrying ASR
 * once — the same recovery path as the durable worker fix. Selects
 * `transcript IS NULL` popular rows INCLUDING soft-retired ones (the sanctioned
 * exception to the refresh workers' `retiredAt: null` scope).
 *
 * See lib/inspiration/backfill-transcripts.ts for the per-row decision matrix
 * and lib/inspiration/transcript-recovery.ts for the recovery ceiling (deleted
 * posts are unrecoverable → marked unEnrichable).
 *
 * Usage
 * ─────
 *   # CANARY FIRST — sample 25 rows, dry-run, report the recovery rate:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-transcripts.ts --canary
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-transcripts.ts --canary 50
 *
 *   # Full drain, throttled (default 25 rows/batch, 60s between batches):
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-transcripts.ts --limit 2000
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-transcripts.ts \
 *     --limit 2000 --batch-size 25 --batch-delay 60000
 *
 * Flags
 * ─────
 *   --canary [N]       Dry-run over a sample of N rows (default 25). Reports the
 *                      recovery rate; commits NOTHING. Run this before a full drain.
 *   --dry-run          No DB writes, but scrape + ASR still run (measure only).
 *   --limit N          Total rows processed this run (default 500).
 *   --batch-size N     Rows per batch (default 25).
 *   --batch-delay MS   Delay between batches in ms (default 60000).
 *   --platform P       INSTAGRAM (default) | TIKTOK. Only IG is recoverable.
 *   --asr-minutes-per-row N
 *                      Conservative ASR-minute estimate reserved against the
 *                      shared daily budget per row (default 2 — stopgap until a
 *                      real per-clip duration exists; task #63). 0 disables it.
 *   --max-asr-minutes N
 *                      Hard cap on total ESTIMATED ASR minutes for THIS run; the
 *                      drain stops (resumable) once the next row would exceed it.
 *
 * Resumable: safe to stop (Ctrl-C) and re-run — completed / dead-lettered rows
 * are skipped. Output: a single SUMMARY JSON line + a human-readable copy.
 */
import "dotenv/config";
import {
  runTranscriptBackfill,
  type BackfillPlatform,
} from "@/lib/inspiration/backfill-transcripts";

interface CliArgs {
  canary?: number;
  canaryEnabled: boolean;
  dryRun: boolean;
  limit?: number;
  batchSize?: number;
  batchDelayMs?: number;
  platform?: BackfillPlatform;
  asrMinutesPerRow?: number;
  maxAsrMinutes?: number;
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
    throw new Error(`${flag} expects a positive integer, got ${raw}`);
  }
  return n;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { canaryEnabled: false, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--canary") {
      args.canaryEnabled = true;
      // Optional numeric sample follows; default handled downstream.
      const next = argv[i + 1];
      if (next !== undefined && /^\d+$/.test(next)) {
        args.canary = parsePositiveInt(next, "--canary");
        i++;
      }
    } else if (a === "--dry-run") {
      args.dryRun = true;
    } else if (a === "--limit") {
      args.limit = parsePositiveInt(argv[++i], "--limit");
    } else if (a === "--batch-size") {
      args.batchSize = parsePositiveInt(argv[++i], "--batch-size");
    } else if (a === "--batch-delay") {
      const raw = argv[++i];
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error(`--batch-delay expects a non-negative number, got ${raw}`);
      }
      args.batchDelayMs = n;
    } else if (a === "--platform") {
      const p = argv[++i];
      if (p !== "INSTAGRAM" && p !== "TIKTOK") {
        throw new Error(`--platform expects INSTAGRAM or TIKTOK, got ${p}`);
      }
      args.platform = p;
    } else if (a === "--asr-minutes-per-row") {
      args.asrMinutesPerRow = parsePositiveInt(argv[++i], "--asr-minutes-per-row");
    } else if (a === "--max-asr-minutes") {
      args.maxAsrMinutes = parsePositiveInt(argv[++i], "--max-asr-minutes");
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(
        "Usage: backfill-transcripts.ts [--canary [N]] [--dry-run] " +
          "[--limit N] [--batch-size N] [--batch-delay MS] " +
          "[--platform INSTAGRAM|TIKTOK] [--asr-minutes-per-row N] " +
          "[--max-asr-minutes N]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  const summary = await runTranscriptBackfill({
    ...(args.canaryEnabled
      ? { canarySample: args.canary ?? 25 }
      : {}),
    ...(args.dryRun ? { dryRun: true } : {}),
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
    ...(args.batchSize !== undefined ? { batchSize: args.batchSize } : {}),
    ...(args.batchDelayMs !== undefined
      ? { batchDelayMs: args.batchDelayMs }
      : {}),
    ...(args.platform !== undefined ? { platform: args.platform } : {}),
    ...(args.asrMinutesPerRow !== undefined
      ? { asrMinutesPerRow: args.asrMinutesPerRow }
      : {}),
    ...(args.maxAsrMinutes !== undefined
      ? { maxAsrMinutes: args.maxAsrMinutes }
      : {}),
  });

  process.stdout.write(`SUMMARY ${JSON.stringify(summary)}\n`);
  process.stdout.write(
    `[backfill-transcripts] scanned=${summary.scanned} ` +
      `recovered=${summary.recovered} cacheHits=${summary.cacheHits} ` +
      `storedUrlWorked=${summary.storedUrlWorked} ` +
      `freshUrlObtained=${summary.freshUrlObtained} dead=${summary.dead} ` +
      `stillUnfetchable=${summary.stillUnfetchable} transient=${summary.transient} ` +
      `unsupported=${summary.unsupported} storedNoSpeech=${summary.storedNoSpeech} ` +
      `markedUnEnrichable=${summary.markedUnEnrichable} ` +
      `estimatedAsrMinutes=${summary.estimatedAsrMinutes} ` +
      `recoveryRatePct=${summary.recoveryRatePct} deadRatePct=${summary.deadRatePct} ` +
      `backlogTotal=${summary.backlogTotal} ` +
      `expectedScrapeCallsForFullBacklog=${summary.expectedScrapeCallsForFullBacklog} ` +
      `dryRun=${summary.dryRun} stoppedEarly=${summary.stoppedEarly}` +
      (summary.stopReason ? ` stopReason=${summary.stopReason}` : "") +
      "\n",
  );
}

main()
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[backfill-transcripts] FATAL: ${msg}\n`);
    process.exit(1);
  })
  .finally(() => {
    // Force-exit so long-lived Prisma + Redis connections don't keep node alive.
    process.exit(0);
  });
