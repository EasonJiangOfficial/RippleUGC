/**
 * Backfill: mirror thumbnails to durable storage, HEALING dead sources first.
 *
 * `scripts/backfill-thumbnail-mirror.ts` (the original backfill) only ever
 * mirrors the STORED url — a documented no-op when that url has already
 * expired (mirrorThumbnailToStorage returns the original dead url unchanged
 * on any fetch failure). This script adds the missing HEAL step —
 * `lib/inspiration/heal-thumbnail.ts`'s shared recovery core, the SAME free
 * oEmbed / deterministic-YouTube strategies the request-time heal-on-serve
 * route (`/api/thumbnail`) already uses — as a fallback, so rows whose
 * source expired before a backfill ran can still be repaired in bulk instead
 * of waiting on a viewer's request to happen to trigger recovery.
 *
 * Ground truth / root cause this closes: the recurring "some [Trending
 * Formats] blocks don't have thumbnails" report. The format-discovery worker
 * DOES mirror each published example video's thumbnail at publish time
 * (lib/inspiration/format-discovery.ts) — but its source is an
 * already-ingested TrendVideo snapshot that can be hours/days old by the
 * time clustering + LLM naming finishes, so a meaningful fraction of
 * PUBLISHED rows are born with an already-dead source url. The direct mirror
 * is a no-op on a dead source (by design — see its docstring), so those rows
 * stayed blank until a viewer's page load happened to trigger
 * `/api/thumbnail`'s own heal-on-serve recovery for that exact row. This
 * script performs that same recovery proactively, in bulk, for the existing
 * corpus.
 *
 * Covers TrendVideo, PublicCreatorVideo, and TrendingFormatExampleVideo — the
 * three inspiration models that share `lib/inspiration/heal-thumbnail.ts`'s
 * heal core. PlatformPost (a creator's own published posts) is deliberately
 * NOT covered here: it has its own, stronger, own-token heal core
 * (lib/platform-posts/thumbnail-heal.ts, which needs a decrypted OAuth
 * token per connected account — a materially different dependency set) and
 * is now covered GOING FORWARD by mirror-at-write in
 * lib/sync/instagram-sync.ts + lib/sync/tiktok-sync.ts — the creator's next
 * full re-sync naturally repairs old PlatformPost rows without a dedicated
 * backfill pass.
 *
 * Idempotent + bounded + best-effort:
 *   - `--dry-run` reports what WOULD change (mirrored / healed+mirrored /
 *     needs-rescrape counts) without writing to the DB.
 *   - `--limit=<n>` (LIMIT env, `--limit=N`, or a bare positional integer)
 *     caps rows SCANNED PER MODEL — re-runnable to work through a large
 *     corpus in chunks.
 *   - Keyset pagination (`id asc`) — safe against concurrent inserts.
 *   - `resolveBackfillThumbnail` (lib/inspiration/backfill-thumbnail-selection.ts)
 *     is fail-open and a pure no-op (zero network) for an already-durable
 *     row — a second run only retries rows still needing work.
 *
 * Run once with:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-mirror-thumbnails.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-mirror-thumbnails.ts --limit=500
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-mirror-thumbnails.ts
 *
 * Also runs on a schedule: worker/index.ts registers a `housekeeping`-role
 * cron (every 6h) that imports and calls {@link runBackfillMirrorThumbnails}
 * directly — this is the ONLY thing that ever advances
 * `thumbnailDeadConfirmedCount` (lib/inspiration/thumbnail-dead-state.ts),
 * since nothing else in the repo calls `recordRecoveryAttempt`. Before that
 * cron existed, this script had no trigger anywhere except a manual/
 * externally-scheduled run, so confirmation never advanced and no row was
 * ever marked dead. The exported function below is CLI-argv-free precisely
 * so the cron can call it directly with its own bounded `limit` instead of
 * going through `process.argv`/env, and — critically — does NOT disconnect
 * `prisma` on completion (the worker process shares one long-lived client
 * across every cron; disconnecting here would break every OTHER cron tick).
 * The CLI entrypoint below (`main`, guarded by `require.main === module`)
 * is unaffected — it still parses argv/env and disconnects on exit, exactly
 * as before.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  mirrorThumbnailToStorage,
  isPersistableMediaUrl,
} from "@/lib/inspiration/thumbnail-mirror";
import {
  recoverFreshThumbnailUrl,
  classifyInstagramRecoveryAttempt,
  classifyTikTokRecoveryAttempt,
  type ThumbnailSource,
  type RecoveryAttemptOutcome,
} from "@/lib/inspiration/heal-thumbnail";
import { recordRecoveryAttempt } from "@/lib/inspiration/thumbnail-dead-state";
import {
  resolveBackfillThumbnail,
  type BackfillCandidateRow,
} from "@/lib/inspiration/backfill-thumbnail-selection";

/** Rows pulled per page. Smaller than the mirror-only backfill's batch size
 *  — heal adds an extra oEmbed round-trip for every row whose direct mirror
 *  fails, so a smaller page keeps memory + burst load bounded. */
