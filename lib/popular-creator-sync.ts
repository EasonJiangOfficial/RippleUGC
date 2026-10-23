/**
 * Popular-creator daily sync — pure (no BullMQ) per-creator incremental
 * scrape + upsert logic. Used by:
 *
 *   - worker/popular-creator-daily-sync.ts  — daily tick over every popular
 *     OR active-campaign-linked-as-inspiration-source creator. Enqueues
 *     newly-inserted PublicCreatorVideo ids into popularCreatorEnrichQueue so
 *     they get transcribed/embedded same-day instead of waiting for the
 *     15-min enrich tick to notice them.
 *
 *   - app/api/admin/inspiration/sync-popular-creators/route.ts  — admin
 *     one-shot trigger (all popular creators, or scoped to a single id).
 *
 * Coverage guard: {@link syncCreator} accepts a creator that is isPopular
 * OR linked into an ACTIVE (non-archived, non-master) campaign as an
 * inspiration source (see {@link ELIGIBLE_CAMPAIGN_LINK_WHERE} — deliberately
 * PLAN-AGNOSTIC, see that constant's doc comment for why), and skips (reason
 * "not-popular-or-linked") anything that is neither — see the guard's own
 * doc comment for why this exists.
 *
 * Design notes
 * ────────────
 * Scrape backends (instagram-looter2 for IG, tiktok-api23 RapidAPI for
 * TikTok) return up to PER_CREATOR_VIDEO_LIMIT videos newest-first. Both are
 * unproxied RapidAPI providers — the IG path's former free-web-API fallback
 * (proxy-dependent) was removed; see scrapeInstagramForSync's doc comment.
 *
 * INITIAL vs SUBSEQUENT sync (looter2-budget reduction)
 * ─────────────────────────────────────────────────────
 * The FIRST sync of a creator (no PublicCreatorVideo rows yet) is a FULL
 * backfill — cursor = epoch 0, pull the entire available history (still
 * bounded by the per-page video limit). EVERY sync after that uses a 7-day
 * window and ALSO ages out previously-tracked videos older than 7 days via a
 * soft-retire marker (`retiredAt`). Because the tiered metric-refresh worker
 * filters `retiredAt IS NULL`, retention keeps the day-to-day refresh set tiny
 * — that's what stops the bulk-tier looter2 burn from maxing out the daily
 * budget and starving user-triggered "interactive" scrapes.
 *
 * Subsequent-sync cursor:
 *
 *   cursor = max(creator.lastScrapedAt - overlapDays, now - 7 days)
 *
 * The overlap re-fetches recent videos every run — that's what catches
 * view-count drift on recent posts without needing a separate metric scrape.
 * (Free quota-wise: the scrape always fetches the newest page regardless; the
 * cursor only widens which rows get updated.)
 *
 * Age-out SAFETY: `retiredAt` is a soft marker, never a delete — a row a user
 * references from the planner (ScheduledPost.referenceVideoId of type
 * PUBLIC_CREATOR_VIDEO) keeps all its data, and such referenced rows are
 * additionally excluded from the retire set so they stay in the refresh loop.
 * See {@link retireStaleVideos}.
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
  HANDLE_ALIVE_WHERE,
  classifyHandleScrapeSignal,
  handleDeadUpdateFields,
  type HandleDeadStateSnapshot,
} from "@/lib/inspiration/handle-dead-state";
import type { Prisma } from "@prisma/client";
import { scrapeInstagramViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";
import {
  INSPIRATION_BACKFILL_FETCH,
  INSPIRATION_BACKFILL_TARGET,
} from "@/lib/scrape/incremental-sync";
import {
  PFM_SOURCED_CREATOR_WHERE,
  tryPfmPreferredRefresh,
} from "@/lib/scrape/pfm-preferred";
import {
  fetchYouTubeCreatorVideos,
  youtubeChannelCreatorFields,
} from "@/lib/scrape/youtube-inspiration";
import type { InspirationVideoData } from "@/lib/scrape/instagram-inspiration";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";
import { fastFields } from "@/lib/inspiration/fast-fields";
import {
  deriveAutoIsPopular,
  type AutoPopularityInputs,
} from "@/lib/inspiration/popular-view-threshold";
import { feedDisplayNameFill } from "@/lib/inspiration/creator-display-name";
import { formatHandle } from "@/lib/platform-display";

/**
 * SHARED eligibility predicate — the single source of truth for "is this
 * PublicCreator's campaign link to a campaign worth keeping fresh?"
 *
 * INTENTIONALLY PLAN-AGNOSTIC. This predicate only cuts the UNAMBIGUOUS
 * waste: a creator linked ONLY to a soft-archived or master (template, not a
 * real running campaign) campaign. A soft-archive keeps its CampaignRefreshLink
 * rows alive (only a hard delete cascades them away), so without this filter a
 * creator whose only link is to an archived/master campaign gets daily-scraped
 * for nothing. Every creator serving an ACTIVE campaign — of ANY plan — is kept.
 *
 * BOTH the daily-sync selection where-shape (below) and syncCreator's own
 * guard reference THIS SAME object (never a re-typed literal), so they
 * cannot drift apart — see {@link CAMPAIGN_LINKED_INSPIRATION_WHERE} and the
 * guard in {@link syncCreator}.
 */
