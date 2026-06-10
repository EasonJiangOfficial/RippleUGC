/**
 * Popular-creator daily sync — pure (no BullMQ) per-creator incremental
 * scrape + upsert logic. Used by:
 *
 *   - worker/popular-creator-daily-sync.ts  — daily tick over every popular
 *     creator. Enqueues newly-inserted PublicCreatorVideo ids into
 *     popularCreatorEnrichQueue so they get transcribed/embedded same-day
 *     instead of waiting for the 15-min enrich tick to notice them.
 *
 *   - app/api/admin/inspiration/sync-popular-creators/route.ts  — admin
 *     one-shot trigger (all popular creators, or scoped to a single id).
 *
 * Design notes
 * ────────────
 * Scrape backends (instagram-looter2 for IG, yt-dlp/RapidAPI fallback for
 * TikTok) return up to PER_CREATOR_VIDEO_LIMIT videos newest-first. We then
 * filter by `postedAt >= cursor`, where:
 *
 *   cursor = max(creator.lastScrapedAt - overlapDays, now - 90 days)
 *
 * The 14-day overlap re-fetches the last two weeks of videos every run —
 * that's what catches view-count drift on recent posts without needing a
 * separate metric scrape. (Free quota-wise: the scrape always fetches the
 * newest page regardless; the cursor only widens which rows get updated.) The 90-day floor keeps a never-scraped creator's first
 * sync from pulling years of history (still capped by the per-page video
 * limit, but this is a defense-in-depth).
 *
 * Idempotency: every upsert uses the (creatorId, platformVideoId) unique
 * constraint. Re-running the same sync produces 0 new rows on the second
 * run — only update writes for stable metadata. The enrich worker's own
 * `enrichedAt IS NULL` filter prevents any double ASR call even if we
 * over-enqueue here.
 *
 * YouTube creators are skipped — the scrape path differs (the existing
 * scrapeQueue worker already lacks a YouTube branch). Marked TODO inline.
 */
import { prisma } from "@/lib/prisma";
import {
  scrapeInstagramViaRapidApi,
  scrapeInstagramViaWebApi,
} from "@/lib/scrape/instagram-inspiration";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";
import type { InspirationVideoData } from "@/lib/scrape/instagram-inspiration";
import { mirrorThumbnails } from "@/lib/inspiration/thumbnail-mirror";

/**
 * Returns true only when `arr` is a non-empty array. Mirrors the guard in
 * refresh-public-creator.ts — `if (!videos)` treats `[]` as truthy, which
 * lets a successful-but-empty response (rate-limited / banned / 0 posts)
 * short-circuit the IG fallback chain and falsely look like a "successful
 * 0-video scrape". Use this guard so an empty result correctly falls through
 * to the next strategy instead of clearing scrapeError on a sick account.
 */
function hasResults(
  arr: InspirationVideoData[] | null | undefined,
): arr is InspirationVideoData[] {
  return Array.isArray(arr) && arr.length > 0;
}

/**
 * Scrape an Instagram creator for the daily-sync path with a resilient
 * fallback chain that mirrors refresh-public-creator.ts:
 *
 *   1) RapidAPI (instagram-scraper-stable-api) — the historical sync backend
 *   2) Free web API (proxy'd, no cost/quota) — the resilience backstop
 *
 * Ordering note: the sync path historically scraped via RapidAPI first, so we
 * keep that primary to preserve view-count fidelity (RapidAPI exposes
 * canonical play_count), then fall back to the free web API when RapidAPI is
 * unavailable (missing/lapsed/quota-exhausted key) or returns nothing. This is
 * the durable fix for "0 videos" when RAPIDAPI_KEY lapses: instead of failing
 * outright, the sync now degrades to the proxy'd free path.
 *
 * Throws (with all collected per-strategy reasons) only when EVERY strategy
 * failed or returned empty — so the caller writes a non-null scrapeError on a
 * genuine hard failure and never silently records a clean empty result.
 */
