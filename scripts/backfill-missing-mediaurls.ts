/**
 * Re-scrape every PublicCreatorVideo / TrendVideo with mediaUrl = null AND
 * unEnrichable = false, then either fix the mediaUrl or mark the row
 * unEnrichable with an auditable reason.
 *
 * Outcomes per row (also see lib/inspiration/backfill-mediaurls.ts):
 *   - scrape succeeds + returns a mediaUrl → update row, leave
 *     unEnrichable=false so the enrich worker picks it up
 *   - scrape succeeds + still null mediaUrl → mark unEnrichable=true,
 *     reason="scrape-returned-no-media", checkedAt=now
 *   - scrape fails (post deleted / private / 404) → mark
 *     unEnrichable=true, reason="post-deleted-or-private", checkedAt=now
 *   - scrape throws transient error → record but do NOT mark
 *     unEnrichable; it'll be retried on the next backfill run
 *
 * Pacing: 2 s per row to avoid scrape API rate limits.
 *
 * Usage
 * ─────
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-missing-mediaurls.ts
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-missing-mediaurls.ts \
 *     --limit 100 --platform INSTAGRAM --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-missing-mediaurls.ts \
 *     --table TrendVideo
 *
 * Flags
 * ─────
 *   --limit N        Cap on rows processed per run (default 50).
 *   --dry-run        Logs decisions but doesn't write to the DB.
 *   --platform P     INSTAGRAM or TIKTOK — leave off to process all.
 *   --table T        PublicCreatorVideo (default) or TrendVideo.
 *
 * Output: per-row JSON log line + a final summary
 *   { scanned, fixed, markedUnEnrichable, errors, dryRun }.
 */
import "dotenv/config";
import {
  runBackfill,
  type BackfillPlatform,
  type BackfillTable,
} from "@/lib/inspiration/backfill-mediaurls";

interface CliArgs {
  limit?: number;
  dryRun: boolean;
  platform?: BackfillPlatform;
  table?: BackfillTable;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") {
      args.dryRun = true;
    } else if (a === "--limit") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`--limit expects a positive number, got ${argv[i]}`);
      }
      args.limit = n;
    } else if (a === "--platform") {
      const p = argv[++i];
      if (p !== "INSTAGRAM" && p !== "TIKTOK") {
        throw new Error(`--platform expects INSTAGRAM or TIKTOK, got ${p}`);
      }
      args.platform = p;
    } else if (a === "--table") {
      const t = argv[++i];
      if (t !== "PublicCreatorVideo" && t !== "TrendVideo") {
        throw new Error(
          `--table expects PublicCreatorVideo or TrendVideo, got ${t}`,
        );
      }
      args.table = t;
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(
        "Usage: backfill-missing-mediaurls.ts [--limit N] [--dry-run] " +
          "[--platform INSTAGRAM|TIKTOK] [--table PublicCreatorVideo|TrendVideo]\n",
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
  const summary = await runBackfill({
    limit: args.limit,
    dryRun: args.dryRun,
    platform: args.platform,
    table: args.table,
  });

  // Emit the summary as a single structured line + a human-readable copy so
  // both log aggregators and someone tailing in a terminal can grep it.
  process.stdout.write(`SUMMARY ${JSON.stringify(summary)}\n`);
  process.stdout.write(
    `[backfill-missing-mediaurls] scanned=${summary.scanned} ` +
      `fixed=${summary.fixed} markedUnEnrichable=${summary.markedUnEnrichable} ` +
      `errors=${summary.errors} dryRun=${summary.dryRun}\n`,
  );
}

main()
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[backfill-missing-mediaurls] FATAL: ${msg}\n`);
    process.exit(1);
  })
  .finally(() => {
    // Force-exit so the long-lived Prisma + Redis client connections don't
    // keep node alive after the work is done.
    process.exit(0);
  });