export const ELIGIBLE_CAMPAIGN_LINK_WHERE: Prisma.CampaignWhereInput = {
  archivedAt: null,
  isMaster: false,
};

/**
 * Prisma filter: a PublicCreator that is linked into at least one active
 * (non-archived, non-master) campaign as an inspiration source
 * (PublicCreator → refreshTargets → RefreshTarget → campaignLinks →
 * CampaignRefreshLink → campaign). Used both as an `OR` arm in the
 * daily-sync selection and (via the same nested shape) inside syncCreator's
 * own existence-check select.
 */
export const CAMPAIGN_LINKED_INSPIRATION_WHERE: Prisma.PublicCreatorWhereInput = {
  refreshTargets: {
    some: {
      campaignLinks: {
        some: { campaign: ELIGIBLE_CAMPAIGN_LINK_WHERE },
      },
    },
  },
};

/**
 * Platforms syncCreator can NEVER actually scrape. FACEBOOK falls through to
 * the defensive `unsupported-platform:` fallback — no data source exists for
 * it and none is planned. Excluding it at the selection where-level stops the
 * daily tick from re-selecting + re-pacing (2s per creator) through creators
 * that can never do anything but skip.
 *
 * ⚠️ YOUTUBE WAS REMOVED FROM THIS LIST (2026-09-02) and must not come back:
 * it now has a real source, the official YouTube Data API v3
 * (lib/scrape/youtube-inspiration.ts, 3 quota units per creator). While it
 * sat here, every YouTube selector filtered it out and 66 YouTube
 * PublicCreator rows had never been scraped once. FACEBOOK is the ONLY
 * member, and a guard test asserts exactly that.
 */
const UNSYNCABLE_PLATFORMS = ["FACEBOOK"] as const;

/**
 * "This row has SOME way to refresh." Either its platform has a scraper, OR
 * the row carries a live Post-for-Me source account, which
 * `tryPfmPreferredRefresh` can read already-synced `PlatformPost` rows from
 * for free (see PFM_SOURCED_CREATOR_WHERE).
 *
 * The second arm is why the YouTube half of the corpus stopped syncing: rows
 * were minted for YOUTUBE/FACEBOOK that every selector then filtered out
 * before a job could be enqueued, so `refreshPublicCreator` never once ran on
 * them (all 85 had `lastScrapedAt = NULL`, and its unsupported-platform skip
 * stamps that column). Measured 2026-09-02 against the local snapshot: 32 of
 * 66 YouTube rows carry a live PFM source account and become refreshable; the
 * other 34 (and ALL 19 FACEBOOK rows, none of which has the FK at all, and
 * which the first arm of PFM_SOURCED_CREATOR_WHERE excludes structurally)
 * stay inert, which is correct — there is no YouTube or Facebook provider
 * anywhere in this repo.
 *
 * Exported so the stray-rotation selector in
 * worker/refresh-orchestrator-tick.ts uses this SAME object and the two
 * selections cannot drift.
 */
export const SCRAPE_ELIGIBLE_CREATOR_WHERE: Prisma.PublicCreatorWhereInput = {
  OR: [
    { platform: { notIn: [...UNSYNCABLE_PLATFORMS] } },
    PFM_SOURCED_CREATOR_WHERE,
  ],
};

/**
 * A PublicCreator auto-sourced from a creator's own connected account
 * (lib/inspiration/connected-account-popular-sync.ts) whose backing account
 * is still live. MUST be in the daily-sync target set even while
 * `isPopular` is still false (0 videos, or under the review bar) —
 * otherwise a freshly-reconciled row could NEVER accumulate the views that
 * put it in front of an admin in the review queue
 * (lib/inspiration/popular-review-queue.ts): the scrape IS what moves
 * `maxVideoViews`, and that column is the queue's predicate. Once a creator
 * disconnects (or is deleted), the reconciler's churn pass flips
 * `autoActive` false, which drops the row out of this arm on the very next
 * tick — no separate "excluded from future sync" bookkeeping needed.
 */
const AUTO_SOURCED_ACTIVE_WHERE: Prisma.PublicCreatorWhereInput = {
  source: "PLATFORM",
  autoActive: true,
};