async function scrapeInstagramForSync(
  username: string,
  videoLimit: number,
): Promise<InspirationVideoData[]> {
  const errors: string[] = [];
  let scraped: InspirationVideoData[] | undefined;

  // Observability: a missing key is the #1 operational cause of "0 videos".
  // Emit a distinctive WARN at the start of the sync attempt — the exact tag
  // operators grep in Railway logs (mirrors refresh-public-creator.ts:122-125,
  // tagged for the sync path).
  const hasRapidApiKey = Boolean(process.env.RAPIDAPI_KEY);
  if (!hasRapidApiKey) {
    console.warn(
      "[popular-creator-sync] bail=no-rapidapi-key — RAPIDAPI_KEY not set; " +
        `skipping RapidAPI for @${username}, using free web-API fallback only`,
    );
    errors.push("RapidAPI: skipped (no RAPIDAPI_KEY configured)");
  } else {
    // 1) RapidAPI (paid, canonical view counts). The daily-sync path is a
    // deferrable batch job, so it runs at the "bulk" budget tier — blocked
    // at 80% of the looter2 daily call budget to reserve headroom for
    // user-triggered scrapes.
    try {
      scraped = await scrapeInstagramViaRapidApi(
        username,
        videoLimit,
        undefined,
        "bulk",
      );
      if (!hasResults(scraped)) {
        errors.push("RapidAPI: returned 0 videos");
        console.warn(
          `[popular-creator-sync] RapidAPI returned 0 videos for @${username}, trying web API`,
        );
      }
    } catch (rapidErr: unknown) {
      // Daily budget exhausted: rethrow IMMEDIATELY (skip the web-API
      // fallback). This is not a creator-level failure — the worker loop
      // must see the typed error and stop the tick instead of re-checking
      // the gate once per remaining creator.
      if (rapidErr instanceof Looter2BudgetExhaustedError) throw rapidErr;
      const rapidMsg =
        rapidErr instanceof Error ? rapidErr.message : String(rapidErr);
      errors.push(`RapidAPI: ${rapidMsg}`);
      console.warn(
        `[popular-creator-sync] RapidAPI failed for @${username}: ${rapidMsg}, trying web API`,
      );
    }
  }

  // 2) Free web API (proxy'd) — the resilience backstop. Runs whenever
  // RapidAPI was skipped (no key) or did not return any usable videos.
  if (!hasResults(scraped)) {
    try {
      scraped = await scrapeInstagramViaWebApi(username, videoLimit);
      if (!hasResults(scraped)) {
        errors.push("Web API: returned 0 videos");
      }
    } catch (webErr: unknown) {
      const webMsg = webErr instanceof Error ? webErr.message : String(webErr);
      errors.push(`Web API: ${webMsg}`);
      console.warn(
        `[popular-creator-sync] Web API failed for @${username}: ${webMsg}`,
      );
    }
  }

  if (!hasResults(scraped)) {
    // Every strategy either threw or returned empty. Surface a hard failure so
    // the caller writes a non-null scrapeError — never let a thrown provider
    // error get swallowed into a clean empty result.
    throw new Error(
      `Could not scrape @${username}. All Instagram methods failed: ${errors.join(" | ")}`,
    );
  }

  return scraped;
}

export interface SyncCreatorOptions {
  /** Days to overlap with the previous sync (default 7). */
  overlapDays?: number;
  /** Max videos to pull per creator (default 20). */
  videoLimit?: number;
  /** Floor on how far back the first-time sync looks (default 90 days). */
  maxLookbackDays?: number;
}

export interface SyncCreatorResult {
  creatorId: string;
  platform: string;
  username: string;
  /** Number of brand-new PublicCreatorVideo rows inserted. */
  newVideoCount: number;
  /** Existing rows whose metadata was refreshed. */
  updatedVideoCount: number;
  /** IDs of the brand-new rows — the caller enqueues these for enrichment. */
  newVideoIds: string[];
  /** Scrape error message (set on creator.scrapeError). undefined on success. */
  error?: string;
  /** True when the creator was skipped (not popular, YouTube, etc.). */
  skipped?: boolean;
  /** Reason the creator was skipped — for log diagnostics. */
  skipReason?: string;
}

const DEFAULT_OVERLAP_DAYS = 14;
const DEFAULT_VIDEO_LIMIT = 20;
const DEFAULT_MAX_LOOKBACK_DAYS = 90;

