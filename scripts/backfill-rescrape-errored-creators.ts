/**
 * One-shot backfill: re-scrape the public/inspiration creators that FAILED
 * the daily sync — those with a `scrapeError` set, or with zero recent videos
 * (nothing posted in the last 30 days) — EXCLUDING YouTube (its scrape path is
 * intentionally disabled; syncCreator() skips it).
 *
 * Why this exists
 * ───────────────
 * After the scraping bug is fixed, the creators that errored out (or whose
 * scrape silently returned nothing) stay stuck: the daily sync re-tries them
 * but at its slow once-a-day cadence, and a persistent `scrapeError` keeps
 * surfacing in the admin UI. This script targets ONLY the broken set and
 * re-runs them immediately, through the EXACT same code path the daily sync
 * uses (lib/popular-creator-sync.ts::syncCreator), so behaviour is identical:
 *   - same per-creator incremental scrape + upsert by (creatorId, platformVideoId)
 *   - same scrapeError clear-on-success / set-on-failure semantics
 *   - same 2-second per-creator pacing to respect scrape API rate limits
 *
 * Selection logic lives in lib/inspiration/select-errored-creators.ts as a
 * pure function so it's unit-tested independently of this CLI shell.
 *
 * Idempotency & safety
 * ────────────────────
 *   - Every video write goes through the (creatorId, platformVideoId) unique
 *     constraint via upsert(), so a second run produces zero duplicate rows.
 *   - A creator that succeeds has its scrapeError cleared, so it drops OUT of
 *     the selection on the next run — the set naturally shrinks. Re-running is
 *     always safe and only re-tries the still-broken ones.
 *   - --dry-run performs ZERO writes and ZERO scrape calls; it only prints the
 *     set that WOULD be re-scraped.
 *
 * ── PREREQUISITES (operational root cause) ──────────────────────────────────
 * This script only succeeds if the env it runs in has working scrape creds.
 * Without them every creator will just re-fail (re-setting scrapeError):
 *
 *   - RAPIDAPI_KEY                — required for both IG + TikTok scrape paths
 *   - active RapidAPI subscriptions to:
 *       • instagram-looter2       (Instagram creators)
 *       • tiktok-api23            (TikTok creators)
 *   - SCRAPE_PROXY_URL (ideally)  — Instagram blocks datacenter IPs; without a
 *                                   residential/mobile proxy IG scrapes 429 /
 *                                   return empty even with a valid key.
 *   - DATABASE_URL                — the Postgres the daily sync writes to.
 *
 * Run it against the SAME environment the worker uses (e.g. Railway), not a
 * laptop missing the proxy — otherwise you've spent API calls re-confirming
 * the failure.
 *
 * Usage
 * ─────
 *   npx tsx scripts/backfill-rescrape-errored-creators.ts [--dry-run] [--limit N]
 *
 * With explicit env file (local):
 *   npx dotenv -e .env.local -- npx tsx \
 *     scripts/backfill-rescrape-errored-creators.ts --dry-run
 *
 * Flags
 * ─────
 *   --dry-run    Print the creators that WOULD be re-scraped; no scrape, no writes.
 *   --limit N    Cap on creators processed this run (errored first, then stale).
 *   --help / -h  Print usage.
 *
 * Output: per-creator log line + a final summary
 *   { selected, rescraped, stillFailing, skipped, dryRun }.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { syncCreator } from "@/lib/popular-creator-sync";
import {
  selectErroredCreatorIds,
  DEFAULT_STALE_WINDOW_DAYS,
} from "@/lib/inspiration/select-errored-creators";

/** Spacing between per-creator scrapes — mirrors the daily sync's pacing. */
const PER_CREATOR_DELAY_MS = 2000;
/** Max videos pulled per creator — matches the daily sync's PER_CREATOR_VIDEO_LIMIT. */
const PER_CREATOR_VIDEO_LIMIT = 20;
/** Re-scrape this many days of recent videos — matches the daily sync's OVERLAP_DAYS. */
const OVERLAP_DAYS = 7;

interface CliArgs {
  dryRun: boolean;
  limit?: number;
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
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(
        "Usage: backfill-rescrape-errored-creators.ts [--dry-run] [--limit N]\n",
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

  const selected = await selectErroredCreatorIds(prisma, {
    staleWindowDays: DEFAULT_STALE_WINDOW_DAYS,
    limit: args.limit,
  });

  if (selected.length === 0) {
    console.log(
      "[backfill-rescrape-errored-creators] Nothing to do — no popular, non-YouTube creators are errored or stale.",
    );
    return;
  }

  const erroredCount = selected.filter((c) => c.reason === "errored").length;
  const staleCount = selected.length - erroredCount;
  console.log(
    `[backfill-rescrape-errored-creators] ${selected.length} creator(s) need re-scrape ` +
      `(${erroredCount} errored, ${staleCount} stale — 0 videos in last ${DEFAULT_STALE_WINDOW_DAYS}d)` +
      (args.dryRun ? " [DRY-RUN]" : "") +
      ".",
  );

  if (args.dryRun) {
    for (const c of selected) {
      const detail =
        c.reason === "errored"
          ? `error="${(c.scrapeError ?? "").slice(0, 120)}"`
          : `lastScrapedAt=${c.lastScrapedAt?.toISOString() ?? "never"}`;
      console.log(
        `[backfill-rescrape-errored-creators]   WOULD re-scrape @${c.username} (${c.platform}) reason=${c.reason} ${detail}`,
      );
    }
    console.log(
      `[backfill-rescrape-errored-creators] DRY-RUN summary: ${JSON.stringify({
        selected: selected.length,
        errored: erroredCount,
        stale: staleCount,
        dryRun: true,
      })}`,
    );
    return;
  }

  let rescraped = 0;
  let stillFailing = 0;
  let skipped = 0;

  for (let i = 0; i < selected.length; i++) {
    const c = selected[i];
    try {
      const result = await syncCreator(c.id, {
        overlapDays: OVERLAP_DAYS,
        videoLimit: PER_CREATOR_VIDEO_LIMIT,
      });

      if (result.skipped) {
        skipped++;
        console.log(
          `[backfill-rescrape-errored-creators] @${c.username} (${c.platform}): skipped (${result.skipReason})`,
        );
      } else if (result.error) {
        stillFailing++;
        // syncCreator already re-persisted scrapeError on the creator row.
        console.warn(
          `[backfill-rescrape-errored-creators] @${c.username} (${c.platform}): STILL failing — ${result.error}`,
        );
      } else {
        rescraped++;
        console.log(
          `[backfill-rescrape-errored-creators] @${c.username} (${c.platform}): re-scraped ok — new=${result.newVideoCount} updated=${result.updatedVideoCount}`,
        );
      }
    } catch (err) {
      // syncCreator wraps its own errors, but a surprise bug on one creator
      // must not sink the whole run.
      stillFailing++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[backfill-rescrape-errored-creators] @${c.username} (${c.platform}): unexpected exception — ${msg}`,
      );
    }

    if (i < selected.length - 1) {
      await new Promise((r) => setTimeout(r, PER_CREATOR_DELAY_MS));
    }
  }

  console.log(
    `[backfill-rescrape-errored-creators] Done — ${JSON.stringify({
      selected: selected.length,
      rescraped,
      stillFailing,
      skipped,
      dryRun: false,
    })}`,
  );
}

main()
  .catch((err) => {
    console.error("[backfill-rescrape-errored-creators] FATAL:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
