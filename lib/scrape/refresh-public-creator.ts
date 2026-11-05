/**
 * Shared utility to refresh a PublicCreator's videos.
 *
 * Used by:
 * - Individual scrape API routes
 * - Bulk refresh API (admin)
 * - Daily cron job (worker)
 *
 * Writes scraped videos to PublicCreatorVideo (shared across all users).
 */
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { getPublisher } from "@/lib/redis-pubsub";
import { fetchInstagramCreatorPostsViaRapidApiWithCutoff } from "./instagram-inspiration";
import type { InspirationVideoData } from "./instagram-inspiration";
import { Looter2BudgetExhaustedError, type Looter2Tier } from "./looter2-budget";
import { TikTokApi23BudgetExhaustedError } from "./tiktok-api23-budget";
import { scrapeTikTokInspiration } from "./tiktok-inspiration";
import { isValidTikTokUsername } from "./tiktok-username";
import {
  cutoffDateFor,
  shouldTakeForInspiration,
  INSPIRATION_DISCOVERY_DAYS,
  INSPIRATION_BACKFILL_TARGET,
  INSPIRATION_BACKFILL_FETCH,
  type IncrementalSyncOptions,
} from "./incremental-sync";
import {
  Looter2RateLimitError,
  Looter2PaymentRequiredError,
} from "./looter2";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";
import { upsertEnrichmentBatch } from "@/lib/inspiration/enrichment-batch-run";
import { fastFields } from "@/lib/inspiration/fast-fields";
import { enqueueAutoEnrich } from "@/lib/inspiration/auto-enrich";
import { warmMirrorPublicCreatorVideos } from "@/lib/inspiration/warm-mirror";
import { tryPfmPreferredRefresh } from "./pfm-preferred";
import { isProviderPlaceholderUsername } from "@/lib/platform-display";
import {
  fetchYouTubeCreatorVideos,
  youtubeChannelCreatorFields,
} from "./youtube-inspiration";
import { recomputeAutoPopularity } from "@/lib/popular-creator-sync";
import { syncPublicCreatorProfile } from "./public-creator-profile-sync";
import { feedDisplayNameFill } from "@/lib/inspiration/creator-display-name";
import {
  HANDLE_ALIVE_WHERE,
  classifyHandleScrapeSignal,
  handleDeadUpdateFields,
  type HandleDeadStateSnapshot,
} from "@/lib/inspiration/handle-dead-state";


function handleDeadSnapshot(row: Partial<HandleDeadStateSnapshot>): HandleDeadStateSnapshot {
  return {
    handleDeadAt: row.handleDeadAt ?? null,
    handleDeadReason: row.handleDeadReason ?? null,
    handleDeadConfirmedCount: row.handleDeadConfirmedCount ?? 0,
    handleDeadLastAttemptAt: row.handleDeadLastAttemptAt ?? null,
  };
}

// ─── Per-creator scrape lock (hardening #31) ────────────────────────────────
//
// Same PublicCreator can be enqueued for a scrape from multiple, mutually
// unaware sources: campaign-add (`scrape-${creator.id}-${Date.now()}`), the
// daily cron (`daily-${creator.id}-${dateKey}` — same-day dedupes fine), and
// admin bulk refresh. Because campaign-add and admin bulk mint a timestamped
// jobId, BullMQ's per-jobId dedupe can never collapse a cross-source
// collision, and worker/scrape.ts runs concurrency: 3 — so two calls into
// this function for the SAME creator can genuinely race, each independently
// paying for a RapidAPI/tiktok-api23 fetch.
//
// This is a short-lived Redis SETNX lock scoped to `refreshPublicCreator`
// only, built on the SAME `getPublisher()` shared client + SET NX idiom
// already used for other Redis dedupe/locks in this exact package —
// lib/scrape/looter2-budget.ts's alert dedupe, lib/inspiration/heal-thumbnail.ts's
// scraper-miss cache, and (for the acquire/release-with-token-checked-CAS
// shape specifically) lib/drive/access-token.ts's `tryWithFolderLock`, which
// this mirrors closely. Deliberately NOT `lib/cron-lock.ts`'s `withCronLock`:
// that helper's acquisition failure mode is fail-CLOSED (skip the tick —
// correct for a cron replica, since tomorrow's tick retries), and it also
// opens its OWN dedicated ioredis connection rather than reusing the shared
// one. Fail-closed is wrong here: a Redis hiccup must never cost a user
// their scrape, so a Redis error during acquisition intentionally FAILS OPEN
// (proceeds unlocked) rather than skipping. Only a genuine "another call
// already holds this creator's lock" causes an early, clean return — the
// race LOSER never reaches the provider fetch and never throws.
const SCRAPE_LOCK_PREFIX = "lock:scrape-creator:";
/** Short-lived — long enough to cover one scrape's provider round-trip(s)
 * plus thumbnail mirroring, short enough that a crashed/hung holder frees
 * the creator up quickly rather than starving every other caller. */
const SCRAPE_LOCK_TTL_MS = 2 * 60 * 1000;

/** Token-checked delete — mirrors lib/cron-lock.ts's RELEASE_SCRIPT (and
 * lib/drive/access-token.ts's identical copy) so we never delete a lock a
 * different call legitimately re-acquired after this one's TTL expired. */
const SCRAPE_LOCK_RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`.trim();

type ScrapeLockAcquireResult =
  | { held: false; token: string }
  | { held: true };

/**
 * Try to acquire the per-creator scrape lock. Never throws:
 *  - Lock acquired            → `{ held: false, token }` (caller proceeds and
 *    must release with `token` when done).
 *  - Another call holds it    → `{ held: true }` (caller should skip — this
 *    is the concurrent-duplicate case this lock exists to prevent).
 *  - Redis errored            → `{ held: false, token }` as well — FAIL OPEN.
 *    A lock hiccup must never block a real scrape, so an acquisition error
 *    is treated exactly like "acquired" (proceed unlocked); `release` below
 *    is likewise a no-op-safe best-effort call in that case.
 */
async function acquireScrapeLock(
  creatorId: string,
): Promise<ScrapeLockAcquireResult> {
  const key = `${SCRAPE_LOCK_PREFIX}${creatorId}`;
  const token = randomUUID();
  try {
    const redis = getPublisher();
    const res = await redis.set(key, token, "PX", SCRAPE_LOCK_TTL_MS, "NX");
    if (res === "OK") return { held: false, token };
    return { held: true };
  } catch (err) {
    console.warn(
      `[PublicCreator Refresh] scrape lock acquire error for creator ${creatorId} — ` +
        `failing OPEN (scraping proceeds unlocked): ${err instanceof Error ? err.message : String(err)}`,
    );
    return { held: false, token };
  }
}

/** Best-effort, token-checked release. Never throws — a release failure just
 * means the lock lives out its short TTL instead of being freed early. */
async function releaseScrapeLock(creatorId: string, token: string): Promise<void> {
  const key = `${SCRAPE_LOCK_PREFIX}${creatorId}`;
  try {
    const redis = getPublisher();
    await redis.eval(SCRAPE_LOCK_RELEASE_SCRIPT, 1, key, token);
  } catch (err) {
    console.warn(
      `[PublicCreator Refresh] scrape lock release error for creator ${creatorId} ` +
        `(non-fatal — TTL will expire it): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

