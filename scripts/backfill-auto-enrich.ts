/**
 * Backfill / manual catch-up for the automatic-enrichment queue.
 *
 * FINDING 1 correction (post-#1103 repair): this script is NO LONGER the only
 * thing standing between a stray row and permanent un-reachability. That gap
 * is now closed by a low-frequency REPEATABLE tick —
 * `lib/inspiration/auto-enrich-sweep.ts`, registered as
 * `STRAY_SWEEP_JOB_NAME` from `worker/popular-creator-enrich.ts` — which runs
 * this exact same selection (`pendingEnrichmentWhere(straysOnly=true, ...)`,
 * shared with this script below) and enqueues automatically, without a
 * human. Before that fix, this script's own doc claimed the opposite: that a
 * stray row was "unreachable — nothing in the system would ever pick it up".
 * That was true THEN (this script is registered in no worker, cron, or
 * queue — nothing runs it unless a human does), which made it a broken
 * safety net for exactly the population it exists to serve.
 *
 * This script remains useful for what a periodic tick can't give you on
 * demand: an IMMEDIATE, bounded, dry-run-first catch-up (e.g. right after a
 * large historical import, or to inspect `--strays-only` counts before the
 * next sweep tick would naturally get to them) — but it is no longer
 * load-bearing for correctness.
 *
 * ## Why this is not just "re-run the existing backfill"
 *
 * `scripts/backfill-public-creator-enrichment.ts` filters
 * `creator: { isPopular: true }`, which is the same scope the recurring
 * 15-minute poll already covers — so it can only ever shorten a wait that was
 * going to end anyway. The rows this script (and the automatic sweep) target
 * are the STRAYS: creators that are neither `isPopular` nor linked into an
 * active campaign. `worker/popular-creator-enrich.ts`'s default poll
 * explicitly excludes them from ITS scope — that poll alone would never pick
 * them up — which is exactly why a separate producer (this script,
 * historically; the automatic sweep, now) exists for them. Those rows exist
 * mostly because `lib/posts/reference-from-url.ts` (a pasted reference link)
 * creates a PublicCreatorVideo under a deliberately non-popular creator.
 *
 * ## Safety
 *
 *   - **`--dry-run` is the DEFAULT.** Nothing is enqueued unless you pass
 *     `--apply`. There is no way to mutate anything by forgetting a flag.
 *   - **Zero DB writes, in either mode.** This script only ever runs
 *     `count` / `groupBy` / `findMany`, then (with `--apply`) adds BullMQ jobs.
 *     Every state change is made by the worker, through the same code path a
 *     live enqueue uses.
 *   - **Zero provider calls.** Enqueueing costs one Redis round trip. The
 *     enrichment the jobs trigger is already once-per-video (`enrichedAt IS
 *     NULL` is re-checked in the worker's claim query), so this cannot cause a
 *     video to be transcribed or embedded twice, and cannot add a single
 *     RapidAPI call — it does not resolve media URLs.
 *   - **Idempotent.** Job ids are the standard
 *     `<prefix>-<UTC date>-<sha256(sorted ids)[0:12]>`, so re-running on the
 *     same day over the same rows collapses to the same jobs. Re-running after
 *     the worker has drained them is a no-op at the row level anyway.
 *   - **Never queues doomed work.** Rows on a platform with no scraper/
 *     enricher (YouTube, Facebook) are excluded by the same
 *     `isEnrichablePlatform` gate the live producers use.
 *   - **Budget-aware.** Rows whose `asrDeferredUntil` is still in the future
 *     are skipped: they are not broken, they are waiting for the daily Groq
 *     budget to reset, and re-queueing them now would just burn claim churn.
 *     They are counted and reported separately so the number is visible rather
 *     than silently dropped.
 *
 * ## TrendVideo is deliberately NOT backfilled
 *
 * `worker/trend-enrich.ts`'s claim selector is unscoped, so every un-enriched
 * TrendVideo is already reachable by its own 15-minute tick. There is no
 * unreachable set to rescue — only a queue that drains on its own schedule.
 * The count is printed for information.
 *
 * ## Usage
 *
 *   # dry run (default) — prints the plan, enqueues nothing
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-auto-enrich.ts
 *
 *   # actually enqueue
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-auto-enrich.ts --apply
 *
 * Optional flags:
 *   --limit=<n>     cap the number of videos considered (default: no cap)
 *   --chunk=<n>     videos per job (default 100, the worker's batch ceiling)
 *   --strays-only   skip rows the recurring poll already covers
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { enqueueAutoEnrich } from "@/lib/inspiration/auto-enrich";
import { ENRICHABLE_PLATFORMS } from "@/lib/inspiration/auto-enrich-policy";
import {
  parseBackfillArgs,
  pendingEnrichmentWhere,
  enrichablePlatformsForPrisma,
} from "@/lib/inspiration/auto-enrich-backfill";

// Selection + flag parsing live in lib/inspiration/auto-enrich-backfill.ts so
// the two things that could quietly do damage — "is --dry-run really the
// default?" and "which rows count as eligible?" — are unit-tested rather than
// trusted. This file is deliberately just the I/O shell around them.

async function main(): Promise<void> {
  const opts = parseBackfillArgs(process.argv.slice(2));
  const now = new Date();
  const tag = "[backfill-auto-enrich]";

  console.log(
    `${tag} mode=${opts.apply ? "APPLY" : "DRY-RUN"} chunk=${opts.chunk}` +
      `${opts.limit ? ` limit=${opts.limit}` : ""}` +
      `${opts.straysOnly ? " strays-only" : ""}`,
  );
  if (!opts.apply) {
    console.log(
      `${tag} DRY RUN — no jobs will be enqueued. Re-run with --apply to enqueue.`,
    );
  }

  // ── Context counts (read-only) ────────────────────────────────────────────
  const where = pendingEnrichmentWhere(opts.straysOnly, now);
  const [total, deferred, doomed, terminal, trendPending] = await Promise.all([
    prisma.publicCreatorVideo.count({ where }),
    prisma.publicCreatorVideo.count({
      where: {
        enrichedAt: null,
        unEnrichable: false,
        asrDeferredUntil: { gt: now },
      },
    }),
    prisma.publicCreatorVideo.count({
      where: {
        enrichedAt: null,
        unEnrichable: false,
        creator: { platform: { notIn: enrichablePlatformsForPrisma() } },
      },
    }),
    prisma.publicCreatorVideo.count({ where: { unEnrichable: true } }),
    prisma.trendVideo.count({
      where: { enrichedAt: null, unEnrichable: false },
    }),
  ]);

  console.log(`${tag} eligible PublicCreatorVideo rows: ${total}`);
  console.log(
    `${tag}   parked on the daily ASR budget (asrDeferredUntil in future, NOT dead, NOT queued now): ${deferred}`,
  );
  console.log(
    `${tag}   skipped — platform has no scraper/enricher (${ENRICHABLE_PLATFORMS.join("/")} only): ${doomed}`,
  );
  console.log(`${tag}   already marked terminally unEnrichable: ${terminal}`);
  console.log(
    `${tag}   TrendVideo pending (NOT backfilled — the unscoped 15-min trend-enrich tick already covers these): ${trendPending}`,
  );

  if (total === 0) {
    console.log(`${tag} Nothing to do.`);
    return;
  }

  // ── Plan / enqueue in id-ordered chunks ───────────────────────────────────
  let scanned = 0;
  let chunks = 0;
  let enqueued = 0;
  let skipped = 0;
  let cursor: string | undefined;

  for (;;) {
    const remaining = opts.limit === null ? opts.chunk : Math.min(opts.chunk, opts.limit - scanned);
    if (remaining <= 0) break;

    const rows = await prisma.publicCreatorVideo.findMany({
      where,
      orderBy: { id: "asc" },
      take: remaining,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true, creator: { select: { platform: true } } },
    });
    if (rows.length === 0) break;

    scanned += rows.length;
    cursor = rows[rows.length - 1].id;

    // One job per (chunk, platform): the enqueue helper is platform-gated, and
    // a mixed-platform batch would have to be waved through unchecked.
    const byPlatform = new Map<string, string[]>();
    for (const r of rows) {
      const p = r.creator?.platform ?? "UNKNOWN";
      byPlatform.set(p, [...(byPlatform.get(p) ?? []), r.id]);
    }

    for (const [platform, ids] of byPlatform) {
      chunks++;
      if (!opts.apply) {
        console.log(
          `${tag} [dry-run] would enqueue ${ids.length} ${platform} video(s) — first=${ids[0]} last=${ids[ids.length - 1]}`,
        );
        continue;
      }
      const res = await enqueueAutoEnrich({
        jobName: "backfill-auto-enrich",
        logPrefix: tag,
        jobIdPrefix: `backfill-auto-enrich-${platform}`,
        platform,
        videoIds: ids,
      });
      if (res.enqueued) {
        enqueued += ids.length;
        console.log(
          `${tag} enqueued ${ids.length} ${platform} video(s) as ${res.decision.enqueue ? res.decision.jobId : "?"}`,
        );
      } else {
        skipped += ids.length;
        console.warn(
          `${tag} NOT enqueued (${ids.length} ${platform} video(s)): ${
            res.decision.enqueue ? (res.enqueueError ?? "unknown") : res.decision.reason
          }`,
        );
      }
    }
  }

  console.log(
    `${tag} Done — scanned=${scanned} chunks=${chunks} enqueued=${enqueued} notEnqueued=${skipped}` +
      (opts.apply ? "" : " (DRY RUN — nothing was enqueued)"),
  );
}

main()
  .catch((err) => {
    console.error("[backfill-auto-enrich] FATAL:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