/**
 * Compute the cursor-date we filter scraped videos against.
 *
 *   cursor = max(lastScrapedAt - overlapDays, now - maxLookbackDays)
 *
 * Exported for direct unit testing without round-tripping through Prisma.
 */
export function computeSyncCursor(
  lastScrapedAt: Date | null,
  now: Date,
  overlapDays: number,
  maxLookbackDays: number,
): Date {
  const floor = new Date(now.getTime() - maxLookbackDays * 24 * 60 * 60 * 1000);
  if (!lastScrapedAt) return floor;
  const overlap = new Date(
    lastScrapedAt.getTime() - overlapDays * 24 * 60 * 60 * 1000,
  );
  return overlap.getTime() > floor.getTime() ? overlap : floor;
}

/**
 * Sync a single popular creator: scrape latest videos, upsert by
 * (creatorId, platformVideoId), classify each as new vs updated.
 *
 * Pure data layer — does NOT enqueue BullMQ jobs. The caller (worker or
 * admin route) decides whether to push newVideoIds into the enrich queue.
 *
 * Resolves on every scrape failure (caught and surfaced via `error`) with
 * ONE deliberate exception: {@link Looter2BudgetExhaustedError} is rethrown
 * untouched. The daily looter2 budget running out is not a creator-level
 * failure — no scrapeError is written (the creator is fine), and the worker
 * loop catches the typed error to stop the whole tick instead of burning a
 * gate check per remaining creator.
 */