/**
 * Full selection where-shape for the daily-sync tick's non-scoped findMany:
 * isPopular OR linked to an eligible campaign OR auto-sourced-and-active,
 * excluding platforms that can never actually sync. Exported so
 * worker/popular-creator-daily-sync.ts imports this SAME object rather than
 * re-typing it (lib → worker is the only allowed import direction between
 * these two modules).
 */

/** Pull the handle-dead snapshot columns off a PublicCreator row select. */
function handleDeadSnapshot(row: Partial<HandleDeadStateSnapshot>): HandleDeadStateSnapshot {
  return {
    handleDeadAt: row.handleDeadAt ?? null,
    handleDeadReason: row.handleDeadReason ?? null,
    handleDeadConfirmedCount: row.handleDeadConfirmedCount ?? 0,
    handleDeadLastAttemptAt: row.handleDeadLastAttemptAt ?? null,
  };
}

export const POPULAR_OR_LINKED_SELECTION_WHERE: Prisma.PublicCreatorWhereInput = {
  // `AND` rather than a second top-level `platform` key: this object already
  // owns `OR` (the popular/linked/auto-sourced arms) and Prisma allows only
  // one per level.
  AND: [SCRAPE_ELIGIBLE_CREATOR_WHERE],
  // Dead handles stay out of every scrape selection — see
  // lib/inspiration/handle-dead-state.ts. Reuses HANDLE_ALIVE_WHERE by
  // reference so this filter cannot drift from other selection sites.
  ...HANDLE_ALIVE_WHERE,
  OR: [
    { isPopular: true },
    CAMPAIGN_LINKED_INSPIRATION_WHERE,
    AUTO_SOURCED_ACTIVE_WHERE,
  ],
};

/**
 * Returns true only when `arr` is a non-empty array. Mirrors the guard in
 * refresh-public-creator.ts — `if (!videos)` treats `[]` as truthy, which
 * would let a successful-but-empty response (rate-limited / banned / 0
 * posts) falsely look like a "healthy 0-video scrape" and clear scrapeError
 * on a sick account. Use this guard so an empty result is correctly treated
 * as a failure.
 */
function hasResults(
  arr: InspirationVideoData[] | null | undefined,
): arr is InspirationVideoData[] {
  return Array.isArray(arr) && arr.length > 0;
}

/**
 * Scrape an Instagram creator for the daily-sync path via the Looter2
 * RapidAPI provider — the sole strategy.
 *
 * Previously this had a second, resilience-backstop strategy: a free scrape
 * of IG's public web API, used whenever RapidAPI was unavailable or came
 * back empty (mirrors refresh-public-creator.ts's own former fallback
 * chain). That web-API path depended on the IPRoyal residential proxy to
 * have any chance of getting past IG's bot detection from a datacenter IP.
 * IPRoyal is out of credit and won't be topped up (owner decision), so the
 * fallback was removed along with the proxy helper (lib/scrape/proxy.ts).
 * The sync path now degrades the same way refresh-public-creator.ts always
 * has: a RapidAPI failure or empty result surfaces directly as a clean
 * scrapeError (see syncCreator's catch below) instead of falling through to
 * a proxy'd strategy that no longer exists.
 *
 * Throws when RapidAPI is unavailable (missing key), errors, or returns
 * empty — so the caller writes a non-null scrapeError on a genuine hard
 * failure and never silently records a clean empty result.
 * Looter2BudgetExhaustedError propagates unchanged — the caller treats a
 * daily-budget block as a deferral, not a failure (see syncCreator's catch).
 */
async function scrapeInstagramForSync(
  username: string,
  videoLimit: number,
): Promise<InspirationVideoData[]> {
  // Observability: a missing key is the #1 operational cause of "0 videos".
  // Emit a distinctive WARN — the exact tag operators grep in Railway logs
  // (mirrors refresh-public-creator.ts:122-125, tagged for the sync path).
  if (!process.env.RAPIDAPI_KEY) {
    console.warn(
      "[popular-creator-sync] bail=no-rapidapi-key — RAPIDAPI_KEY not set; " +
        `cannot scrape ${formatHandle(username)} (no fallback strategy remains)`,
    );
    throw new Error(
      `Could not scrape ${formatHandle(username)}. RapidAPI: skipped (no RAPIDAPI_KEY configured)`,
    );
  }

  // RapidAPI (paid, canonical view counts). The daily-sync path is a
  // deferrable batch job, so it runs at the "bulk" budget tier — blocked at
  // 80% of the looter2 daily call budget to reserve headroom for
  // user-triggered scrapes. A budget-exhausted throw propagates unchanged
  // (see this function's doc comment).
  const scraped = await scrapeInstagramViaRapidApi(
    username,
    videoLimit,
    undefined,
    "bulk",
  );
  if (!hasResults(scraped)) {
    throw new Error(`Could not scrape ${formatHandle(username)}. RapidAPI: returned 0 videos`);
  }

  return scraped;
}