const BATCH_SIZE = 25;
/** Max rows in flight per page. */
const CONCURRENCY = 5;

/** Parse `--dry-run` and a row cap from `--limit=N` / LIMIT env / a bare
 *  positional integer arg. Cap is per-model, matching the original backfill. */
function parseArgs(): { limit: number | null; dryRun: boolean } {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const limitFlag = args
    .find((a) => a.startsWith("--limit="))
    ?.slice("--limit=".length);
  const positional = args.find((a) => /^\d+$/.test(a));
  const raw = process.env.LIMIT ?? limitFlag ?? positional;
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return { limit: Number.isFinite(n) && n > 0 ? n : null, dryRun };
}

export interface Stats {
  scanned: number;
  alreadyDurable: number;
  mirrored: number;
  healedAndMirrored: number;
  needsRescrape: number;
  skippedNoThumbnail: number;
  /**
   * CORRUPTION DETECTOR — scanned rows whose STORED `thumbnailUrl` is not a
   * parseable absolute URL (see {@link isPersistableMediaUrl}).
   *
   * Distinct from every other counter here: those describe an EXPIRED source
   * (a normal, expected condition). This one can only be produced by a bad
   * WRITE — a misconfigured media env var, or a producer that bypassed the
   * `*Fields` helpers. It is counted, not acted on, because the existing heal
   * path already repairs these rows; the point is that a non-zero count is
   * SHOUTED once per sweep instead of being inferred a week later from a user
   * screenshot. Costs one `new URL()` per already-loaded row.
   */
  malformedUrl: number;
}

/** Options for {@link runBackfillMirrorThumbnails} — the callable core, used
 *  both by the CLI entrypoint below and by the worker's scheduled cron. */
export interface BackfillMirrorThumbnailsOptions {
  /** Row cap SCANNED PER MODEL. `null`/omitted = unbounded (the CLI's
   *  historical default) — the cron ALWAYS passes an explicit cap. */
  limit?: number | null;
  /** Report what WOULD change without writing to the DB or advancing any
   *  dead-state confirmation streak. */
  dryRun?: boolean;
}

export interface BackfillMirrorThumbnailsSummary {
  trend: Stats;
  creator: Stats;
  example: Stats;
  totalRepaired: number;
  totalNeedsRescrape: number;
  /** Sum of {@link Stats.malformedUrl} across all three models. Non-zero means
   *  a WRITE-path bug corrupted rows — see the loud log in the summary. */
  totalMalformedUrl: number;
}

function emptyStats(): Stats {
  return {
    scanned: 0,
    alreadyDurable: 0,
    mirrored: 0,
    healedAndMirrored: 0,
    needsRescrape: 0,
    skippedNoThumbnail: 0,
    malformedUrl: 0,
  };
}