interface RefreshResult {
  creatorId: string;
  username: string;
  platform: string;
  videosFound: number;
  error?: string;
  /** PR-B observability — which source this refresh actually used. */
  sourcedFrom?: "pfm" | "scrape";
  /**
   * BULK budget deferral (inspiration-fix): the provider's daily bulk budget
   * was exhausted, so this refresh was DEFERRED — not failed. No scrapeError
   * was stamped (no red "Couldn't fetch" chip) and lastScrapedAt was NOT
   * advanced, so the creator keeps its oldest-first rotation priority and is
   * re-queued by the next daily tick. Never set together with `error`, so the
   * scrapeQueue worker (worker/scrape.ts) completes the job quietly — the
   * same silent-deferral semantics worker/popular-creator-daily-sync.ts
   * applies when it catches the budget gate.
   */
  deferred?: boolean;
  /**
   * Hardening #31 — another call was already scraping this SAME creator when
   * this one arrived (concurrent campaign-add / cron / admin bulk race). This
   * call did NOT touch the provider — it returned early to avoid a duplicate
   * paid RapidAPI/tiktok-api23 fetch. Not an error: nothing here needs a red
   * "Couldn't fetch" chip or a retry, the OTHER call is doing the real work.
   */
  skippedConcurrent?: boolean;
  /**
   * F8 fix (cost-control) — this creator's handle is already confirmed
   * handle-dead (`handleDeadAt` set — see lib/inspiration/handle-dead-
   * state.ts) and the caller did NOT opt in via `{ allowDeadHandleRetry:
   * true }`, so this call returned WITHOUT acquiring the scrape lock,
   * touching the provider, or writing anything. Not an error — the
   * automated selection queries (HANDLE_ALIVE_WHERE et al.) already exclude
   * this creator; this guard covers the direct-by-id entry point those
   * queries can't reach (campaign-add, admin bulk actions, a re-delivered
   * scrapeQueue job).
   */
  handleDeadSkipped?: boolean;
}

/**
 * Options for {@link refreshPublicCreator}.
 */
export interface RefreshPublicCreatorOptions {
  /**
   * F8 fix (cost-control) design decision: `refreshPublicCreator` HARD
   * BLOCKS a confirmed handle-dead creator by default (see
   * `handleDeadSkipped` above) — every caller EXCEPT the single-creator,
   * human-initiated "scrape this source" route
   * (app/api/campaigns/[id]/inspiration/[sourceId]/scrape/route.ts) leaves
   * this false/omitted and stays blocked. That route sets it `true`: a
   * human explicitly clicking "retry" on ONE specific, already-visible
   * creator is a legitimate "un-stick this" affordance (they may know the
   * handle changed, or that our classifier mis-fired) and is inherently
   * rate-limited by that route's own per-campaign daily cap — unlike bulk
   * paths (scrape-all, admin bulk, the scrapeQueue worker's cron/rotation
   * jobs), which have no such per-creator human judgment in the loop and
   * would otherwise silently re-bill every dead handle they touch, every
   * time. Defaults to `false` (blocked) so every existing caller that does
   * NOT explicitly opt in stays safe.
   */
  allowDeadHandleRetry?: boolean;
}

/**
 * User-facing scrapeError stamped for an INTERACTIVE refresh that hit the
 * provider's daily budget: honest ("quota exhausted today"), non-scary, and
 * explicit that no action is needed. Exported for tests + UI copy checks.
 */
export const INTERACTIVE_BUDGET_SCRAPE_ERROR =
  "Daily fetch budget reached, retries automatically tomorrow";

/**
 * User-facing scrapeError stamped when the PROVIDER answers HTTP 402
 * Payment Required for THIS creator's specific attempt
 * (Looter2PaymentRequiredError). Honest ("provider billing issue", not a
 * fabricated "couldn't find this account") while still being a real
 * `scrapeError` — see the 402 branch below for why it MUST be non-null:
 * app/api/campaigns/[id]/inspiration/route.ts's `needsScrape` check treats
 * `lastScrapedAt` set + `scrapeError` null as "already scraped, healthy,
 * nothing to do", so a 402 row that stamped only `lastScrapedAt` would read
 * as a clean scrape and never retry. Exported for tests + UI copy checks.
 */
export const PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR =
  "Provider billing issue, retries automatically once resolved";

/** True when `err` is a provider daily-budget-exhausted gate throw. */
function isBudgetExhaustedError(err: unknown): boolean {
  return (
    err instanceof Looter2BudgetExhaustedError ||
    err instanceof TikTokApi23BudgetExhaustedError
  );
}

/**
 * Refresh a single PublicCreator's video data.
 *
 * For TikTok: no auth needed (public scraping).
 * For Instagram: uses the configured RapidAPI Looter2 provider.
 *
 * `tier` (verifier round 1, item 3) — the budget-priority tier threaded
 * through to BOTH platform scrapers (Instagram's Looter2 gate AND TikTok's
 * tiktok-api23 gate — the two are separately-budgeted APIs, see item 4's fix
 * in lib/sync/follower-sync.ts, but share the same "interactive" | "bulk"
 * tier shape). Defaults to "interactive" so existing direct callers (the
 * campaign-inspiration API routes — user-triggered, single-creator) are
 * unaffected. The scrapeQueue worker processor (worker/scrape.ts) — whose
 * jobs are cron/bulk-triggered rotation refreshes per this PR's own
 * cron=bulk contract — MUST pass "bulk" so it defers at each provider's
 * daily-budget ceiling and leaves headroom for interactive scrapes. Mirrors
 * the tier treatment `fetchSingleVideo` (lib/scrape/fetch-single-video.ts)
 * already applies to its own Instagram RapidAPI call.
 */