export interface SyncCreatorOptions {
  /** Days to overlap with the previous sync (default 7). */
  overlapDays?: number;
  /** Max videos to pull per creator (default 20). */
  videoLimit?: number;
  /**
   * Floor on how far back a SUBSEQUENT sync looks (default 7 days).
   *
   * Note: while a creator has fewer than INSPIRATION_BACKFILL_TARGET stored
   * videos, every sync is a FULL backfill and ignores this floor entirely — it
   * pulls the creator's history (at least INSPIRATION_BACKFILL_FETCH posts). This
   * floor only narrows the window once a creator already has rows, so the
   * day-to-day metric-refresh set stays small. See {@link syncCreator}.
   */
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
  /** True when this was the creator's FIRST sync (full-history backfill). */
  initialSync: boolean;
  /**
   * Rows soft-retired by the age-out this run (subsequent syncs only). These
   * drop out of the metric-refresh set, shrinking the daily looter2 burn.
   */
  retiredVideoCount: number;
  /** Scrape error message (set on creator.scrapeError). undefined on success. */
  error?: string;
  /** True when the creator was skipped (not popular, YouTube, etc.). */
  skipped?: boolean;
  /** Reason the creator was skipped — for log diagnostics. */
  skipReason?: string;
}

const DEFAULT_OVERLAP_DAYS = 7;
const DEFAULT_VIDEO_LIMIT = 20;
/**
 * Floor on how far back a SUBSEQUENT (non-initial) sync looks. 7 days — the
 * retention window. After the initial full backfill we keep only the last 7
 * days of videos active, so subsequent syncs only need to re-scrape that
 * window AND the metric-refresh job re-polls far fewer rows (see RETENTION
 * age-out below). The INITIAL sync ignores this floor entirely (full history).
 */
const DEFAULT_MAX_LOOKBACK_DAYS = 7;

/**
 * Retention window for the soft-retire age-out: after the initial backfill,
 * PublicCreatorVideo rows posted older than this are stamped `retiredAt` so
 * the metric-refresh worker stops re-polling them. Tracks the subsequent-sync
 * lookback so the active set and the scrape window stay aligned.
 */
const RETENTION_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Compute the cursor-date we filter scraped videos against.
 *
 *   cursor = max(lastScrapedAt - overlapDays, now - maxLookbackDays)
 *
 * SPECIAL CASE — the INITIAL full backfill: when `isInitial` is true (the
 * creator has no stored videos yet), there is NO lookback floor. The cursor
 * is epoch 0 so the FIRST sync pulls the creator's entire available history
 * (still bounded by the per-page `videoLimit`). Every SUBSEQUENT sync uses the
 * normal `now - maxLookbackDays` (7-day) floor.
 *
 * Exported for direct unit testing without round-tripping through Prisma.
 */
export function computeSyncCursor(
  lastScrapedAt: Date | null,
  now: Date,
  overlapDays: number,
  maxLookbackDays: number,
  isInitial = false,
): Date {
  // Initial full backfill — no lookback limit, pull the whole history.
  if (isInitial) return new Date(0);
  const floor = new Date(now.getTime() - maxLookbackDays * MS_PER_DAY);
  if (!lastScrapedAt) return floor;
  const overlap = new Date(lastScrapedAt.getTime() - overlapDays * MS_PER_DAY);
  return overlap.getTime() > floor.getTime() ? overlap : floor;
}

/**
 * Safely soft-retire a creator's videos that fall OUTSIDE the retention
 * window after a subsequent sync, shrinking the metric-refresh set.
 *
 * SAFETY — never destructive
 * ──────────────────────────
 * This stamps `retiredAt` (a soft marker the metric-refresh worker filters
 * on); it NEVER hard-deletes a row. A retired row keeps all its data, so a
 * ScheduledPost that links it as a reference-video (referenceVideoId, type
 * PUBLIC_CREATOR_VIDEO — a user "recreating" that inspiration) still resolves
 * and the planner card keeps rendering. Soft-retire is therefore safe even for
 * referenced rows: there is nothing to break.
 *
 * To be doubly safe (and to keep referenced inspiration polling fresh for the
 * user who's actively recreating it), we EXCLUDE any row currently referenced
 * by a ScheduledPost from the retire set — those stay active in the refresh
 * loop. So a referenced row is never retired AND never deleted.
 *
 * Scope: only this creator's rows, only `retiredAt IS NULL` (idempotent —
 * already-retired rows are skipped), only `postedAt < cutoff`.
 *
 * Best-effort: never throws into the sync. A retire hiccup just means a few
 * extra rows stay in the refresh set until the next tick — it must not fail
 * an otherwise-successful sync.
 */