/**
 * Attempt recovery for one row AND classify the outcome for dead-state
 * tracking, in exactly ONE provider call — reused as `resolveBackfillThumbnail`'s
 * `recoverFreshUrl` dependency so the existing lazy "only heal when the
 * direct mirror fails" control flow is completely unchanged. The
 * classification is captured via `onClassified` (a side-channel callback)
 * rather than returned directly, because `resolveBackfillThumbnail`'s
 * `recoverFreshUrl` contract is `(platform, postUrl) => Promise<string|null>`
 * — unchanged so its own well-tested decision logic never has to move.
 *
 * Instagram and TikTok are the only platforms with a defined confirmed-dead
 * signal (see heal-thumbnail.ts); YouTube (deterministic reconstruction, no
 * provider call) and any other platform fall through to the ORIGINAL
 * `recoverFreshThumbnailUrl` unchanged, with no dead-state classification —
 * `onClassified` is simply never invoked for those.
 */
function makeClassifyingRecoverFreshUrl(
  onClassified: (outcome: RecoveryAttemptOutcome) => void,
): (platform: string, postUrl: string | null | undefined) => Promise<string | null> {
  return async (platform, postUrl) => {
    if (!postUrl) return null;
    let outcome: RecoveryAttemptOutcome;
    if (platform === "INSTAGRAM") {
      outcome = await classifyInstagramRecoveryAttempt(postUrl);
    } else if (platform === "TIKTOK") {
      outcome = await classifyTikTokRecoveryAttempt(postUrl);
    } else {
      return recoverFreshThumbnailUrl(platform, postUrl);
    }
    onClassified(outcome);
    return outcome.kind === "healed" ? outcome.url : null;
  };
}

/**
 * Generic backfill for one thumbnail-bearing model. `loadPage` returns the
 * next page of candidate rows after `cursor`; `update` writes the final
 * durable url back. Keyset pagination (`id asc`) so concurrent inserts can't
 * shift rows between pages.
 */
async function backfillModel(
  label: string,
  keyPrefix: string,
  source: ThumbnailSource,
  limit: number | null,
  dryRun: boolean,
  loadPage: (
    cursor: string | undefined,
    take: number,
  ) => Promise<Array<{ id: string } & BackfillCandidateRow>>,
  // Only ever invoked with a CONFIRMED-durable url (resolveBackfillThumbnail
  // returns a finalUrl only on a `durable` mirror), so every implementation
  // stamps `thumbnailMirroredAt` unconditionally.
  update: (id: string, thumbnailUrl: string) => Promise<void>,
): Promise<Stats> {
  const stats = emptyStats();
  let cursor: string | undefined;

  for (;;) {
    if (limit !== null && stats.scanned >= limit) break;
    const remaining =
      limit === null ? BATCH_SIZE : Math.min(BATCH_SIZE, limit - stats.scanned);
    if (remaining <= 0) break;

    const rows = await loadPage(cursor, remaining);
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    stats.scanned += rows.length;

    // Bounded-concurrency worker pool — CONCURRENCY rows in flight at a time,
    // same shared-cursor pattern as mirrorThumbnails in thumbnail-mirror.ts.
    let next = 0;
    async function worker(): Promise<void> {
      for (;;) {
        const i = next++;
        if (i >= rows.length) return;
        const row = rows[i];
        // CORRUPTION DETECTOR (see Stats.malformedUrl). Runs BEFORE any
        // repair so the count reflects what was actually stored when the
        // sweep found it, not what the sweep left behind.
        if (row.thumbnailUrl && !isPersistableMediaUrl(row.thumbnailUrl)) {
          stats.malformedUrl++;
        }
        // Captured PER ROW (not hoisted to the whole batch) — the worker
        // pool runs CONCURRENCY rows in flight, so this must never be shared
        // state across rows.
        let classifiedOutcome: RecoveryAttemptOutcome | null = null;
        const result = await resolveBackfillThumbnail(
          row,
          `${keyPrefix}-${row.id}`,
          {
            mirror: mirrorThumbnailToStorage,
            recoverFreshUrl: makeClassifyingRecoverFreshUrl((outcome) => {
              classifiedOutcome = outcome;
            }),
          },
        );
        switch (result.outcome) {
          case "already-durable":
            stats.alreadyDurable++;
            break;
          case "skipped-no-thumbnail":
            stats.skippedNoThumbnail++;
            break;
          case "needs-rescrape":
            stats.needsRescrape++;
            break;
          case "mirrored":
          case "healed-and-mirrored":
            if (result.outcome === "mirrored") stats.mirrored++;
            else stats.healedAndMirrored++;
            if (!dryRun && result.finalUrl) {
              await update(row.id, result.finalUrl);
            }
            break;
        }
        // Dead-state bookkeeping — best-effort, never blocks the batch loop.
        // Skipped entirely in --dry-run so a dry run never mutates anything.
        if (!dryRun && classifiedOutcome) {
          await recordRecoveryAttempt(row.id, source, classifiedOutcome);
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, rows.length) }, () => worker()),
    );

    console.log(
      `[backfill-mirror-thumbnails] ${label}${dryRun ? " (DRY RUN — no writes)" : ""}: ` +
        `scanned ${stats.scanned} | mirrored ${stats.mirrored} | healed+mirrored ${stats.healedAndMirrored} | ` +
        `already-durable ${stats.alreadyDurable} | needs-rescrape ${stats.needsRescrape}`,
    );
  }

  return stats;
}

