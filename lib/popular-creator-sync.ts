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
 * Scrape backends (instagram-looter2 for IG, yt-dlp/RapidAPI fallback for
 * TikTok) return up to PER_CREATOR_VIDEO_LIMIT videos newest-first.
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
import type { Prisma, PublicCreatorSource } from "@prisma/client";
import {
  scrapeInstagramViaRapidApi,
  scrapeInstagramViaWebApi,
} from "@/lib/scrape/instagram-inspiration";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";
import type { InspirationVideoData } from "@/lib/scrape/instagram-inspiration";
import { mirrorThumbnails } from "@/lib/inspiration/thumbnail-mirror";
import { qualifiesAsPopular } from "@/lib/inspiration/popular-view-threshold";

/**
 * SHARED eligibility predicate — the single source of truth for "is this
 * PublicCreator's campaign link to a campaign worth keeping fresh?"
 *
 * INTENTIONALLY PLAN-AGNOSTIC — this is NOT a mirror of
 * lib/ultra/script-drop.ts's own campaign filter, and that's deliberate, not
 * an oversight. script-drop additionally requires `dailyVideos > 0` AND the
 * campaign owner on `ULTRA_MANAGED_PLAN` (lib/ultra/managed.ts) — but as of
 * this PR there are ZERO campaigns owned by an ULTRA-plan user in prod (the
 * Ultra tier is pre-launch), so a predicate that also required those two
 * fields would select ZERO of the 242 campaign-linked creators and make this
 * PR a no-op. Today, campaign-linked PublicCreator rows serve BRAND-tier
 * campaign inspiration surfaces (any plan), not script-drop.
 *
 * So this predicate only cuts the UNAMBIGUOUS waste: a creator linked ONLY
 * to a soft-archived or master (template, not a real running campaign)
 * campaign. A soft-archive keeps its CampaignRefreshLink rows alive (only a
 * hard delete cascades them away), so without this filter a creator whose
 * only link is to an archived/master campaign gets daily-scraped for
 * nothing. Every creator serving an ACTIVE campaign — of ANY plan — is kept.
 * This also means the predicate will automatically start covering Ultra
 * campaigns' own inspiration sources the moment Ultra campaigns exist and
 * pick up CampaignRefreshLink rows, with no further code change needed here.
 * Revisit narrowing further (e.g. re-adding the dailyVideos/plan filter, or
 * scoping to script-drop specifically) once Ultra campaigns actually carry
 * inspiration links in prod.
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
 * Platforms syncCreator can NEVER actually scrape. YOUTUBE falls through to
 * an explicit skip inside syncCreator; FACEBOOK falls through to the
 * defensive `unsupported-platform:` fallback. Excluding them at the
 * selection where-level stops the daily tick from re-selecting + re-pacing
 * (2s per creator) through creators that can never do anything but skip.
 * Purely an efficiency change: behavior for those creators is unchanged
 * (they were always skipped downstream), just no longer re-selected.
 */
const UNSYNCABLE_PLATFORMS = ["YOUTUBE", "FACEBOOK"] as const;

/**
 * A PublicCreator auto-sourced from a creator's own connected account
 * (lib/inspiration/connected-account-popular-sync.ts) whose backing account
 * is still live. MUST be in the daily-sync target set even while
 * `isPopular` is still false (0 videos, or under the view threshold) —
 * otherwise a freshly-reconciled row could NEVER accumulate the views
 * needed to auto-promote (see `recomputeAutoPopularity` below): the scrape
 * IS the mechanism that recomputes the qualification check. Once a creator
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
export const POPULAR_OR_LINKED_SELECTION_WHERE: Prisma.PublicCreatorWhereInput = {
  platform: { notIn: [...UNSYNCABLE_PLATFORMS] },
  OR: [
    { isPopular: true },
    CAMPAIGN_LINKED_INSPIRATION_WHERE,
    AUTO_SOURCED_ACTIVE_WHERE,
  ],
};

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
  /**
   * Floor on how far back a SUBSEQUENT sync looks (default 7 days).
   *
   * Note: the FIRST sync of a creator (no existing PublicCreatorVideo rows)
   * is a FULL backfill and ignores this floor entirely — it pulls the
   * creator's whole available history (still bounded by `videoLimit`). This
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
 * Derive the `isPopular` write for a PLATFORM row after a (re)computed
 * `maxVideoViews` — the auto view-threshold promotion (owner ruling
 * 2026-07-23). Returns `undefined` for ADMIN rows, meaning "don't touch
 * isPopular at all" — admin curation is exclusively manual (setCreatorPopular
 * / removeCreatorFromInspiration), never derived. `excludedByAdmin` is a
 * PERMANENT override: once set, a PLATFORM row never auto-promotes again
 * regardless of view count, until an admin explicitly re-includes it
 * (setCreatorPopular clears the flag — see lib/inspiration/popular-creators.ts).
 */