export async function syncCreator(
  creatorId: string,
  options: SyncCreatorOptions = {},
): Promise<SyncCreatorResult> {
  const overlapDays = options.overlapDays ?? DEFAULT_OVERLAP_DAYS;
  const videoLimit = options.videoLimit ?? DEFAULT_VIDEO_LIMIT;
  const maxLookbackDays = options.maxLookbackDays ?? DEFAULT_MAX_LOOKBACK_DAYS;

  const creator = await prisma.publicCreator.findUnique({
    where: { id: creatorId },
    select: {
      id: true,
      platform: true,
      username: true,
      isPopular: true,
      lastScrapedAt: true,
    },
  });

  if (!creator) {
    return {
      creatorId,
      platform: "UNKNOWN",
      username: "unknown",
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
      skipped: true,
      skipReason: "creator-not-found",
    };
  }

  if (!creator.isPopular) {
    return {
      creatorId: creator.id,
      platform: creator.platform,
      username: creator.username,
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
      skipped: true,
      skipReason: "not-popular",
    };
  }

  // TODO: implement YouTube scrape path — for now, skip to avoid silently
  // falling through to a different platform's scraper. Mirrors the guard in
  // refresh-public-creator.ts.
  if (creator.platform === "YOUTUBE") {
    return {
      creatorId: creator.id,
      platform: creator.platform,
      username: creator.username,
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
      skipped: true,
      skipReason: "youtube-not-implemented",
    };
  }

  const cursor = computeSyncCursor(
    creator.lastScrapedAt,
    new Date(),
    overlapDays,
    maxLookbackDays,
  );

  let scraped: InspirationVideoData[] = [];
  try {
    if (creator.platform === "INSTAGRAM") {
      // Resilient chain: RapidAPI → free web-API fallback. Throws only when
      // BOTH strategies fail/return empty, so a real provider error reaches
      // the catch below and writes scrapeError (never a silent 0).
      scraped = await scrapeInstagramForSync(creator.username, videoLimit);
    } else if (creator.platform === "TIKTOK") {
      scraped = await scrapeTikTokInspiration(creator.username, videoLimit);
    } else {
      // Defensive fallback — should never hit thanks to the explicit checks above.
      return {
        creatorId: creator.id,
        platform: creator.platform,
        username: creator.username,
        newVideoCount: 0,
        updatedVideoCount: 0,
        newVideoIds: [],
        skipped: true,
        skipReason: `unsupported-platform:${creator.platform}`,
      };
    }
  } catch (err) {
    // Budget exhaustion propagates to the worker loop — see the fn doc.
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(
      `[popular-creator-sync] Scrape failed for @${creator.username} (${creator.platform}): ${errMsg}`,
    );
    await prisma.publicCreator
      .update({
        where: { id: creator.id },
        data: { scrapeError: errMsg },
      })
      .catch(() => {
        // Surface only the original error — a secondary DB hiccup is logged
        // and ignored so the caller still sees the real reason.
      });
    return {
      creatorId: creator.id,
      platform: creator.platform,
      username: creator.username,
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
      error: errMsg,
    };
  }

  // Filter to the overlap window. We don't rely on the scraper returning
  // strict newest-first ordering — filter every item explicitly so out-of-
  // order results (rare but possible on the fallback chains) still respect
  // the cursor.
  const candidates = scraped.filter((v) => v.postedAt.getTime() >= cursor.getTime());

  if (candidates.length === 0) {
    // Healthy empty result — bump lastScrapedAt + clear any prior error so
    // the creator doesn't get stuck in a re-tried error state.
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: { lastScrapedAt: new Date(), scrapeError: null },
    });
    return {
      creatorId: creator.id,
      platform: creator.platform,
      username: creator.username,
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
    };
  }

  // Pre-fetch which platformVideoIds we already have so a single batched
  // query tells us new vs update. Upsert is still used per-row for atomic
  // metric updates — the existing-set is only the new/old classifier.
  //
  // platformVideoId scoping (post-mortem #7) — scoping by `creatorId` is
  // STRICTER than scoping by `platform`, because each PublicCreator has
  // exactly one platform. So this query is already safe; the platform is
  // implicit through the creator relation.
  const platformIds = candidates.map((v) => v.platformVideoId);
  const existingRows = await prisma.publicCreatorVideo.findMany({
    where: { creatorId: creator.id, platformVideoId: { in: platformIds } },
    select: { platformVideoId: true },
  });
  const existingIds = new Set(existingRows.map((r) => r.platformVideoId));

  // Mirror each scraped thumbnail to durable storage BEFORE the upsert loop.
  // The raw IG/TikTok CDN URLs are signed and expire within hours; the
  // /api/proxy/thumbnail route does NOT re-sign them, so a stored signed URL
  // renders a blank card once it expires. Mirroring downloads the bytes into
  // our own S3/CDN and returns a durable URL. Done as a bounded-concurrency
  // batch (default 5 in-flight) so a 50-video creator sync neither serializes
  // 50 network round-trips nor blasts 50 at once. Best-effort and idempotent:
  // already-durable URLs are skipped (no re-download) and any mirror failure
  // falls back to the original URL — it can never throw or abort the sync.
  const mirroredThumbnails = await mirrorThumbnails(
    candidates.map((v) => ({
      key: `creator-${creator.id}-${v.platformVideoId}`,
      url: v.thumbnailUrl,
    })),
  );

  const newVideoIds: string[] = [];
  let updatedVideoCount = 0;

  for (let i = 0; i < candidates.length; i++) {
    const v = candidates[i];
    const thumbnailUrl = mirroredThumbnails[i];
    const wasExisting = existingIds.has(v.platformVideoId);
    const row = await prisma.publicCreatorVideo.upsert({
      where: {
        creatorId_platformVideoId: {
          creatorId: creator.id,
          platformVideoId: v.platformVideoId,
        },
      },
      create: {
        creatorId: creator.id,
        platformVideoId: v.platformVideoId,
        caption: v.caption,
        thumbnailUrl,
        mediaUrl: v.mediaUrl ?? null,
        postUrl: v.postUrl,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        commentCount: v.commentCount,
        postedAt: v.postedAt,
      },
      update: {
        caption: v.caption,
        thumbnailUrl,
        // Don't overwrite a known mediaUrl with null — the IG scraper
        // sometimes omits it on second pass, and a null wipe here would
        // break enrichment retries.
        mediaUrl: v.mediaUrl ?? undefined,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        commentCount: v.commentCount,
      },
      select: { id: true },
    });

    if (wasExisting) {
      updatedVideoCount++;
    } else {
      newVideoIds.push(row.id);
    }
  }

  await prisma.publicCreator.update({
    where: { id: creator.id },
    data: { lastScrapedAt: new Date(), scrapeError: null },
  });

  return {
    creatorId: creator.id,
    platform: creator.platform,
    username: creator.username,
    newVideoCount: newVideoIds.length,
    updatedVideoCount,
    newVideoIds,
  };
}
