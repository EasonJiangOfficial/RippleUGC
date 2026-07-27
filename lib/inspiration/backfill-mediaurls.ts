/**
 * Core logic for the missing-mediaUrl backfill (post-mortem #2).
 *
 * Why this exists
 * ───────────────
 * The enrichment worker selects pending rows with `enrichedAt IS NULL`, but
 * a non-trivial subset of those rows has `mediaUrl IS NULL` — the original
 * scrape failed to capture it (IG occasionally omits `video_url` on second
 * pass; some posts are private; some were deleted between scrape and now).
 * Without a re-scrape attempt + a `unEnrichable` flag, those rows sit in the
 * queue forever and burn batch slots on every 15-minute tick.
 *
 * This module re-scrapes each candidate row's source creator feed, looks the
 * row up by `platformVideoId`, and classifies the outcome into one of four
 * buckets:
 *
 *   1. Scrape found the row WITH a mediaUrl
 *      → update the row's mediaUrl, leave `unEnrichable = false` so the
 *        enrich worker picks it up next tick.
 *   2. Scrape found the row but `mediaUrl` was still null
 *      → mark `unEnrichable = true`, reason = "scrape-returned-no-media".
 *   3. Scrape succeeded but the row's platformVideoId was NOT in the
 *      returned feed (post deleted / private / 404)
 *      → mark `unEnrichable = true`, reason = "post-deleted-or-private".
 *   4. Scrape threw a transient error (network, rate-limit, 5xx)
 *      → DO NOTHING; the next run will retry. We never mark unEnrichable on
 *        transient errors because that would freeze a recoverable row.
 *
 * Pacing: we sleep PER_ROW_DELAY_MS between rows to avoid rate-limiting the
 * scrape API (looter2 / yt-dlp / TikTok web). Creators are processed in
 * order so per-creator feeds are scraped at most once per backfill run.
 *
 * Pure data layer — no BullMQ, no CLI arg parsing. The CLI wrapper
 * (`scripts/backfill-missing-mediaurls.ts`) and the worker
 * (`worker/media-url-backfill.ts`) both call `runBackfill`.
 */
import { prisma } from "@/lib/prisma";
import {
  scrapeInstagramViaRapidApi,
  type InspirationVideoData,
} from "@/lib/scrape/instagram-inspiration";
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";

/** Which table the backfill targets. */
export type BackfillTable = "PublicCreatorVideo" | "TrendVideo";

/** Platform filter (matches Prisma's Platform enum). */
export type BackfillPlatform = "INSTAGRAM" | "TIKTOK";

export interface BackfillOptions {
  /** Cap on rows processed per run. Default 50. */
  limit?: number;
  /** When true, no DB writes happen — just log the decision per row. */
  dryRun?: boolean;
  /** Restrict to a single platform. Omit to process all platforms. */
  platform?: BackfillPlatform;
  /** Which table to backfill. Default "PublicCreatorVideo". */
  table?: BackfillTable;
  /** Override for the per-row delay (ms). Default 2000. */
  perRowDelayMs?: number;
  /**
   * Injectable scrapers (testing seam). Production callers don't pass these
   * — the defaults wire up to lib/scrape/*. Letting tests inject mocks
   * keeps the unit suite from talking to RapidAPI.
   */
  scrapers?: {
    instagram?: (username: string) => Promise<InspirationVideoData[]>;
    tiktok?: (username: string) => Promise<InspirationVideoData[]>;
  };
  /** Logger seam — defaults to console. Pass a custom logger from BullMQ. */
  logger?: {
    log: (msg: string) => void;
    warn: (msg: string) => void;
  };
  /**
   * Sleep helper — overridable so tests can run instantly. Production callers
   * leave this undefined and we sleep with setTimeout.
   */
  sleep?: (ms: number) => Promise<void>;
}

export interface BackfillSummary {
  scanned: number;
  fixed: number;
  markedUnEnrichable: number;
  errors: number;
  dryRun: boolean;
}