export async function refreshPublicCreator(
  creatorId: string,
  tier: Looter2Tier = "interactive",
  options: RefreshPublicCreatorOptions = {},
): Promise<RefreshResult> {
  const creator = await prisma.publicCreator.findUnique({
    where: { id: creatorId },
  });
  if (!creator) {
    return {
      creatorId,
      username: "unknown",
      platform: "UNKNOWN",
      videosFound: 0,
      error: "Creator not found",
    };
  }

  // F8 fix (cost-control) — see RefreshPublicCreatorOptions/handleDeadSkipped
  // doc comments above for the full design-decision writeup. This is the
  // entry point HANDLE_ALIVE_WHERE-style selection filters can't reach
  // (this function takes a bare creatorId), so the guard lives HERE rather
  // than duplicated at every call site. Checked BEFORE the scrape lock is
  // even acquired — a confirmed-dead skip should cost nothing, not even a
  // Redis round-trip.
  // Codex finding — the explicit-opt-in flag above is wired ONLY into the
  // single-creator "scrape this source" route
  // (app/api/campaigns/[id]/inspiration/[sourceId]/scrape/route.ts). The
  // DEDICATED Retry endpoint for an already-errored source
  // (app/api/campaigns/[id]/inspiration/[sourceId]/retry/route.ts) is a
  // DIFFERENT route: it clears `scrapeError` AND `lastScrapedAt` to null and
  // re-enqueues onto the SAME scrapeQueue the cron/rotation path uses, so
  // worker/scrape.ts calls this function with `tier: "bulk"` and no
  // `allowDeadHandleRetry` at all. For an already handle-dead creator that
  // hit the hard block above WITHOUT this carve-out, the retry job returned
  // `handleDeadSkipped: true` without writing anything — `lastScrapedAt`
  // stayed null forever, and the UI (which reads `lastScrapedAt: null` + no
  // error as "still mid-scrape") sat on an infinite "Fetching videos…"
  // spinner with no way to clear it through that button.
  //
  // Detected structurally instead of threading a new option through the
  // BullMQ job payload: `handleDeadAt` set AND `lastScrapedAt` null cannot
  // occur through the normal confirmation ladder — every scrape attempt
  // (success, failure, confirmed-gone) always stamps a fresh
  // `lastScrapedAt` in this same function, and the automated rotation
  // selection queries (HANDLE_ALIVE_WHERE et al.) never even select a
  // handle-dead row in the first place. The ONLY writer in the codebase
  // that nulls `lastScrapedAt` on an existing row is the Retry endpoint
  // above, so this combination reliably means "a human just asked for this
  // row specifically" — exactly the signal `allowDeadHandleRetry` exists to
  // express. Treated as an implicit opt-in: the call proceeds to a real
  // scrape attempt, which either clears the dead state (success) or stamps
  // a fresh `scrapeError` (failure) — either way the spinner resolves
  // instead of hanging forever.
  const explicitRetrySignal =
    creator.handleDeadAt !== null && creator.lastScrapedAt === null;

  if (creator.handleDeadAt && !options.allowDeadHandleRetry && !explicitRetrySignal) {
    console.log(
      `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
        `handle confirmed dead (${creator.handleDeadReason ?? "no reason recorded"}) — ` +
        `skipping scrape (no provider call) to avoid re-billing a confirmed-gone handle`,
    );
    return {
      creatorId: creator.id,
      username: creator.username,
      platform: creator.platform,
      videosFound: 0,
      handleDeadSkipped: true,
    };
  }

  // Hardening #31 — see the module-doc comment above `acquireScrapeLock`.
  // `held: true` means another in-flight call already owns this creator's
  // lock: return early, cleanly, WITHOUT touching the provider. `held: false`
  // covers both "we acquired it" and "Redis errored" (fail-open) — either
  // way this call proceeds and (best-effort) releases via `token` in the
  // `finally` below.
  const scrapeLock = await acquireScrapeLock(creator.id);
  if (scrapeLock.held) {
    console.log(
      `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
        `another scrape is already in flight for this creator — skipping (no provider call)`,
    );
    return {
      creatorId: creator.id,
      username: creator.username,
      platform: creator.platform,
      videosFound: 0,
      skippedConcurrent: true,
    };
  }

  try {
    let scrapedVideos: InspirationVideoData[] | undefined;

    // Build the set of platformVideoIds we already have for this creator.
    // Used by the IG RapidAPI scraper's incremental-sync cutoff: posts that
    // are BOTH > 30d old AND already in this set are skipped (almost-certainly
    // stable metadata), dramatically reducing RapidAPI 429 risk + monthly
    // quota usage for established creators where most history is already
    // synced. The select-only-id query is cheap (single column, indexed).
    const knownVideoRows = await prisma.publicCreatorVideo.findMany({
      where: { creatorId: creator.id },
      select: { platformVideoId: true },
    });
    const knownPlatformPostIds = new Set(
      knownVideoRows.map((r) => r.platformVideoId),
    );
    // `cutoffDays: null` — the library never lets a SOURCE drop a post for
    // its age. Age is decided once, here, by `shouldTakeForInspiration` below,
    // and its rule keeps every already-known video at any age so the numbers
    // on old library rows stay current. Letting the Looter2 helper pre-skip
    // known-old posts (its historical 30-day behaviour) is precisely how they
    // went stale. See lib/scrape/incremental-sync.ts.
    const incrementalSync: IncrementalSyncOptions = {
      knownPlatformPostIds,
      cutoffDays: null,
    };
    /** The 14-day DISCOVERY boundary — see INSPIRATION_DISCOVERY_DAYS. */
    const discoveryCutoff = cutoffDateFor(INSPIRATION_DISCOVERY_DAYS);

    // PFM-preferred branch (PR-B, owner directive: "if the account is
    // connected with PostForMe it should just use that to refresh instead
    // of scraping with RapidAPI"). Read-only against PlatformPost — never
    // calls PFM directly and never touches a RapidAPI/tiktok-api23 budget
    // counter. See lib/scrape/pfm-preferred.ts for the account-matching +
    // id-reconciliation design. On success, `scrapedVideos` is populated
    // exactly as a scrape result would be, so every downstream step below
    // (thumbnail mirroring, upsert, enrichment enqueue) runs unchanged
    // regardless of source.
    let sourcedFrom: "pfm" | "scrape" = "scrape";
    // Channel-level columns the YouTube branch resolves (ytChannelId,
    // followerCount, displayName, profilePicUrl). Spread into the SAME
    // success `publicCreator.update` below rather than written separately, so
    // a YouTube refresh is still exactly one creator-row write.
    let youtubeCreatorFields: Record<string, unknown> = {};
    const pfmAttempt = await tryPfmPreferredRefresh(creator, knownPlatformPostIds);
    /** PFM rows to fold in. Empty unless the PFM path actually ran. */
    const pfmVideos = pfmAttempt.usedPfm ? pfmAttempt.videos : [];
    if (pfmAttempt.usedPfm) {
      scrapedVideos = pfmVideos;
      sourcedFrom = "pfm";
      console.log(
        `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
          `PFM-preferred path — sourced ${pfmVideos.length} video(s) from ` +
          `PlatformPost (connectedAccount=${pfmAttempt.connectedAccountId})`,
      );
    } else {
      console.log(
        `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
          `PFM path skipped (${pfmAttempt.reason}) — using scrape path`,
      );
    }

    // ─── Frozen-views escape hatch (owner directive) ──────────────────────
    //
    // The PFM path is preferred because PlatformPost is free AND current —
    // but only while a post is inside its deal's `viewFreezeDays` window.
    // Past it, post-for-me.ts deliberately stops writing `viewCount` so a
    // payout number cannot move, and the library inherits that frozen number.
    // The result the owner spotted: the creators we know best show the
    // STALEST research data, while a stranger we scrape shows live numbers.
    //
    // The freeze stays exactly as it is — PlatformPost is accounting and
    // nothing here writes to it. The library just needs another source for
    // the frozen rows, so when there are any we ALSO run the normal scrape
    // and let it win on metrics (merged below). Videos still inside the
    // window keep coming from PFM for free, with no extra fetch.
    //
    // Cost: this is the only thing here that can bill money. A connected
    // creator with frozen rows now costs the SAME scrape as any other
    // creator on that platform (Instagram and TikTok are RapidAPI; YouTube is
    // quota-only), routed through `tier` so the existing per-provider daily
    // budget gates meter and can defer it exactly as they do a stranger's.
    // No new call site, no ungated caller.
    const needsLiveMetrics =
      pfmAttempt.usedPfm &&
      pfmAttempt.frozenVideoIds.size > 0 &&
      // A row whose handle is not a real scrapable identity cannot be
      // scraped at all — falling through would turn a creator that never
      // errors into a red "Couldn't fetch" chip. Keep the free PFM data.
      // Two ways that happens: PFM's `spc_*` stand-in (stamped when the
      // platform gave no handle), and a TikTok username that fails the
      // scraper's own junk-handle guard.
      !isProviderPlaceholderUsername(creator.username) &&
      (creator.platform !== "TIKTOK" || isValidTikTokUsername(creator.username));
    if (needsLiveMetrics) {
      // Observability: a scrape really does happen on this path, so do not
      // keep reporting it as the free PFM source.
      sourcedFrom = "scrape";
      console.log(
        `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
          `${pfmAttempt.frozenVideoIds.size} PFM row(s) past their view-freeze ` +
          `window — also scraping for live metrics (PlatformPost is not written)`,
      );
    }

    if (sourcedFrom === "pfm" && !needsLiveMetrics) {
      // scrapedVideos already populated above — skip the scrape dispatch
      // entirely (no RapidAPI/tiktok-api23 call, no budget-counter touch).
      // Every PFM row is inside its freeze window, so it is free AND current.
    } else if (creator.platform === "INSTAGRAM") {
      if (!process.env.RAPIDAPI_KEY) {
        throw new Error(
          "Instagram Looter2 scraper is unavailable: RAPIDAPI_KEY is not configured.",
        );
      }

      const rapidResult = await fetchInstagramCreatorPostsViaRapidApiWithCutoff(
        creator.username,
        50,
        incrementalSync,
        tier,
      );
      scrapedVideos = rapidResult.videos;

      if (rapidResult.cutoffApplied) {
        console.log(
          `[PublicCreator Refresh] @${creator.username}: Looter2 incremental filter skipped stable posts; ` +
            `${rapidResult.videos.length} video(s) to upsert`,
        );
      } else if (rapidResult.videos.length === 0) {
        console.log(
          `[PublicCreator Refresh] Looter2 completed successfully with 0 videos for @${creator.username}`,
        );
      }
    } else if (creator.platform === "TIKTOK") {
      // TikTok — public profile scraping, no auth needed. `tier` gates the
      // tiktok-api23 fallback strategy inside scrapeTikTokInspiration (see
      // its own daily-budget guard in lib/scrape/tiktok-api23-budget.ts) —
      // structurally the same "interactive" | "bulk" shape as Looter2Tier.
      // tiktok-api23 has no date parameter at all and returns ONE fixed-size
      // page, so there is no history walk here for the discovery window to
      // bound and no per-post filtering that could save a RapidAPI call. The
      // window is applied uniformly below, after this branch.
      // A creator still being backfilled asks for INSPIRATION_BACKFILL_FETCH
      // posts, which pages past api23's one-page cap. A backfilled creator
      // keeps the one default page, so routine cost is unchanged.
      scrapedVideos = await scrapeTikTokInspiration(
        creator.username,
        knownPlatformPostIds.size < INSPIRATION_BACKFILL_TARGET
          ? INSPIRATION_BACKFILL_FETCH
          : undefined,
        tier,
      );
    } else if (creator.platform === "YOUTUBE") {
      // YOUTUBE — the official Data API v3, keyed by GOOGLE_API_KEY (public
      // data, no OAuth). 3 quota units per creator: channels.list +
      // playlistItems.list + videos.list. `search.list` (100 units) is never
      // called — see lib/scrape/youtube-inspiration.ts.
      //
      // Deliberately AFTER the PFM-preferred branch above: PFM sources the
      // same videos out of already-synced PlatformPost rows for free, and
      // this path costs quota from a hard 10,000/day grant.
      //
      // A `skipped` result is NOT an error — it means this row's identity
      // could not be resolved to exactly one channel (a YouTube `username` is
      // a channel TITLE, not a handle), or the channel has no uploads. Falls
      // through to the same clean no-op return the unsupported-platform
      // branch uses, so nothing is written and no red error reaches a user.
      //
      // Deliberately NOT passing this scan a `publishedAfter` bound. That
      // option (lib/scrape/youtube-inspiration.ts) stops `videos.list` from
      // hydrating uploads older than the cutoff, which would leave every
      // library video past 14 days permanently stale — the exact complaint
      // this refresh exists to fix. It costs nothing to hydrate them: this
      // path walks ONE playlist page and `videos.list` bills 1 unit for up to
      // 50 ids, so refreshing the whole page is the same 3 units either way.
      // The 14-day window is a discovery bound, and there is no multi-page
      // history walk here for it to bound.
      const yt = await fetchYouTubeCreatorVideos(creator, tier);
      if (yt.skipped && pfmVideos.length > 0) {
        // Identity could not be resolved to one channel, but the PFM path
        // already handed us this creator's videos. Keep them rather than
        // returning empty — a failed live-metric top-up must never be worse
        // than not attempting one.
        console.log(
          `[PublicCreator Refresh] YOUTUBE @${creator.username}: scan skipped ` +
            `(${yt.skipped}) — keeping the ${pfmVideos.length} PFM-sourced video(s)`,
        );
        scrapedVideos = pfmVideos;
      } else if (yt.skipped) {
        console.log(
          `[PublicCreator Refresh] YOUTUBE @${creator.username}: skipped (${yt.skipped}) — ` +
            `${yt.unitsSpent} quota unit(s) spent, nothing written`,
        );
        await prisma.publicCreator
          .update({
            where: { id: creator.id },
            data: { lastScrapedAt: new Date() },
          })
          .catch((err: unknown) => {
            console.warn(
              `[PublicCreator Refresh] Failed to stamp lastScrapedAt on YouTube skip for @${creator.username}:`,
              err instanceof Error ? err.message : String(err),
            );
          });
        return {
          creatorId: creator.id,
          username: creator.username,
          platform: creator.platform,
          videosFound: 0,
        };
      }
      scrapedVideos = yt.videos;
      if (yt.channel) {
        youtubeCreatorFields = youtubeChannelCreatorFields(yt.channel, creator);
      }
      console.log(
        `[PublicCreator Refresh] YOUTUBE @${creator.username}: ` +
          `${yt.videos.length} video(s) from channel ${yt.channel?.channelId} ` +
          `(${yt.unitsSpent} quota units)`,
      );
    } else {
      // FACEBOOK (or any future platform) — no data source exists and none is
      // planned. Skip gracefully instead of throwing: a thrown
      // error here bubbles up to the worker (job marked failed) and to the
      // synchronous API routes (500 surfaced to the user). We intentionally do
      // NOT fall through to another platform's scraper. Returns a clean
      // success-shaped result (no `error`, no scrapeError write) so any
      // already-queued FACEBOOK job drains silently and no red error surfaces
      // in the UI.
      console.log(
        `[PublicCreator Refresh] Skipping ${creator.platform} @${creator.username} — per-account scraping is not implemented for this platform`,
      );
      // PR-A item 2 (Facebook starvation fix): stamp lastScrapedAt (and
      // NOTHING else — no scrapeError, no video writes) even though this
      // path never scrapes. Without this, an unsupported-platform creator's
      // lastScrapedAt never advances, so it sorts oldest-first FOREVER in
      // any `orderBy: { lastScrapedAt: "asc" }` rotation selection and
      // permanently occupies a rotation slot despite always no-op'ing here.
      // Best-effort: a write failure must not turn a clean skip into an
      // error result.
      await prisma.publicCreator
        .update({
          where: { id: creator.id },
          data: { lastScrapedAt: new Date() },
        })
        .catch((err: unknown) => {
          console.warn(
            `[PublicCreator Refresh] Failed to stamp lastScrapedAt on unsupported-platform skip for @${creator.username}:`,
            err instanceof Error ? err.message : String(err),
          );
        });
      return {
        creatorId: creator.id,
        username: creator.username,
        platform: creator.platform,
        videosFound: 0,
      };
    }

    // Upsert videos into the shared PublicCreatorVideo table.
    // Capture a concrete array after the platform branch. A successful
    // provider response may legitimately contain zero videos.
    //
    // Two things happen here, once, for EVERY platform and every source — so
    // a future Facebook scraper inherits both by existing at all:
    //
    //  1. MERGE. When the frozen-views escape hatch above ran a scrape on top
    //     of the PFM rows, the live scrape wins per video id and the PFM rows
    //     fill in anything the scrape's single page did not return. That is
    //     what gives an already-known 90-day-old library video a CURRENT view
    //     count while its PlatformPost row stays frozen.
    //  2. THE 14-DAY DISCOVERY WINDOW. `shouldTakeForInspiration` keeps every
    //     video we already have at any age (the refresh half) and drops only
    //     NEW posts older than 14 days (the discovery half). A creator still
    //     under INSPIRATION_BACKFILL_TARGET stored videos is exempt so the
    //     library fills with a usable backlog.
    const mergedBySource = new Map<string, InspirationVideoData>();
    for (const video of pfmVideos) mergedBySource.set(video.platformVideoId, video);
    for (const video of scrapedVideos ?? []) {
      mergedBySource.set(video.platformVideoId, video);
    }
    const sourcedVideos = [...mergedBySource.values()];
    const videosToUpsert: InspirationVideoData[] = sourcedVideos.filter((video) =>
      shouldTakeForInspiration(
        video.postedAt,
        video.platformVideoId,
        knownPlatformPostIds,
        discoveryCutoff,
      ),
    );
    if (videosToUpsert.length !== sourcedVideos.length) {
      console.log(
        `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
          `${sourcedVideos.length - videosToUpsert.length} post(s) are new AND older ` +
          `than the ${INSPIRATION_DISCOVERY_DAYS}d discovery window — not added ` +
          `(already-known videos of any age are still refreshed)`,
      );
    }

    // Mirror each scraped thumbnail to durable storage BEFORE the upsert loop.
    // This is a parallel writer to the same PublicCreatorVideo table that
    // popular-creator-sync.ts mirrors — the raw IG/TikTok CDN URLs are signed
    // and expire within hours, and /api/proxy/thumbnail does NOT re-sign them,
    // so a stored signed URL renders a blank card once it expires. Mirroring
    // downloads the bytes into our own S3/CDN and returns a durable URL. Done
    // as a bounded-concurrency batch (default 5 in-flight) so a large creator
    // refresh neither serializes N round-trips nor blasts N at once. Best-
    // effort and idempotent: already-durable URLs are skipped (no re-download)
    // and any mirror failure falls back to the original URL — it can never
    // throw or abort the refresh. Keys match popular-creator-sync's scheme
    // (`creator-<id>-<platformVideoId>`) so both writers mirror to the same
    // storage path for a given video.
    const mirroredThumbnails = await mirrorThumbnails(
      videosToUpsert.map((video) => ({
        key: `creator-${creator.id}-${video.platformVideoId}`,
        url: video.thumbnailUrl,
      })),
    );

    let upsertCount = 0;
    // PR-A item 6 (rotation write parity): newly-INSERTED rows this run, so
    // we can enqueue enrichment for them below — rotation-discovered videos
    // previously never got transcripts because nothing enqueued them.
    // `knownPlatformPostIds` was captured BEFORE this scrape ran (see above),
    // so "not in that set" reliably means "brand-new row", without an extra
    // query.
    const newVideoIds: string[] = [];
    for (let i = 0; i < videosToUpsert.length; i++) {
      const video = videosToUpsert[i];
      // Defense-in-depth guard (mirrors instagram-inspiration.ts:747): skip any
      // video with an empty platformVideoId. PublicCreatorVideo.platformVideoId
      // is a non-nullable String and the unique constraint is
      // @@unique([creatorId, platformVideoId]), so '' is a legal value — every
      // empty-id item would collide on (creatorId, '') and N videos would
      // collapse into one garbage row (last-write-wins postUrl). The TikTok
      // mappers now filter these at the source, but this guard ensures the
      // shared table stays clean regardless of which scraper produced the data.
      if (!video.platformVideoId) {
        console.warn(
          `[PublicCreator Refresh] Skipping video with empty platformVideoId for @${creator.username} (postUrl: ${video.postUrl})`,
        );
        continue;
      }
      const thumbnail = mirroredThumbnails[i];
      const wasExisting = knownPlatformPostIds.has(video.platformVideoId);
      const row = await prisma.publicCreatorVideo.upsert({
        where: {
          creatorId_platformVideoId: {
            creatorId: creator.id,
            platformVideoId: video.platformVideoId,
          },
        },
        create: {
          creatorId: creator.id,
          platformVideoId: video.platformVideoId,
          caption: video.caption,
          ...thumbnailMirrorFields(thumbnail),
          // Phase-1 (fast path) enrichment scalars — pure, zero-cost functions
          // of the caption, written in the same statement as the row instead
          // of waiting on the background pass. Create-branch ONLY: the
          // `update` branch below must never overwrite a transcript-derived
          // hook with a caption-derived one on re-scrape. Does NOT set
          // `enrichedAt` — the row still owes a transcript + embedding.
          ...fastFields({ caption: video.caption }),
          mediaUrl: video.mediaUrl ?? null,
          postUrl: video.postUrl,
          viewCount: video.viewCount,
          likeCount: video.likeCount,
          commentCount: video.commentCount,
          postedAt: video.postedAt,
        },
        update: {
          caption: video.caption,
          ...thumbnailMirrorFields(thumbnail),
          mediaUrl: video.mediaUrl ?? undefined,
          viewCount: video.viewCount,
          likeCount: video.likeCount,
          commentCount: video.commentCount,
          // PR-A item 6 (rotation write parity): lib/popular-creator-sync.ts's
          // upsert already revives a soft-retired row on re-scrape (clears
          // retiredAt). This engine touches the SAME PublicCreatorVideo rows
          // (shared table, two writers) — without this the row's active/
          // retired state would depend on which engine last wrote it, and a
          // rotation-driven update could leave a row stuck `retiredAt`-stamped
          // even though it was just re-observed as active.
          retiredAt: null,
        },
        select: { id: true },
      });
      upsertCount++;
      if (!wasExisting) newVideoIds.push(row.id);
    }

    // Mark success — and recompute the popular-corpus standing in the SAME
    // write (auto-promotion gap, 2026-07-24).
    //
    // This engine is the ONLY thing that ever scrapes a "stray" creator:
    // syncCreator() refuses them outright with skipReason
    // "not-popular-or-linked" (neither isPopular, nor linked into an active
    // campaign, nor PLATFORM+autoActive), and the hourly rotation
    // (STRAY_ROTATION_WHERE in worker/refresh-orchestrator-tick.ts) exists
    // precisely to cover that complement. But recomputeAutoPopularity was
    // wired ONLY into syncCreator's two success paths, so the rotation
    // refreshed a stray's videos and then left `maxVideoViews` frozen at
    // whatever it was — usually 0, since a stray has never been through
    // syncCreator at all.
    //
    // Two consequences, both fixed by recomputing here:
    //   1. The denormalized `maxVideoViews` that drives the "most viral"
    //      sort (listPopularCreators) went stale for every rotation-covered
    //      creator — a 2026-07-24 production probe found 116 of 212 strays
    //      disagreeing with a live MAX(viewCount) over their own videos, and
    //      67 strays whose best video is already past POPULAR_VIEW_THRESHOLD
    //      while their stored value read under it.
    //   2. A PLATFORM-sourced stray could never auto-promote, because the
    //      scrape that would have qualified it never re-derived isPopular.
    //
    // Cost: ZERO additional external API calls. The rotation already paid
    // for this creator's scrape; this is one extra MAX() aggregate over rows
    // we just wrote, folded into the update that was happening anyway.
    //
    // `isPopular` is now written for ADMIN rows too (owner ruling 2026-07-26
    // — the old `source !== "PLATFORM"` bail was a bug, see
    // deriveAutoIsPopular). Admin curation is still honoured, but through the
    // promotedByAdmin/excludedByAdmin override flags rather than through
    // `source`. Same unconditional shape as syncCreator's two call sites.
    const { maxVideoViews, isPopular } = await recomputeAutoPopularity(
      creator.id,
      creator,
    );

    // Profile-endpoint sync (root-cause fix, 2026-07-24): followerCount and
    // profilePicUrl are PROFILE-level fields the feed/post scrape above never
    // touches — see lib/scrape/public-creator-profile-sync.ts's module doc.
    // Cadence- and budget-gated internally, so this is a no-op network call
    // on most refreshes (only fires once every PROFILE_SYNC_INTERVAL_DAYS per
    // creator). Wrapped defensively even though the callee already never
    // throws — a profile-sync hiccup must not turn a successful video scrape
    // into a failed refresh.
    let profileFields: Awaited<ReturnType<typeof syncPublicCreatorProfile>> = null;
    try {
      profileFields = await syncPublicCreatorProfile(
        {
          id: creator.id,
          platform: creator.platform,
          username: creator.username,
          profileSyncedAt: creator.profileSyncedAt,
        },
        tier,
      );
    } catch (err) {
      console.warn(
        `[PublicCreator Refresh] profile sync failed for @${creator.username}:`,
        err instanceof Error ? err.message : String(err),
      );
    }

    const handleDeadOk = handleDeadUpdateFields(
      handleDeadSnapshot(creator),
      { kind: "alive" },
    );
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: {
        lastScrapedAt: new Date(),
        scrapeError: null,
        maxVideoViews,
        isPopular,
        // FEED-sourced name first, PROFILE-sourced name second — the spread
        // order IS the precedence rule (lib/inspiration/creator-display-name.ts):
        // the profile endpoint is the better source and must win whenever it
        // actually ran. It usually does NOT run (cadence-gated to once every
        // PROFILE_SYNC_INTERVAL_DAYS per creator), and that gap is exactly
        // what this fills: 92 production rows currently sit displayName-NULL
        // with `profileSyncedAt` already stamped, so the profile path will not
        // revisit them for days while the feed scrape runs every rotation turn.
        // Both are fill-if-null, so neither can clobber an existing name.
        ...feedDisplayNameFill(creator.displayName, videosToUpsert),
        ...(profileFields ?? {}),
        // YouTube channel-level fields (empty {} for every other platform).
        // LAST so the channel's own subscriberCount/title win over a feed
        // guess — they come from the authoritative channels.list response.
        ...youtubeCreatorFields,
        ...(handleDeadOk ?? {}),
      },
    });

    console.log(
      `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ${upsertCount} videos upserted`,
    );

    // PR-A item 6 (rotation write parity, continued): enqueue enrichment for
    // brand-new rows via the SAME explicit-videoIds job shape
    // worker/popular-creator-daily-sync.ts uses, so rotation-discovered
    // videos get transcripts instead of waiting indefinitely (nothing else
    // ever re-scans a stray creator's videos — the enrich worker's default
    // poll only covers isPopular/campaign-linked creators, see PR-A item 3).
    // Best-effort: a queue hiccup here must not turn a successful scrape into
    // an error result.
    if (newVideoIds.length > 0) {
      // ─── Warm-at-ingest for brand-new rows ─────────────────────────────
      // `newVideoIds` is exactly the set of rows this scrape INSERTED (see
      // `wasExisting` above), which is what makes a re-sync free: an unchanged
      // row is not new, so it is never even considered for warming.
      //
      // Instagram rows here are the best deal in the whole feature — their
      // `mediaUrl` is a freshly-signed, currently-ALIVE cdninstagram.com /
      // fbcdn.net url, so a direct-fetch mirror costs ZERO provider calls.
      // Today those same bytes cost a paid instagram-looter2 single-post
      // re-scrape on first play, out of the budget genuinely under pressure
      // (looter2 hit exactly 6,000/6,000 on 2026-07-25). TikTok rows have no
      // mediaUrl at all and cost ~3.2 metered calls each, so the callee
      // restricts them to popular creators' top-3-by-views.
      //
      // Never throws; a queue hiccup must not turn a successful scrape into an
      // error result (same posture as the enrichment enqueue below).
      const warmed = await warmMirrorPublicCreatorVideos(newVideoIds);
      if (warmed.enqueued > 0) {
        console.log(
          `[PublicCreator Refresh] @${creator.username}: warmed ${warmed.enqueued} ` +
            `video mirror(s) (~${warmed.projectedTikTokCalls} projected tiktok-api23 calls)`,
        );
      }

      try {
        await upsertEnrichmentBatch(newVideoIds);
      } catch (err) {
        console.warn(
          `[PublicCreator Refresh] Failed to upsert EnrichmentBatchRun for ${newVideoIds.length} new videos (@${creator.username}):`,
          err instanceof Error ? err.message : String(err),
        );
      }
      // verifier round 1, item 2 — the jobId is `rotation-enrich-<id>-
      // <dateKey>-<contentHash>`. An earlier `rotation-enrich-<id>-<dateKey>`
      // deduped-to-noop against a RETAINED COMPLETED job (BullMQ treats
      // `add()` with an existing jobId as a silent no-op — see
      // lib/inspiration/auto-enrich-policy.ts "Rule 3" and `videoMirrorJobId`
      // in lib/queue.ts for the bullmq lua that does it). A stray creator
      // (never covered by the enrich worker's default poll — PR-A item 3)
      // that gets scraped TWICE the same day, finding NEW videos the second
      // time, would collide on that jobId and silently drop the second batch
      // from enrichment forever — a stray has no poll safety-net to pick it
      // up later. Folding a short deterministic content hash of the sorted
      // videoIds into the jobId means two same-day calls with DIFFERENT
      // videoIds get DIFFERENT jobIds (both enqueue), while two calls with the
      // SAME videoIds still collapse (a genuine duplicate/retry still dedupes).
      //
      // Now routed through the shared `enqueueAutoEnrich` helper so this path,
      // the pasted-reference path, and the backfill script share ONE copy of
      // the jobId rule and ONE copy of the no-scraper platform gate. The
      // helper also bounds the wait: the producer Redis connection leaves
      // ioredis's offline queue enabled, so a bare `add()` HANGS rather than
      // rejecting during an outage — which in this loop would stall the whole
      // rotation, not just this creator. The jobId SHAPE is unchanged.
      await enqueueAutoEnrich({
        jobName: "rotation-enrich",
        logPrefix: `[PublicCreator Refresh] @${creator.username}:`,
        jobIdPrefix: `rotation-enrich-${creator.id}`,
        platform: creator.platform,
        videoIds: newVideoIds,
      });
    }

    return {
      creatorId: creator.id,
      username: creator.username,
      platform: creator.platform,
      videosFound: upsertCount,
      sourcedFrom,
    };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Unknown error";

    // HTTP 402 Payment Required — the PROVIDER's plan is exhausted/unpaid.
    //
    // Handled here, ahead of everything else, for the task-#46 reason: a
    // budget/quota denial is NOT a creator failure, so it must not be
    // reported as one — but it also must not be reported as a SUCCESS.
    //
    // `lastScrapedAt` DOES need to advance — this is the scrape-402 fix
    // (distinct from the BULK-tier budget-exhaustion branch below, which
    // correctly leaves lastScrapedAt untouched; see that branch's own
    // comment for why the two must NOT be handled the same way).
    // `isBudgetExhaustedError` fires from OUR OWN daily-spend gate BEFORE any
    // request goes out — every creator drawn into a blocked tier is equally
    // "never actually attempted", so leaving lastScrapedAt alone there is
    // fair: the whole tier gets an equal shot again once the gate resets.
    // `Looter2PaymentRequiredError` is different: the request WAS sent and
    // the PROVIDER answered 402 for THIS specific creator's attempt. Because
    // the underlying cause (the RapidAPI account's plan) does not clear
    // itself between ticks, every future attempt at this SAME creator hits
    // 402 again — and with `orderBy: lastScrapedAt asc nulls first`
    // (refreshAllPublicCreators) never advancing lastScrapedAt pins this
    // creator at the very head of the rotation FOREVER, monopolizing every
    // capped-batch slot on every subsequent tick. A production simulation
    // found TikTok — an entirely different, separately-budgeted provider —
    // received ZERO rotation slots for 22 consecutive ticks because 402-
    // failing Instagram creators never rotated out of the head. Stamping
    // lastScrapedAt here rotates this creator to the back of the queue
    // exactly like a real attempt would, so the next N creators —
    // regardless of platform — get their turn.
    //
    // `scrapeError` ALSO must be stamped (verifier finding, this fix) — with
    // `PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR`, not left null. A row with
    // `lastScrapedAt` set and `scrapeError` null is EXACTLY the state
    // app/api/campaigns/[id]/inspiration/route.ts's `needsScrape` check
    // (line ~157) documents as impossible ("a failed scrape still stamps
    // lastScrapedAt, so without the scrapeError check a creator that errored
    // would be stuck"): a creator with 0 videos that a user adds to a
    // campaign during a 402 outage would read as "already scraped, no
    // error" and never be retried. Stamping scrapeError here keeps that
    // invariant true — the row honestly says "attempted, failed for a
    // billing reason, retry later" (surfaces the existing "Couldn't fetch" +
    // Retry affordance in InspirationSection.tsx, which is correct: this
    // creator DOES need a retry, unlike a genuinely healthy 0-video scrape).
    // The TYPED error still propagates below so worker/scrape.ts gives up
    // without retrying (every retry is another metered call that cannot
    // succeed) and the alert layer files it as SCRAPE_PROVIDER_PAYMENT_REQUIRED
    // rather than as throttling.
    if (err instanceof Looter2PaymentRequiredError) {
      console.error(
        `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
          `provider payment required (HTTP 402) — owner action needed, not a ` +
          `creator problem (${errMsg})`,
      );
      await prisma.publicCreator
        .update({
          where: { id: creator.id },
          data: {
            lastScrapedAt: new Date(),
            scrapeError: PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR,
          },
        })
        .catch((updateErr: unknown) => {
          console.warn(
            `[PublicCreator Refresh] Failed to stamp lastScrapedAt/scrapeError on 402 for @${creator.username}:`,
            updateErr instanceof Error ? updateErr.message : String(updateErr),
          );
        });
      throw err;
    }

    // Daily-budget deferral is NOT a failure (inspiration-fix): the gate
    // throws when the day's provider budget is spent — routine cost-control,
    // handled exactly like worker/popular-creator-daily-sync.ts's deferral.
    if (isBudgetExhaustedError(err)) {
      if (tier === "bulk") {
        // BULK (cron/rotation via scrapeQueue): defer silently. Do NOT stamp
        // the user-visible scrapeError (no red "Couldn't fetch" chip for a
        // routine deferral) and do NOT advance lastScrapedAt — the creator
        // keeps its oldest-first rotation priority, so tomorrow's tick
        // re-queues it first. The once-per-day admin alert is fired by the
        // budget gate itself (looter2-budget / tiktok-api23-budget), not here.
        console.warn(
          `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
            `bulk budget exhausted — deferring to the next daily tick (${errMsg})`,
        );
        return {
          creatorId: creator.id,
          username: creator.username,
          platform: creator.platform,
          videosFound: 0,
          deferred: true,
        };
      }

      // INTERACTIVE (user clicked something): the user SHOULD see an honest
      // outcome — stamp a friendly quota message instead of the raw gate
      // error. lastScrapedAt still advances (preserves the 5-min re-scrape
      // cache and stops the "Fetching videos…" spinner).
      console.warn(
        `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ` +
          `interactive budget exhausted (${errMsg})`,
      );
      await prisma.publicCreator.update({
        where: { id: creator.id },
        data: {
          lastScrapedAt: new Date(),
          scrapeError: INTERACTIVE_BUDGET_SCRAPE_ERROR,
        },
      });
      return {
        creatorId: creator.id,
        username: creator.username,
        platform: creator.platform,
        videosFound: 0,
        error: INTERACTIVE_BUDGET_SCRAPE_ERROR,
      };
    }

    console.error(
      `[PublicCreator Refresh] ${creator.platform} @${creator.username} failed:`,
      errMsg,
    );

    const handleDeadErr = handleDeadUpdateFields(
      handleDeadSnapshot(creator),
      classifyHandleScrapeSignal(errMsg),
    );
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: {
        lastScrapedAt: new Date(),
        scrapeError: errMsg,
        ...(handleDeadErr ?? {}),
      },
    });

    if (err instanceof Looter2RateLimitError) {
      throw err;
    }

    return {
      creatorId: creator.id,
      username: creator.username,
      platform: creator.platform,
      videosFound: 0,
      error: errMsg,
    };
  } finally {
    // Always release — regardless of success, a returned error, or a
    // re-thrown Looter2RateLimitError. Best-effort (see releaseScrapeLock);
    // the TTL is the real safety net if this somehow doesn't run.
    await releaseScrapeLock(creator.id, scrapeLock.token);
  }
}