/**
 * Callable core — no argv/env parsing, no prisma.$disconnect(). Shared by
 * the CLI entrypoint (`main` below) and the worker's scheduled housekeeping
 * cron (worker/index.ts), which imports this directly. See the module
 * docstring for why the two callers need different lifecycles.
 */
export async function runBackfillMirrorThumbnails(
  options: BackfillMirrorThumbnailsOptions = {},
): Promise<BackfillMirrorThumbnailsSummary> {
  const limit = options.limit ?? null;
  const dryRun = options.dryRun ?? false;
  console.log(
    `[backfill-mirror-thumbnails] Starting${limit !== null ? ` (limit ${limit} rows per model)` : ""}${dryRun ? " — DRY RUN" : ""}…`,
  );

  const trendStats = await backfillModel(
    "TrendVideo",
    "trend-backfill",
    "TREND_VIDEO",
    limit,
    dryRun,
    (cursor, take) =>
      prisma.trendVideo.findMany({
        where: {
          thumbnailUrl: { not: null },
          NOT: [
            { thumbnailUrl: { contains: "media.rippleugc.com" } },
            { thumbnailUrl: { contains: ".amazonaws.com" } },
          ],
        },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: { id: true, thumbnailUrl: true, postUrl: true, platform: true },
      }),
    (id, thumbnailUrl) =>
      prisma.trendVideo.update({ where: { id }, data: { thumbnailUrl, thumbnailMirroredAt: new Date() } }).then(() => {}),
  );

  const creatorStats = await backfillModel(
    "PublicCreatorVideo",
    "creator-backfill",
    "PUBLIC_CREATOR_VIDEO",
    limit,
    dryRun,
    async (cursor, take) => {
      const rows = await prisma.publicCreatorVideo.findMany({
        where: {
          thumbnailUrl: { not: null },
          NOT: [
            { thumbnailUrl: { contains: "media.rippleugc.com" } },
            { thumbnailUrl: { contains: ".amazonaws.com" } },
          ],
        },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: {
          id: true,
          thumbnailUrl: true,
          postUrl: true,
          creator: { select: { platform: true } },
        },
      });
      return rows.map((r) => ({
        id: r.id,
        thumbnailUrl: r.thumbnailUrl,
        postUrl: r.postUrl,
        platform: r.creator.platform,
      }));
    },
    (id, thumbnailUrl) =>
      prisma.publicCreatorVideo
        .update({ where: { id }, data: { thumbnailUrl, thumbnailMirroredAt: new Date() } })
        .then(() => {}),
  );

  const exampleStats = await backfillModel(
    "TrendingFormatExampleVideo",
    "example-backfill",
    "TRENDING_FORMAT_EXAMPLE",
    limit,
    dryRun,
    (cursor, take) =>
      prisma.trendingFormatExampleVideo.findMany({
        where: {
          thumbnailUrl: { not: null },
          NOT: [
            { thumbnailUrl: { contains: "media.rippleugc.com" } },
            { thumbnailUrl: { contains: ".amazonaws.com" } },
          ],
        },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: { id: true, thumbnailUrl: true, postUrl: true, platform: true },
      }),
    (id, thumbnailUrl) =>
      prisma.trendingFormatExampleVideo
        .update({ where: { id }, data: { thumbnailUrl, thumbnailMirroredAt: new Date() } })
        .then(() => {}),
  );

  console.log("[backfill-mirror-thumbnails] ──────── SUMMARY ────────");
  for (const [label, s] of [
    ["TrendVideo", trendStats],
    ["PublicCreatorVideo", creatorStats],
    ["TrendingFormatExampleVideo", exampleStats],
  ] as const) {
    console.log(
      `[backfill-mirror-thumbnails] ${label}: scanned=${s.scanned} mirrored=${s.mirrored} ` +
        `healed+mirrored=${s.healedAndMirrored} already-durable=${s.alreadyDurable} ` +
        `needs-rescrape=${s.needsRescrape} no-thumbnail=${s.skippedNoThumbnail} ` +
        `malformed-url=${s.malformedUrl}`,
    );
  }
  const totalMalformedUrl =
    trendStats.malformedUrl + creatorStats.malformedUrl + exampleStats.malformedUrl;
  if (totalMalformedUrl > 0) {
    // LOUD, and console.ERROR — this is the detector that would have caught
    // the 2026-07-18 `MEDIA_CDN_URL=[SENSITIVE]` corruption within one 6h
    // cron tick instead of one week of user screenshots. Every other counter
    // above describes an expired SOURCE (routine); this one can only come
    // from a bad WRITE.
    console.error(
      `[backfill-mirror-thumbnails] MALFORMED-URL ALERT: ${totalMalformedUrl} scanned ` +
        `row(s) store a thumbnailUrl that is NOT a parseable absolute URL ` +
        `(TrendVideo=${trendStats.malformedUrl} ` +
        `PublicCreatorVideo=${creatorStats.malformedUrl} ` +
        `TrendingFormatExampleVideo=${exampleStats.malformedUrl}). ` +
        `This is a WRITE-PATH bug, not an expired CDN signature — the usual cause ` +
        `is a misconfigured media env var (MEDIA_CDN_URL) on a producer service, ` +
        `or a producer bypassing thumbnailMirrorFields(). Check the scraper/worker ` +
        `env NOW; every row written while it is wrong is corrupt.`,
    );
  }
  const totalRepaired =
    trendStats.mirrored +
    trendStats.healedAndMirrored +
    creatorStats.mirrored +
    creatorStats.healedAndMirrored +
    exampleStats.mirrored +
    exampleStats.healedAndMirrored;
  const totalNeedsRescrape =
    trendStats.needsRescrape + creatorStats.needsRescrape + exampleStats.needsRescrape;
  console.log(
    `[backfill-mirror-thumbnails] Done${dryRun ? " (DRY RUN — nothing written)" : ""} — ` +
      `${totalRepaired} thumbnail(s) durable; ${totalNeedsRescrape} row(s) still need a fresh scrape ` +
      `(no postUrl to heal from, or heal itself failed — the daily sync will catch these naturally).`,
  );

  return {
    trend: trendStats,
    creator: creatorStats,
    example: exampleStats,
    totalRepaired,
    totalNeedsRescrape,
    totalMalformedUrl,
  };
}

/** CLI entrypoint — parses argv/env, delegates to the callable core, and
 *  disconnects prisma on the way out (this process exits after one run). */
async function main(): Promise<void> {
  const { limit, dryRun } = parseArgs();
  await runBackfillMirrorThumbnails({ limit, dryRun });
}

// Guarded so importing this module (e.g. the worker's cron, or a future
// test exercising the exported core) never triggers a live CLI run — see
// scripts/cleanup-abandoned-shells.ts for the same convention.
if (require.main === module) {
  main()
    .catch((err) => {
      console.error("[backfill-mirror-thumbnails] FATAL:", err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