/** Granular per-row outcome — also emitted as a JSON log line. */
export interface BackfillRowOutcome {
  rowId: string;
  platform: string;
  username: string;
  platformVideoId: string;
  decision:
    | "fixed"
    | "marked-no-media"
    | "marked-deleted"
    | "transient-error"
    | "skipped-already-marked"
    | "skipped-unsupported-platform";
  reason?: string;
  /** For "fixed", the mediaUrl that got written. Omitted otherwise. */
  newMediaUrl?: string;
}

const DEFAULT_LIMIT = 50;
const DEFAULT_PER_ROW_DELAY_MS = 2000;

/** Reason strings exported so tests + UI can assert on them. */
export const UNENRICHABLE_REASON = {
  NO_MEDIA: "scrape-returned-no-media",
  DELETED: "post-deleted-or-private",
} as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * True when `err` signals a BILLING/QUOTA condition — HTTP 402 Payment
 * Required (our RapidAPI plan is exhausted/unpaid) or a daily-budget-gate
 * throw (Looter2BudgetExhaustedError / TikTokApi23BudgetExhaustedError) —
 * rather than evidence that the underlying post/account is actually gone.
 *
 * MUST be checked before the "Could not scrape @... All strategies failed"
 * pattern below. `scrapeTikTokInspiration` (lib/scrape/tiktok-inspiration.ts)
 * has exactly ONE strategy (tiktok-api23): whether that strategy fails with a
 * 402, a budget-exhausted gate, or a genuine dead-account signal, EVERY one of
 * those outcomes gets folded into the identical
 * "Could not scrape @<user>. All strategies failed: api23: <summary>"
 * envelope (see that function's `attempts` accumulator) — so without this
 * guard running FIRST, a billing/quota outage is indistinguishable from a
 * dead account and gets misclassified as permanent. A read-only production
 * probe (2026-07-26) found exactly this: 13 PublicCreatorVideo rows across 8
 * otherwise-unrelated TikTok creators were all marked
 * `unEnrichable=true, unEnrichableReason="post-deleted-or-private"` on the
 * SAME single day (2026-07-22) — an outage-shaped burst, not organic
 * individual deletions, which would scatter over time. Only 1 of those 8
 * creators has since posted a healthy (non-unEnrichable) video, consistent
 * with the backfill's own per-creator empty-feed cache (once a creator's feed
 * attempt fails permanent, every other candidate row from that SAME creator
 * in the same run is marked dead too, without a second scrape attempt) rather
 * than 7 creators genuinely vanishing at once.
 *
 * Instagram's Looter2PaymentRequiredError also reaches here with "(HTTP 402)"
 * in its message when the IG scraper backfill leg (`scrapeInstagramViaRapidApi`)
 * throws — same guard covers both platforms.
 */
function isBillingOrQuotaError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    const status =
      (err as { statusCode?: unknown }).statusCode ??
      (err as { status?: unknown }).status;
    if (status === 402) return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  // Digit-boundary-safe — mirrors lib/scrape/scrape-alert-severity.ts's
  // mentionsHttpStatusInContext (duplicated rather than imported: that module
  // already imports isPermanentScrapeError FROM this one, so importing back
  // would create a cycle).
  if (
    /(?:status|http|code)\W{0,12}(?<![0-9])402(?![0-9])|\((?<![0-9])402(?![0-9])\)/i.test(
      msg,
    )
  ) {
    return true;
  }
  if (/payment required/i.test(msg)) return true;
  if (/budget exhausted/i.test(msg)) return true;
  return false;
}

/**
 * Detect "post no longer exists" scrape errors (404 / "user not found" /
 * Instagram's not-found envelope) vs. transient errors (timeout, 5xx). The
 * former should mark unEnrichable; the latter should be left alone.
 *
 * We err on the side of "transient" — only obvious permanent-failure
 * signatures count. If we mark a recoverable row unEnrichable we lose
 * enrichment forever; if we treat a permanent failure as transient we just
 * burn one more scrape call next run. The asymmetric cost favors caution.
 */