/**
 * Alias for refreshPublicCreator — used by admin API for single-creator sync.
 */
export const refreshSinglePublicCreator = refreshPublicCreator;

/**
 * Refresh ALL public creators in the database.
 * Used by the daily cron job and admin bulk refresh.
 */
export async function refreshAllPublicCreators(
  maxCreators = 100
): Promise<RefreshResult[]> {
  const creators = await prisma.publicCreator.findMany({
    where: HANDLE_ALIVE_WHERE,
    // never-scraped first, then oldest-scraped. Postgres orders NULLs LAST for
    // ASC, which starved never-scraped creators out of every capped window —
    // see the long note in worker/refresh-orchestrator-tick.ts.
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
    take: maxCreators,
  });

  if (creators.length === 0) return [];

  console.log(`[PublicCreator Bulk Refresh] Refreshing ${creators.length} creators`);

  const results: RefreshResult[] = [];
  for (let i = 0; i < creators.length; i++) {
    const result = await refreshPublicCreator(creators[i].id);
    results.push(result);
    // Stagger requests to avoid hitting platform per-IP rate limits.
    if (i < creators.length - 1) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  const succeeded = results.filter((r) => !r.error).length;
  const failed = results.filter((r) => r.error).length;
  // PR-B observability (item 4) — how many creators this run took the
  // PFM-preferred path (free) vs the paid scrape path, mirroring the
  // existing succeeded/failed logging idiom above.
  const pfmSourced = results.filter((r) => r.sourcedFrom === "pfm").length;
  const scrapeSourced = results.filter((r) => r.sourcedFrom === "scrape").length;
  console.log(
    `[PublicCreator Bulk Refresh] Done: ${succeeded} succeeded, ${failed} failed ` +
      `(source: ${pfmSourced} pfm, ${scrapeSourced} scrape)`,
  );

  return results;
}