export function deriveAutoIsPopular(
  source: PublicCreatorSource,
  excludedByAdmin: boolean,
  maxVideoViews: number,
): boolean | undefined {
  if (source !== "PLATFORM") return undefined;
  if (excludedByAdmin) return false;
  return qualifiesAsPopular(maxVideoViews);
}

/**
 * Recompute the two things a video sync can change about a creator's
 * popular-corpus standing: the denormalized `maxVideoViews` (drives the
 * "most viral" sort — see listPopularCreators) and, for PLATFORM rows only,
 * the auto `isPopular` derivation. Aggregates across ALL of the creator's
 * PublicCreatorVideo rows (including soft-retired ones) — a creator's
 * all-time best video is what "gotten a video over 10,000 views" means, not
 * just its currently-active refresh-window rows.
 *
 * Called from BOTH syncCreator success paths (see below) so an ADMIN row's
 * maxVideoViews stays fresh too (it's already in the scrape target set via
 * isPopular=true, and the "most viral" sort applies to every popular row
 * regardless of source).
 */
export async function recomputeAutoPopularity(
  creatorId: string,
  source: PublicCreatorSource,
  excludedByAdmin: boolean,
): Promise<{ maxVideoViews: number; isPopular?: boolean }> {
  const agg = await prisma.publicCreatorVideo.aggregate({
    where: { creatorId },
    _max: { viewCount: true },
  });
  const maxVideoViews = agg._max.viewCount ?? 0;
  return {
    maxVideoViews,
    isPopular: deriveAutoIsPopular(source, excludedByAdmin, maxVideoViews),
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
      isPopular: true,
      lastScrapedAt: true,
      // Auto-sourcing provenance — see AUTO_SOURCED_ACTIVE_WHERE (the third
      // guard arm below) and recomputeAutoPopularity (the post-scrape
      // qualification derivation at the bottom of this function).
      source: true,
      excludedByAdmin: true,
      autoActive: true,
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
  // require an Ultra-plan owner or dailyVideos > 0. A creator that is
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
      initialSync: false,
      retiredVideoCount: 0,
      skipped: true,
      skipReason: "youtube-not-implemented",
    };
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
  const isInitial = existingVideoCount === 0;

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
    if (creator.platform === "INSTAGRAM") {
      // Resilient chain: RapidAPI → free web-API fallback. Throws only when
      // BOTH strategies fail/return empty, so a real provider error reaches
      // the catch below and writes scrapeError (never a silent 0).
      scraped = await scrapeInstagramForSync(creator.username, videoLimit);
    } else if (creator.platform === "TIKTOK") {
      // PR-A item 9 — "bulk" tier, matching the IG branch above: this whole
      // function is the deferrable daily-sync batch job (see the module doc
      // comment), not a user-triggered scrape, regardless of whether the
      // caller is the 24h cron tick or the admin one-shot trigger route.
      scraped = await scrapeTikTokInspiration(creator.username, videoLimit, "bulk");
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
    await prisma.publicCreator
      .update({
        where: { id: creator.id },
        data: { lastScrapedAt: now, scrapeError: errMsg },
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
      creator.source,
      creator.excludedByAdmin,
    );
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: {
        lastScrapedAt: now,
        scrapeError: null,
        maxVideoViews,
        ...(isPopular !== undefined ? { isPopular } : {}),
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
  // POPULAR_VIEW_THRESHOLD this exact sync is reflected immediately — this
  // IS the "promoted automatically on next sync" mechanism (owner ruling
  // 2026-07-23).
  const { maxVideoViews, isPopular } = await recomputeAutoPopularity(
    creator.id,
    creator.source,
    creator.excludedByAdmin,
  );
  await prisma.publicCreator.update({
    where: { id: creator.id },
    data: {
      lastScrapedAt: now,
      scrapeError: null,
      maxVideoViews,
      ...(isPopular !== undefined ? { isPopular } : {}),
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