export function isPermanentScrapeError(err: unknown): boolean {
  // Billing/quota is NEVER "the post is gone" — checked first, see
  // isBillingOrQuotaError's doc for the confirmed production mislabel this
  // guards against.
  if (isBillingOrQuotaError(err)) return false;

  const msg = err instanceof Error ? err.message : String(err);
  // Common 4xx signatures from looter2 / TikTok web / yt-dlp.
  if (/\b404\b/.test(msg)) return true;
  if (/not[- ]found/i.test(msg)) return true;
  if (/no longer available/i.test(msg)) return true;
  if (/this account is private/i.test(msg)) return true;
  if (/user does not exist/i.test(msg)) return true;
  if (/Could not scrape @/i.test(msg) && /All strategies failed/i.test(msg)) {
    // TikTok scrapeTikTokInspiration throws this when every strategy bailed.
    // Most of the time that's a private/banned account — treat as permanent.
    return true;
  }
  return false;
}

interface PublicCreatorVideoRow {
  id: string;
  platformVideoId: string;
  mediaUrl: string | null;
  unEnrichable: boolean;
  creator: {
    id: string;
    username: string;
    platform: string;
  };
}

interface TrendVideoRow {
  id: string;
  platformVideoId: string;
  mediaUrl: string | null;
  unEnrichable: boolean;
  platform: string;
  creatorHandle: string;
}

/** Normalized row shape so the inner loop is table-agnostic. */
interface CandidateRow {
  id: string;
  platformVideoId: string;
  mediaUrl: string | null;
  unEnrichable: boolean;
  platform: string;
  username: string;
}

function normalizePCV(row: PublicCreatorVideoRow): CandidateRow {
  return {
    id: row.id,
    platformVideoId: row.platformVideoId,
    mediaUrl: row.mediaUrl,
    unEnrichable: row.unEnrichable,
    platform: row.creator.platform,
    username: row.creator.username,
  };
}

function normalizeTV(row: TrendVideoRow): CandidateRow {
  return {
    id: row.id,
    platformVideoId: row.platformVideoId,
    mediaUrl: row.mediaUrl,
    unEnrichable: row.unEnrichable,
    platform: row.platform,
    username: row.creatorHandle,
  };
}