export async function retireStaleVideos(
  creatorId: string,
  cutoff: Date,
): Promise<number> {
  try {
    // Candidate rows: this creator's still-active videos older than the
    // retention cutoff. Pull ids so we can exclude the referenced ones.
    const stale = await prisma.publicCreatorVideo.findMany({
      where: {
        creatorId,
        retiredAt: null,
        postedAt: { lt: cutoff },
      },
      select: { id: true },
    });
    if (stale.length === 0) return 0;

    const staleIds = stale.map((r) => r.id);

    // Referential safety: never retire a row a user is actively referencing
    // from the planner (ScheduledPost.referenceVideoId, type
    // PUBLIC_CREATOR_VIDEO). Those stay active so the recreating user keeps
    // fresh metrics on their chosen inspiration.
    const referenced = await prisma.scheduledPost.findMany({
      where: {
        referenceVideoType: "PUBLIC_CREATOR_VIDEO",
        referenceVideoId: { in: staleIds },
      },
      select: { referenceVideoId: true },
    });
    const referencedIds = new Set(
      referenced
        .map((p) => p.referenceVideoId)
        .filter((id): id is string => id !== null),
    );

    const toRetire = staleIds.filter((id) => !referencedIds.has(id));
    if (toRetire.length === 0) return 0;

    const now = new Date();
    const res = await prisma.publicCreatorVideo.updateMany({
      where: { id: { in: toRetire } },
      data: { retiredAt: now },
    });
    return res.count;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[popular-creator-sync] age-out soft-retire failed for creator=${creatorId}: ${msg} — refresh set unchanged this tick`,
    );
    return 0;
  }
}

/**
 * Re-exported from lib/inspiration/popular-view-threshold.ts, which is where
 * the derivation now lives so that light consumers (the admin service, the
 * DB-only reconcile pass) can import it without pulling this module's scrape
 * dependencies into their bundle. Kept exported here because this is the
 * module every existing call site and test already imports it from.
 */
export { deriveAutoIsPopular, type AutoPopularityInputs };

/**
 * Recompute the two things a video sync can change about a creator's
 * popular-corpus standing: the denormalized `maxVideoViews` (drives the
 * "most viral" sort on listPopularCreators AND the admin review-queue
 * predicate) and the `isPopular` derivation. Aggregates across ALL of the
 * creator's PublicCreatorVideo rows (including soft-retired ones) — a
 * creator's all-time best video is what "gotten a video over 10,000 views"
 * means, not just its currently-active refresh-window rows.
 *
 * NOTE since 2026-07-26: `maxVideoViews` no longer feeds the `isPopular`
 * answer at all (views do not promote — see deriveAutoIsPopular). The two
 * outputs are computed together purely because one aggregate serves both the
 * column write and the flag write in a single round trip.
 *
 * Called from BOTH syncCreator success paths and from refreshPublicCreator's
 * stray-rotation path; `isPopular` is always defined, so callers write it
 * unconditionally.
 */
export async function recomputeAutoPopularity(
  creatorId: string,
  flags: Omit<AutoPopularityInputs, "maxVideoViews">,
): Promise<{ maxVideoViews: number; isPopular: boolean }> {
  const agg = await prisma.publicCreatorVideo.aggregate({
    where: { creatorId },
    _max: { viewCount: true },
  });
  const maxVideoViews = agg._max.viewCount ?? 0;
  return {
    maxVideoViews,
    isPopular: deriveAutoIsPopular({ ...flags, maxVideoViews }),
  };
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
      // Read so the feed scrape can FILL it when it is still null — never to
      // overwrite it. See feedDisplayNameFill for the precedence rules.
      displayName: true,
      isPopular: true,
      lastScrapedAt: true,
      // Auto-sourcing provenance — see AUTO_SOURCED_ACTIVE_WHERE (the third
      // guard arm below) and recomputeAutoPopularity (the post-scrape
      // qualification derivation at the bottom of this function).
      source: true,
      // Identity anchor for the PFM-preferred path (the YouTube branch
      // below). A pointer to ONE ConnectedAccount — never the ambiguous
      // username/channel-title proxy.
      sourcedFromConnectedAccountId: true,
      excludedByAdmin: true,
      promotedByAdmin: true,
      autoActive: true,
      // Handle-dead confirmation streak — merged into the same update that
      // stamps scrapeError / lastScrapedAt (see handleDeadUpdateFields).
      handleDeadAt: true,
      handleDeadReason: true,
      handleDeadConfirmedCount: true,
      handleDeadLastAttemptAt: true,
      // Needed only to evaluate the "campaign-linked" branch of the guard
      // below — do we count as an inspiration source for at least one
      // ACTIVE campaign (see ELIGIBLE_CAMPAIGN_LINK_WHERE)? The `where` on
      // campaignLinks pushes the eligibility filter into the DB query
      // itself, so a non-empty result here already means "linked to an
      // active campaign", not just "linked to something". `take: 1` DOES
      // fetch one real row (bounded to at most 1) — it is not a zero-row
      // existence probe; the fetched row's `id` is discarded, only
      // `.length > 0` is used below.
      refreshTargets: {
        select: {
          campaignLinks: {
            where: { campaign: ELIGIBLE_CAMPAIGN_LINK_WHERE },
            select: { id: true },
            take: 1,
          },
        },
      },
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
      initialSync: false,
      retiredVideoCount: 0,
      skipped: true,
      skipReason: "creator-not-found",
    };
  }

  // Coverage guard (freshness for campaign-linked inspiration sources): this
  // worker used to gate purely on isPopular. lib/refresh/inspiration-read.ts
  // (::listCampaignInspirationSourcesFromTargets) reads inspiration videos
  // from every campaign-linked PublicCreator regardless of isPopular, so a
  // linked-but-not-popular creator's videos were feeding brand-tier
  // inspiration surfaces while never getting refreshed here. Accept a
  // creator when it is EITHER isPopular OR linked into at least one ACTIVE
  // campaign as an inspiration source (the `campaignLinks` sub-select above
  // already applied that filter via ELIGIBLE_CAMPAIGN_LINK_WHERE — a link to
  // a soft-archived or master campaign does NOT count, since a soft-archive
  // keeps the CampaignRefreshLink row alive; only a hard delete cascades it
  // away). This predicate is deliberately PLAN-AGNOSTIC — see
  // ELIGIBLE_CAMPAIGN_LINK_WHERE's doc comment for why it does NOT also
  // require a specific plan or dailyVideos > 0. A creator that is
  // NEITHER popular nor actively-linked is still skipped — this guard
  // exists to keep arbitrary/no-longer-relevant PublicCreator rows (e.g.
  // one-off lookups from an old feature, or a creator whose only campaign
  // link has since archived) from silently burning scrape budget on every
  // tick.
  const isCampaignLinked = creator.refreshTargets.some(
    (rt) => rt.campaignLinks.length > 0,
  );
  // Auto-sourced-and-active (see AUTO_SOURCED_ACTIVE_WHERE): a freshly
  // reconciled connected-account row starts isPopular=false and isn't
  // campaign-linked, so without this third arm it would never be scraped —
  // and could therefore never accumulate the views needed to auto-promote
  // past POPULAR_VIEW_THRESHOLD (see recomputeAutoPopularity below).
  const isAutoSourcedActive = creator.source === "PLATFORM" && creator.autoActive;
  if (!creator.isPopular && !isCampaignLinked && !isAutoSourcedActive) {
    return {
      creatorId: creator.id,
      platform: creator.platform,
      username: creator.username,
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
      initialSync: false,
      retiredVideoCount: 0,
      skipped: true,
      skipReason: "not-popular-or-linked",
    };
  }

  // YouTube has no scraper and never will here — but a row that carries a
  // live Post-for-Me source account can still refresh, for free, out of the
  // already-synced `PlatformPost` table. `tryPfmPreferredRefresh` is
  // read-only: no PFM call, no RapidAPI call, no budget counter touched.
  //
  // A row with no such account (or whose account has no fresh sync) still
  // skips exactly as before. That is deliberate: a YouTube `username` is a
  // channel TITLE, so there is no safe way to guess an account for it, and
  // an empty row is strictly better than a row holding another channel's
  // videos. Mirrors the same branch in refresh-public-creator.ts.
  let pfmVideos: InspirationVideoData[] | null = null;
  let youtubeVideos: InspirationVideoData[] | null = null;
  let youtubeCreatorFields: Record<string, unknown> = {};
  if (creator.platform === "YOUTUBE") {
    const attempt = await tryPfmPreferredRefresh(creator, new Set());
    if (attempt.usedPfm) {
      pfmVideos = attempt.videos;
    } else {
      // YouTube Data API v3 — 3 quota units per creator, run AFTER the free
      // PFM path above. A `skipped` result means this row could not be
      // resolved to exactly ONE channel (a YouTube `username` is a channel
      // TITLE, and production has one title worn by up to 5 real channels),
      // or the channel has no uploads. Skipping is correct: a row holding
      // another channel's videos is silent corpus corruption.
      const yt = await fetchYouTubeCreatorVideos(creator, "bulk");
      if (yt.skipped) {
        return {
          creatorId: creator.id,
          platform: creator.platform,
          username: creator.username,
          newVideoCount: 0,
          updatedVideoCount: 0,
          newVideoIds: [],
          initialSync: false,
          retiredVideoCount: 0,
          skipped: true,
          skipReason: `youtube-${yt.skipped}`,
        };
      }
      youtubeVideos = yt.videos;
      if (yt.channel) {
        youtubeCreatorFields = youtubeChannelCreatorFields(yt.channel, creator);
      }
    }
  }

  // INITIAL vs SUBSEQUENT detection. The first time we sync a creator we have
  // no stored videos for them — pull their FULL history (no lookback floor).
  // Every sync after that uses the 7-day window so the metric-refresh set
  // stays small. We key off "does this creator already have a
  // PublicCreatorVideo row?" rather than lastScrapedAt: that timestamp is also
  // written by the separate refresh-public-creator path, so a creator could
  // have a stale lastScrapedAt with zero stored videos (e.g. a prior
  // all-failed scrape) and STILL need a full first backfill. The row count is
  // the authoritative "have we ever successfully ingested this creator?".
  const existingVideoCount = await prisma.publicCreatorVideo.count({
    where: { creatorId: creator.id },
  });
  // "Initial" means still under the backfill target, not "zero rows": one
  // seeded video (a pasted reference, a partial scrape) used to end the
  // backfill, and the 7-day cursor then kept that creator at 1-2 videos
  // forever. Owner 2026-10-17 — see INSPIRATION_BACKFILL_TARGET.
  const isInitial = existingVideoCount < INSPIRATION_BACKFILL_TARGET;
  // A backfill asks for enough posts to clear the target; a routine sync keeps
  // the caller's (smaller) page.
  const fetchLimit = isInitial
    ? Math.max(videoLimit, INSPIRATION_BACKFILL_FETCH)
    : videoLimit;

  const now = new Date();
  const cursor = computeSyncCursor(
    creator.lastScrapedAt,
    now,
    overlapDays,
    maxLookbackDays,
    isInitial,
  );

  let scraped: InspirationVideoData[] = [];
  try {
    if (pfmVideos) {
      // Sourced from PlatformPost above — no provider call of any kind.
      scraped = pfmVideos;
    } else if (creator.platform === "INSTAGRAM") {
      // RapidAPI (Looter2) only — see scrapeInstagramForSync's doc comment.
      // Throws on any failure/empty result, so a real provider error reaches
      // the catch below and writes scrapeError (never a silent 0).
      scraped = await scrapeInstagramForSync(creator.username, fetchLimit);
    } else if (creator.platform === "TIKTOK") {
      // PR-A item 9 — "bulk" tier, matching the IG branch above: this whole
      // function is the deferrable daily-sync batch job (see the module doc
      // comment), not a user-triggered scrape, regardless of whether the
      // caller is the 24h cron tick or the admin one-shot trigger route.
      scraped = await scrapeTikTokInspiration(creator.username, fetchLimit, "bulk");
    } else if (youtubeVideos) {
      // Already fetched above from the YouTube Data API — the fetch had to
      // happen there so an unresolvable identity could return a clean skip
      // before any of this function's cursor/retention bookkeeping ran.
      scraped = youtubeVideos;
    } else {
      // Defensive fallback — should never hit thanks to the explicit checks above.
      return {
        creatorId: creator.id,
        platform: creator.platform,
        username: creator.username,
        newVideoCount: 0,
        updatedVideoCount: 0,
        newVideoIds: [],
        initialSync: isInitial,
        retiredVideoCount: 0,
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
    const handleDead = handleDeadUpdateFields(
      handleDeadSnapshot(creator),
      classifyHandleScrapeSignal(errMsg),
      now,
    );
    await prisma.publicCreator
      .update({
        where: { id: creator.id },
        data: {
          lastScrapedAt: now,
          scrapeError: errMsg,
          ...(handleDead ?? {}),
        },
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
      initialSync: isInitial,
      retiredVideoCount: 0,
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
    // the creator doesn't get stuck in a re-tried error state. Still
    // recompute the auto-popularity derivation: a creator whose EXISTING
    // videos' view counts drifted past the threshold via a previous sync's
    // updated (not new) rows can qualify even on a sync with zero new posts.
    const { maxVideoViews, isPopular } = await recomputeAutoPopularity(
      creator.id,
      creator,
    );
    const handleDeadEmpty = handleDeadUpdateFields(
      handleDeadSnapshot(creator),
      { kind: "alive" },
      now,
    );
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: {
        lastScrapedAt: now,
        scrapeError: null,
        maxVideoViews,
        isPopular,
        // Derived from `scraped`, NOT `candidates`: the cursor filter above
        // can empty `candidates` while the scrape still returned real posts
        // (every one of them older than the overlap window). Those posts
        // carry the author's name just the same, and this is the one code
        // path where a creator with no NEW content would otherwise never
        // pick one up.
        ...feedDisplayNameFill(creator.displayName, scraped),
        ...(handleDeadEmpty ?? {}),
        // YouTube channel-level fields (ytChannelId / followerCount /
        // displayName / profilePicUrl); an empty object on every other platform.
        ...youtubeCreatorFields,
      },
    });
    // Still age out on a SUBSEQUENT sync: a creator who simply posted nothing
    // recently must still have rows that fell outside the retention window
    // soft-retired, so the metric-refresh set keeps shrinking. (Initial syncs
    // have no stored rows yet, so retention is a no-op.)
    const retiredVideoCount = isInitial
      ? 0
      : await retireStaleVideos(creator.id, new Date(now.getTime() - RETENTION_DAYS * MS_PER_DAY));
    return {
      creatorId: creator.id,
      platform: creator.platform,
      username: creator.username,
      newVideoCount: 0,
      updatedVideoCount: 0,
      newVideoIds: [],
      initialSync: isInitial,
      retiredVideoCount,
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
    const thumbnail = mirroredThumbnails[i];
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
        ...thumbnailMirrorFields(thumbnail),
        // Phase-1 (fast path) enrichment scalars — pure, zero-I/O, zero-cost
        // functions of the caption, so a synced row carries a hook + format
        // label immediately rather than after the enrich queue drains.
        // Create-branch ONLY: the `update` branch must never overwrite a
        // transcript-derived hook with a caption-derived one on re-sync. Does
        // NOT set `enrichedAt` — the row still owes a transcript + embedding,
        // and the daily-sync worker still enqueues `newVideoIds` for it.
        ...fastFields({ caption: v.caption }),
        mediaUrl: v.mediaUrl ?? null,
        postUrl: v.postUrl,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        commentCount: v.commentCount,
        postedAt: v.postedAt,
      },
      update: {
        caption: v.caption,
        ...thumbnailMirrorFields(thumbnail),
        // Don't overwrite a known mediaUrl with null — the IG scraper
        // sometimes omits it on second pass, and a null wipe here would
        // break enrichment retries.
        mediaUrl: v.mediaUrl ?? undefined,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        commentCount: v.commentCount,
        // A video re-scraped here is, by definition, inside the current sync
        // window — so it's active. Clear any stale retire marker from a prior
        // tick so it rejoins the metric-refresh set (the age-out below only
        // re-retires it once it ages back out of the retention window).
        retiredAt: null,
      },
      select: { id: true },
    });

    if (wasExisting) {
      updatedVideoCount++;
    } else {
      newVideoIds.push(row.id);
    }
  }

  // Recompute AFTER the video upserts above so a video that just crossed
  // POPULAR_VIEW_THRESHOLD this exact sync shows up in the admin review queue
  // immediately rather than a tick later. (Before 2026-07-26 this was the
  // "promoted automatically on next sync" mechanism; the owner replaced
  // auto-promotion with the approve/reject queue, so what lands instantly now
  // is the SUGGESTION, not the promotion.)
  const { maxVideoViews, isPopular } = await recomputeAutoPopularity(
    creator.id,
    creator,
  );
  const handleDeadOk = handleDeadUpdateFields(
    handleDeadSnapshot(creator),
    { kind: "alive" },
    now,
  );
  await prisma.publicCreator.update({
    where: { id: creator.id },
    data: {
      lastScrapedAt: now,
      scrapeError: null,
      maxVideoViews,
      isPopular,
      // FILL-IF-NULL only — a name already on the row came from a better
      // source (admin edit, or the provider's own profile endpoint) and is
      // never overwritten by a feed scrape. See
      // lib/inspiration/creator-display-name.ts for the precedence order.
      ...feedDisplayNameFill(creator.displayName, scraped),
      ...(handleDeadOk ?? {}),
      // YouTube channel-level fields (ytChannelId / followerCount /
      // displayName / profilePicUrl); an empty object on every other platform.
      ...youtubeCreatorFields,
    },
  });

  // RETENTION age-out (subsequent syncs only). The initial sync just backfilled
  // the full history — keep all of it active for one cycle so the first
  // metric-refresh pass sees it; retention kicks in from the next sync onward.
  // Soft-retire (never delete) every row older than the retention window so
  // the metric-refresh worker stops re-polling them — that's the burn we're
  // cutting. Referenced rows are preserved by retireStaleVideos itself.
  const retiredVideoCount = isInitial
    ? 0
    : await retireStaleVideos(creator.id, new Date(now.getTime() - RETENTION_DAYS * MS_PER_DAY));

  return {
    creatorId: creator.id,
    platform: creator.platform,
    username: creator.username,
    newVideoCount: newVideoIds.length,
    updatedVideoCount,
    newVideoIds,
    initialSync: isInitial,
    retiredVideoCount,
  };
}