async function loadCandidates(
  table: BackfillTable,
  limit: number,
  platform: BackfillPlatform | undefined,
): Promise<CandidateRow[]> {
  if (table === "PublicCreatorVideo") {
    const rows = await prisma.publicCreatorVideo.findMany({
      where: {
        mediaUrl: null,
        unEnrichable: false,
        ...(platform
          ? { creator: { platform } }
          : {}),
      },
      orderBy: { createdAt: "asc" },
      take: limit,
      select: {
        id: true,
        platformVideoId: true,
        mediaUrl: true,
        unEnrichable: true,
        creator: { select: { id: true, username: true, platform: true } },
      },
    });
    return rows.map(normalizePCV);
  }

  // TrendVideo
  const rows = await prisma.trendVideo.findMany({
    where: {
      mediaUrl: null,
      unEnrichable: false,
      ...(platform ? { platform } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: {
      id: true,
      platformVideoId: true,
      mediaUrl: true,
      unEnrichable: true,
      platform: true,
      creatorHandle: true,
    },
  });
  return rows.map(normalizeTV);
}

async function persistFixed(
  table: BackfillTable,
  rowId: string,
  mediaUrl: string,
): Promise<void> {
  if (table === "PublicCreatorVideo") {
    await prisma.publicCreatorVideo.update({
      where: { id: rowId },
      data: { mediaUrl },
    });
    return;
  }
  await prisma.trendVideo.update({
    where: { id: rowId },
    data: { mediaUrl },
  });
}

async function persistUnEnrichable(
  table: BackfillTable,
  rowId: string,
  reason: string,
): Promise<void> {
  const data = {
    unEnrichable: true,
    unEnrichableReason: reason,
    unEnrichableCheckedAt: new Date(),
  };
  if (table === "PublicCreatorVideo") {
    await prisma.publicCreatorVideo.update({ where: { id: rowId }, data });
    return;
  }
  await prisma.trendVideo.update({ where: { id: rowId }, data });
}

/**
 * Re-scrape every row in `rows` whose mediaUrl is null and classify the
 * outcome. Groups by (platform, username) so each creator feed is scraped at
 * most once per run — important because each scrape call is rate-limited
 * and a single creator can own many candidate rows.
 *
 * Returns a summary suitable for surfacing in admin UI. Per-row outcomes are
 * emitted via the logger as JSON log lines (one per row).
 */
export async function runBackfill(
  options: BackfillOptions = {},
): Promise<BackfillSummary> {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const dryRun = options.dryRun ?? false;
  const table = options.table ?? "PublicCreatorVideo";
  const perRowDelayMs = options.perRowDelayMs ?? DEFAULT_PER_ROW_DELAY_MS;
  const logger = options.logger ?? {
    log: (msg: string) => console.log(msg),
    warn: (msg: string) => console.warn(msg),
  };
  const sleep = options.sleep ?? defaultSleep;
  const igScraper =
    options.scrapers?.instagram ??
    // Backfill is a deferrable maintenance batch — run at the "bulk"
    // looter2 budget tier (blocked at 80% of the daily cap so user-facing
    // scrapes keep their headroom). A budget-exhausted throw lands in the
    // per-row catch below as a transient error (its message matches no
    // permanent-failure pattern), so rows are retried on a later run.
    ((username: string) =>
      scrapeInstagramViaRapidApi(username, 50, undefined, "bulk"));
  const ttScraper =
    options.scrapers?.tiktok ??
    // verifier round 1, item 5 — backfill is the same deferrable
    // maintenance batch as the IG scraper immediately above; the tiktok-
    // api23 fallback strategy inside scrapeTikTokInspiration is budget-
    // gated exactly like looter2 (see lib/scrape/tiktok-api23-budget.ts),
    // so this call was missing the "bulk" tier the comment above already
    // promises for the module as a whole.
    ((username: string) => scrapeTikTokInspiration(username, 50, "bulk"));

  const candidates = await loadCandidates(
    table,
    limit,
    options.platform,
  );

  logger.log(
    `[backfill-mediaurls] table=${table} dryRun=${dryRun} candidates=${candidates.length}`,
  );

  let fixed = 0;
  let markedUnEnrichable = 0;
  let errors = 0;

  // Group by (platform, username) so we scrape each creator feed only once.
  const feedCache = new Map<string, InspirationVideoData[]>();

  for (let i = 0; i < candidates.length; i++) {
    const row = candidates[i];

    if (row.unEnrichable) {
      // Defensive — the WHERE clause should have already filtered this out,
      // but a concurrent admin marking the row between query + loop could
      // race us. Skip silently rather than overwriting an admin's decision.
      logger.log(
        JSON.stringify({
          event: "row-outcome",
          rowId: row.id,
          platform: row.platform,
          username: row.username,
          platformVideoId: row.platformVideoId,
          decision: "skipped-already-marked",
        }),
      );
      continue;
    }

    const cacheKey = `${row.platform}:${row.username.toLowerCase()}`;
    let feed = feedCache.get(cacheKey);

    if (!feed) {
      try {
        if (row.platform === "INSTAGRAM") {
          feed = await igScraper(row.username);
        } else if (row.platform === "TIKTOK") {
          feed = await ttScraper(row.username);
        } else {
          // YouTube + anything else — no scraper wired up here.
          logger.warn(
            JSON.stringify({
              event: "row-outcome",
              rowId: row.id,
              platform: row.platform,
              username: row.username,
              platformVideoId: row.platformVideoId,
              decision: "skipped-unsupported-platform",
            }),
          );
          continue;
        }
        feedCache.set(cacheKey, feed);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isPermanentScrapeError(err)) {
          // Permanent — mark this row (and any subsequent rows from this
          // same creator we encounter) as deleted-or-private.
          if (!dryRun) {
            try {
              await persistUnEnrichable(
                table,
                row.id,
                UNENRICHABLE_REASON.DELETED,
              );
              markedUnEnrichable++;
            } catch (writeErr) {
              errors++;
              logger.warn(
                `[backfill-mediaurls] DB write failed for ${row.id}: ${
                  writeErr instanceof Error ? writeErr.message : String(writeErr)
                }`,
              );
            }
          } else {
            markedUnEnrichable++;
          }
          // Cache an empty array so we don't re-scrape this creator next
          // row — every other row from this creator gets the same fate.
          feedCache.set(cacheKey, []);
          logger.log(
            JSON.stringify({
              event: "row-outcome",
              rowId: row.id,
              platform: row.platform,
              username: row.username,
              platformVideoId: row.platformVideoId,
              decision: "marked-deleted",
              reason: msg,
            }),
          );
          if (i < candidates.length - 1) {
            await sleep(perRowDelayMs);
          }
          continue;
        }
        // Transient — record and move on.
        errors++;
        logger.warn(
          JSON.stringify({
            event: "row-outcome",
            rowId: row.id,
            platform: row.platform,
            username: row.username,
            platformVideoId: row.platformVideoId,
            decision: "transient-error",
            reason: msg,
          }),
        );
        if (i < candidates.length - 1) {
          await sleep(perRowDelayMs);
        }
        continue;
      }
    }

    // We have a feed (possibly empty after a permanent failure) — look up.
    const match = feed.find(
      (v) => v.platformVideoId === row.platformVideoId,
    );

    if (!match) {
      // Post is gone from the creator's recent feed — treat as deleted.
      // The creator feed scraper returns the most recent N posts; an older
      // post no longer in the feed could still exist on the platform, but
      // we lose the ability to backfill its mediaUrl either way, so the
      // result is equivalent: unEnrichable.
      if (!dryRun) {
        try {
          await persistUnEnrichable(
            table,
            row.id,
            UNENRICHABLE_REASON.DELETED,
          );
          markedUnEnrichable++;
        } catch (writeErr) {
          errors++;
          logger.warn(
            `[backfill-mediaurls] DB write failed for ${row.id}: ${
              writeErr instanceof Error ? writeErr.message : String(writeErr)
            }`,
          );
          continue;
        }
      } else {
        markedUnEnrichable++;
      }
      logger.log(
        JSON.stringify({
          event: "row-outcome",
          rowId: row.id,
          platform: row.platform,
          username: row.username,
          platformVideoId: row.platformVideoId,
          decision: "marked-deleted",
        }),
      );
      if (i < candidates.length - 1) {
        await sleep(perRowDelayMs);
      }
      continue;
    }

    if (!match.mediaUrl) {
      // Found, but the scraper still didn't return a mediaUrl. Could be a
      // carousel post (IG image-only) or a stories pin we don't have CDN
      // access to. Either way, no way to transcribe it.
      if (!dryRun) {
        try {
          await persistUnEnrichable(
            table,
            row.id,
            UNENRICHABLE_REASON.NO_MEDIA,
          );
          markedUnEnrichable++;
        } catch (writeErr) {
          errors++;
          logger.warn(
            `[backfill-mediaurls] DB write failed for ${row.id}: ${
              writeErr instanceof Error ? writeErr.message : String(writeErr)
            }`,
          );
          continue;
        }
      } else {
        markedUnEnrichable++;
      }
      logger.log(
        JSON.stringify({
          event: "row-outcome",
          rowId: row.id,
          platform: row.platform,
          username: row.username,
          platformVideoId: row.platformVideoId,
          decision: "marked-no-media",
        }),
      );
      if (i < candidates.length - 1) {
        await sleep(perRowDelayMs);
      }
      continue;
    }

    // Happy path — write the mediaUrl, leave unEnrichable=false so the
    // enrich worker claims this row on its next tick.
    if (!dryRun) {
      try {
        await persistFixed(table, row.id, match.mediaUrl);
        fixed++;
      } catch (writeErr) {
        errors++;
        logger.warn(
          `[backfill-mediaurls] DB write failed for ${row.id}: ${
            writeErr instanceof Error ? writeErr.message : String(writeErr)
          }`,
        );
        continue;
      }
    } else {
      fixed++;
    }
    logger.log(
      JSON.stringify({
        event: "row-outcome",
        rowId: row.id,
        platform: row.platform,
        username: row.username,
        platformVideoId: row.platformVideoId,
        decision: "fixed",
        newMediaUrl: match.mediaUrl,
      }),
    );

    if (i < candidates.length - 1) {
      await sleep(perRowDelayMs);
    }
  }

  const summary: BackfillSummary = {
    scanned: candidates.length,
    fixed,
    markedUnEnrichable,
    errors,
    dryRun,
  };

  logger.log(
    `[backfill-mediaurls] summary ${JSON.stringify(summary)}`,
  );

  return summary;
}
