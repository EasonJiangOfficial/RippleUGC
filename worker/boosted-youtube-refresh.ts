/**
 * worker/boosted-youtube-refresh.ts — VIEW COUNTS FOR BOOSTED **YOUTUBE** DEALS.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * A boosted (partner-delivered) account is a `ConnectedAccount` with a handle
 * and NO token, ever — `upsertPartnerHandleAccount` mints it that way because
 * the creator does not own the account. So `syncPostsForAccount` returns
 * "nothing synced" for it (`hasApiRail` is false) and the ONLY metrics rail
 * for a boosted post is `worker/partner-analytics-refresh.ts`, which is gated
 * on `PARTNER_ANALYTICS_API_URL` / `PARTNER_ANALYTICS_API_TOKEN` — absent on
 * every environment, with an API shape that is still a guess.
 *
 * Boosted YouTube deals therefore have no view counts and no way to get them.
 * YouTube is the one boosted platform we CAN serve today, because a channel's
 * uploads and their statistics are public: given the handle an admin already
 * typed in, the YouTube Data API answers with no token and no consent.
 *
 * TikTok, Instagram and Facebook boosted handles still have no public source
 * and are deliberately untouched by this module.
 *
 * ═══ THE RULE (owner, 2026-09-03) ══════════════════════════════════════════
 * "A boosted UGC deal that has a YouTube channel connected: it should scrape
 *  all of the posts initially… the view refresh adheres to the post-freeze
 *  window that's set for each UGC deal. The default is 14 days, so it should
 *  scrape posts within the last 14 days."
 *
 * So the join is TIME, per deal — not a title match. The window is the ONE
 * live rule the rest of the system already uses:
 *
 *   differenceInDays(now, postedAt) > resolveViewFreezeDays(
 *     Campaign.viewFreezeDays, SiteSettings.viewFreezeDays)   // default 14
 *
 * imported from `lib/view-freeze.ts`, exactly as `lib/sync/{instagram,tiktok,
 * youtube}-sync.ts` and `lib/providers/post-for-me.ts` do. This module does
 * not derive a second window, and there is deliberately no local numeric
 * fallback — `resolveViewFreezeDays` already terminates at
 * `lib/view-freeze-defaults.ts`.
 *
 * ═══ TWO SCAN MODES ═══════════════════════════════════════════════════════
 * Owner, 2026-09-03: *"for initial scan of all accounts it should scrape all
 * posts, afterwards it should only scrape posts within the freeze window"*.
 *
 *   FIRST SCAN    `ConnectedAccount.boostedScanCompletedAt` is null. Page
 *                 through the WHOLE uploads playlist (capped at
 *                 MAX_FIRST_SCAN_PAGES) and attribute every video, however
 *                 old. The marker is stamped afterwards, so this happens once
 *                 per handle.
 *   STEADY STATE  the marker is set. The scan is bounded by the deal's window:
 *                 paging stops at the first page whose last upload is older
 *                 than the window, and only in-window videos are hydrated. A
 *                 999-video channel costs the same as a 20-video one.
 *
 * Early-stop correctness: uploads come back NEWEST-FIRST, and the stop is at a
 * PAGE boundary, not per item — see `YouTubeCreatorScanOptions.publishedAfter`
 * in lib/scrape/youtube-inspiration.ts. If a video's publish date is out of
 * order with the playlist's (a private upload made public later), the worst
 * case is that a video more than a page back is not refreshed this run. It can
 * never mint a wrong row.
 *
 * ═══ SCRAPE ALL, ATTRIBUTE ALL — AND THE WINDOW GOVERNS REFRESH ════════════
 * Every video the scan returns becomes a `PlatformPost`, exactly as
 * `lib/sync/instagram-sync.ts` mints every post on an owned account. There is
 * NO age gate on creation.
 *
 * The window governs the REFRESH:
 *
 *   ATTRIBUTE   every scanned video, once, at the counts we read.
 *   REFRESH     a post INSIDE its deal's window keeps having its counts
 *               pulled (monotone — see `applyCounts`).
 *   FREEZE      a post OUTSIDE the window is stamped `viewsFrozen: true` and
 *               its `viewCount` is never rewritten again. Freeze state is
 *               DERIVED from the window; it is never asserted. (Before
 *               2026-09-03 this module wrote `viewsFrozen: false`
 *               unconditionally, which un-froze posts the sync paths had
 *               correctly frozen.) Un-FREEZING is not a thing this module
 *               does, matching post-for-me.ts where the reset to `false` is
 *               Facebook-gated. A video already past the window when it is
 *               first attributed is born frozen.
 *
 * ⛳ WHY AN OLD VIDEO IS ALLOWED TO EARN (owner ruling, 2026-09-03). A video
 * published 60 days ago DOES become an earning row on the first scan. It is
 * attributed once at its current lifetime views and immediately frozen there.
 * The product already decided this and already discloses it: `lib/campaigns/
 * deal-view-window.ts#shouldShowDealViewWindowBanner` fires for a post older
 * than the deal OR outside the window, and
 * `components/campaigns/DealViewWindowBanner.tsx` tells the user in words —
 * "View refresh pulls the latest lifetime views, not the views from payout
 * time. Payout and earnings numbers for those older videos can be off."
 * Refusing to mint the row would make boosted YouTube behave unlike every
 * other rail and would silently drop data the owner wants.
 *
 * ⚠️ THE OTHER HALF OF THE SAME TRADE. Because the join is time and not
 * title, ANY video the boosted channel publishes becomes an earning row,
 * including one Ripple never briefed. Same contract every owned account has,
 * same escape hatch: staff set `excludeFromEarnings` or `markedIrrelevantAt`
 * on the row, both of which this module's write guards honour.
 *
 * ═══ COEXISTENCE WITH THE PARTNER-ANALYTICS RAIL ═══════════════════════════
 * Nothing in `worker/partner-analytics-refresh.ts` or `lib/partner-analytics/*`
 * is touched, and `syncPostsForAccount`'s no-API-rail early return is left
 * exactly as it is. Both jobs select the same YouTube `PlatformPost` rows and
 * both write through `buildPartnerMetricsUpdate` + a `viewCount: { lte: … }`
 * guard, which is monotone: whichever source read the higher number wins, the
 * loser writes nothing, and the outcome does not depend on order or frequency.
 * Both now apply the SAME resolved freeze window.
 *
 * ═══ QUOTA ════════════════════════════════════════════════════════════════
 * Every call goes through the ONE client (`lib/scrape/youtube-inspiration.ts`)
 * and the ONE accountant (`lib/scrape/youtube-data-budget.ts`). `search.list`
 * (100 units) stays structurally unreachable.
 *
 *   STEADY STATE  4 units per handle per run: 1 to resolve the handle to a
 *                 `UC…` id, then channels + playlistItems + videos. Flat,
 *                 whatever the channel's size — that is the whole point of
 *                 bounding the scan.
 *   FIRST SCAN    2 + ceil(N/50) playlist pages + ceil(N/50) hydrate calls.
 *                 A 500-video channel costs 2 + 10 + 10 = 22 units, once.
 *
 * ponytail: the handle→channel resolve is re-paid every run because a PARTNER
 * `ConnectedAccount` has nowhere to cache a `UC…` id (`platformUserId` is
 * `partner:<handle>` and is the row's identity). At 4 handles that is 16 of
 * 9,000 daily units. If the boosted roster ever reaches the hundreds, add a
 * nullable `ytChannelId` column to `ConnectedAccount` and drop to 3.
 *
 * Callers: worker/index.ts (6-hourly enrich cron).
 * Tests: worker/__tests__/boosted-youtube-refresh.test.ts.
 * No schema change.
 */
import { differenceInDays, subDays } from "date-fns";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import { buildPartnerMetricsUpdate } from "@/lib/partner-analytics/metrics";
import { highestTierReached } from "@/lib/milestones/select";
import {
  mirrorThumbnails,
  platformPostThumbnailFields,
  NO_THUMBNAIL_MIRROR,
  type ThumbnailMirrorResult,
} from "@/lib/inspiration/thumbnail-mirror";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { getSiteSettings } from "@/lib/site-settings";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import {
  fetchYouTubeCreatorVideos,
  resolveYouTubeChannelByHandle,
  YouTubeQuotaExceededError,
} from "@/lib/scrape/youtube-inspiration";
import { YouTubeUnitBudgetExhaustedError } from "@/lib/scrape/youtube-data-budget";

/** Bounds a single run's quota spend. */
export const MAX_ACCOUNTS_PER_RUN = 100;

/**
 * How many uploads pages (50 videos, 1 unit each) a FIRST scan may walk.
 *
 * ponytail: a hard ceiling instead of a resumable cursor. 20 pages is 1,000
 * uploads, more than any boosted partner channel we have, and the marker is
 * still stamped afterwards — so a channel bigger than this attributes its
 * newest 1,000 videos and never re-walks. If a real channel ever exceeds it,
 * page from the marker instead of raising this number.
 */
export const MAX_FIRST_SCAN_PAGES = 20;

export interface BoostedYouTubeRefreshResult {
  status: "ok" | "skipped-no-api-key" | "quota-exhausted";
  accountsConsidered: number;
  /** Every video the channel scan returned, across all handles. */
  videosSeen: number;
  /** Videos the scan saw that are older than the deal's window. Attributed
   *  like any other, then frozen — see the docblock. */
  videosOutsideWindow: number;
  /** Handles whose FULL back-catalogue walk ran on this pass. */
  firstScans: number;
  /** Videos newly minted as a PlatformPost. */
  postsDiscovered: number;
  /** PlatformPost rows whose view count actually moved. */
  postsUpdated: number;
  /** Rows stamped `viewsFrozen` because they left the deal's window. */
  postsFrozen: number;
  errors: number;
}

function emptyResult(
  status: BoostedYouTubeRefreshResult["status"],
): BoostedYouTubeRefreshResult {
  return {
    status,
    accountsConsidered: 0,
    videosSeen: 0,
    videosOutsideWindow: 0,
    firstScans: 0,
    postsDiscovered: 0,
    postsUpdated: 0,
    postsFrozen: 0,
    errors: 0,
  };
}

// ─── Selection ──────────────────────────────────────────────────────────────

/**
 * ⛳ THE RAIL IS RESOLVED FROM THE POST, NOT FROM THE DEAL. A boosted campaign
 * posts EITHER way per post since 2026-08-29 (`stampPremiumRail`), so a normal
 * API-rail post can sit on a boosted deal and must never be touched here. The
 * evidence that Ripple handed a post to a human is two columns together:
 * `premiumRail = true` (the creator chose and paid for the partner rail) AND
 * `publishHandoff` non-null (it actually reached the staff Sheet).
 *
 * A row with NO originating target (`scheduledPostTargetId` null) is a
 * SCRAPED row — the same shape every feed sync mints — and belongs to this
 * module by construction: it can only exist on a PARTNER handle, which has no
 * API rail for anything else to write through.
 */
function isOursToTouch(row: {
  scheduledPostTarget: {
    scheduledPost: { premiumRail: boolean; publishHandoff: unknown } | null;
  } | null;
}): boolean {
  const post = row.scheduledPostTarget?.scheduledPost;
  if (!post) return true;
  return post.premiumRail === true && post.publishHandoff != null;
}

interface BoostedAccount {
  id: string;
  handle: string;
  /** null = the FULL uploads history has never been walked for this handle. */
  scanCompletedAt: Date | null;
}

async function collectBoostedYouTubeAccounts(): Promise<BoostedAccount[]> {
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      platform: "YOUTUBE",
      provider: "PARTNER",
      disconnectedAt: null,
      // The owner's trigger is "a BOOSTED UGC deal that HAS a YouTube channel
      // connected" — not "…that already has a handed-off post". A channel is
      // scanned from the moment it is attached to a deal, which is what makes
      // "scrape all of the posts initially" true on day one.
      //
      // ⛳ AND IT IS `fulfilment: BOOSTED`, NOT MERELY "attached"
      // (2026-09-05, boosted-writeback-09). Un-boosting, the nightly boost
      // suspension and archiving ALL leave the partner handle attached:
      // `detachPartnerAccountsFromCampaign` is a no-op on an admin-set row and
      // `suspendBoost` never detaches. Selecting on the attachment alone
      // therefore kept walking the channel every six hours on the owner's
      // metered YouTube quota AND kept minting a PlatformPost — stamped with
      // the deal's pay snapshot — for every new video. That is a boosted
      // earnings row on a deal nobody is paying the partner for.
      //
      // The invariant, in one line: BOOSTED VIEWS AND BOOSTED EARNINGS EXIST
      // ONLY FOR A DEAL THAT IS BOOSTED RIGHT NOW. Read at SCAN time, so
      // un-boosting takes effect on the next tick with no detach step and no
      // backfill.
      campaign: { is: { fulfilment: "BOOSTED" } },
    },
    select: { id: true, username: true, boostedScanCompletedAt: true },
    orderBy: { id: "asc" },
    take: MAX_ACCOUNTS_PER_RUN,
  });
  return accounts
    .map((a) => ({
      id: a.id,
      handle: (a.username ?? "").trim(),
      scanCompletedAt: a.boostedScanCompletedAt,
    }))
    .filter((a) => a.handle.length > 0);
}

// ─── Writing ────────────────────────────────────────────────────────────────

interface StoredCounts {
  id: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
}

/**
 * Apply one video's public counts to one `PlatformPost`, under exactly the
 * partner rail's guards: `toPositiveCount` refuses 0 (a video with hidden
 * statistics writes nothing at all) and `keepHigherCount` plus the
 * `viewCount: { lte: … }` WHERE refuse to lower a stored number. The
 * `viewsFrozen: false` WHERE is the second line of defence behind the caller's
 * own window check.
 */
async function applyCounts(
  stored: StoredCounts,
  video: { viewCount: number; likeCount: number; commentCount: number },
): Promise<boolean> {
  const update = buildPartnerMetricsUpdate({
    stored,
    incoming: {
      views: video.viewCount,
      likes: video.likeCount,
      comments: video.commentCount,
    },
  });
  if (Object.keys(update).length === 0) return false;

  const written = await prisma.platformPost.updateMany({
    where: {
      id: stored.id,
      viewsFrozen: false,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      ...(update.viewCount !== undefined
        ? { viewCount: { lte: update.viewCount } }
        : {}),
    },
    data: update,
  });
  if (written.count !== 1) return false;
  if (update.viewCount !== undefined) {
    await appendViewSnapshot(stored.id, {
      views: update.viewCount,
      likes: update.likeCount,
      comments: update.commentCount,
    });
  }
  return true;
}

/**
 * Stamp "the full uploads walk finished for this handle". Written only after a
 * scan that actually reached the API and completed without throwing, so a
 * quota stop, a transport error or a missing key leaves the marker null and
 * the next run walks the history again.
 */
async function markScanCompleted(accountId: string): Promise<void> {
  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { boostedScanCompletedAt: new Date() },
  });
}

// ─── The pass ───────────────────────────────────────────────────────────────

function isQuotaStop(err: unknown): boolean {
  return (
    err instanceof YouTubeUnitBudgetExhaustedError ||
    err instanceof YouTubeQuotaExceededError
  );
}

/**
 * One pass over every boosted YouTube handle attached to a deal. Never throws
 * for a "this handle cannot be read" condition — those are logged and counted.
 * Quota exhaustion stops the whole run (there is no point re-learning it once
 * per handle).
 */
export async function runBoostedYouTubeRefresh(): Promise<BoostedYouTubeRefreshResult> {
  const result = emptyResult("ok");
  const accounts = await collectBoostedYouTubeAccounts();
  result.accountsConsidered = accounts.length;
  if (accounts.length === 0) {
    console.log("[boosted-youtube] no boosted YouTube handles are attached to a deal.");
    return result;
  }

  // Read once per run, not once per handle (getSiteSettings is 30s-cached, but
  // the per-deal override below is what actually decides each window).
  const siteFreezeDays = (await getSiteSettings()).viewFreezeDays;

  for (const account of accounts) {
    try {
      const resolved = await resolveYouTubeChannelByHandle(account.handle, "bulk");
      if (resolved.status === "unavailable") {
        console.warn(
          "[boosted-youtube] GOOGLE_API_KEY is not configured — skipping the whole pass.",
        );
        return { ...result, status: "skipped-no-api-key" };
      }
      if (resolved.status !== "ok") {
        // not-found / ambiguous. Writing nothing is the correct outcome for
        // both: an admin typed a handle we cannot pin to one channel.
        console.warn(
          `[boosted-youtube] @${account.handle} resolved to ${resolved.status} — writing nothing.`,
        );
        continue;
      }

      // The deal's window + the pay snapshot in ONE query — `loadCampaignPaySnapshot`
      // rides `campaignViewFreezeDays` along for exactly this reason, and every
      // sync path resolves it the same way. `campaignViewFreezeDays` must be
      // destructured OFF before the rest is spread into a create block: it is
      // not a Prisma column. Resolved BEFORE the fetch because it now bounds
      // the scan itself, not just the writes.
      const { campaignViewFreezeDays, ...paySnapshot } =
        await loadCampaignPaySnapshot(account.id);
      const freezeDays = resolveViewFreezeDays(
        campaignViewFreezeDays ?? null,
        siteFreezeDays,
      );
      const now = new Date();
      // One day of slack on the live rule (`differenceInDays > freezeDays`,
      // which truncates): anything at or after this instant is unambiguously
      // still inside the window. Being generous here costs at most one extra
      // hydrated video; being tight would drop a refresh.
      const windowStart = subDays(now, freezeDays + 1);

      // ⛳ THE FREEZE SWEEP, and it runs BEFORE the fetch on purpose — it must
      // not depend on what the scan returns. In steady state the scan no
      // longer returns out-of-window videos at all (a handle whose newest
      // upload has aged out even comes back as "no-uploads"), so a post that
      // left the window since the last run would never be visited. One query
      // catches every such row on the handle. `windowStart` (not the exact
      // live boundary) keeps it CONSERVATIVE: it can lag a post by a day, it
      // can never freeze one that is still inside the window.
      const swept = await prisma.platformPost.updateMany({
        where: {
          connectedAccountId: account.id,
          viewsFrozen: false,
          postedAt: { lt: windowStart },
        },
        data: { viewsFrozen: true },
      });
      result.postsFrozen += swept.count;

      // ── TWO MODES (owner ruling 2026-09-03) ─────────────────────────────
      //   FIRST SCAN   walk the whole channel, attribute everything.
      //   STEADY STATE stop at the deal's window; never re-walk the history.
      const firstScan = account.scanCompletedAt === null;
      const refresh = await fetchYouTubeCreatorVideos(
        {
          // ⛳ NOT a PublicCreator id. The client reads
          // `PublicCreatorVideo where creatorId` to carry hidden stats
          // forward; this sentinel can never collide with a real creator row,
          // so that read returns nothing and a hidden count arrives as 0 —
          // which `toPositiveCount` then refuses to write. Same outcome, no
          // cross-feature coupling.
          id: `boosted:${account.id}`,
          username: account.handle,
          ytChannelId: resolved.channel.channelId,
        },
        "bulk",
        firstScan
          ? { maxPages: MAX_FIRST_SCAN_PAGES }
          : { publishedAfter: windowStart },
      );
      if (firstScan) result.firstScans++;
      if (refresh.skipped !== null || refresh.videos.length === 0) {
        // A first scan that reached the API and found nothing is still a
        // completed walk; one that was SKIPPED (no key, no uploads, handle
        // unresolvable) is not, and must be retried.
        if (firstScan && refresh.skipped === null) {
          await markScanCompleted(account.id);
        }
        continue;
      }
      result.videosSeen += refresh.videos.length;

      const videoIds = refresh.videos.map((v) => v.platformVideoId);
      const rows = await prisma.platformPost.findMany({
        where: {
          connectedAccountId: account.id,
          platformPostId: { in: videoIds },
        },
        select: {
          id: true,
          platformPostId: true,
          viewCount: true,
          likeCount: true,
          commentCount: true,
          viewsFrozen: true,
          scheduledPostTarget: {
            select: {
              scheduledPost: {
                select: { premiumRail: true, publishHandoff: true },
              },
            },
          },
        },
      });
      const rowByVideoId = new Map(rows.map((r) => [r.platformPostId, r]));

      // Mirror thumbnails ONLY for the videos this pass will actually mint —
      // a create is the only write here that stores one. `mediaUrl` and its
      // `thumbnailMirroredAt` stamp are written together through
      // `platformPostThumbnailFields` so they can never disagree
      // (lib/inspiration/__tests__/thumbnail-write-sites.test.ts).
      const toMint = refresh.videos.filter(
        (v) => !rowByVideoId.has(v.platformVideoId),
      );
      const mirrored = await mirrorThumbnails(
        toMint.map((v) => ({
          key: v.platformVideoId,
          url: v.thumbnailUrl,
        })),
      );
      const mirrorByVideoId = new Map<string, ThumbnailMirrorResult>(
        toMint.map((v, i) => [v.platformVideoId, mirrored[i]]),
      );

      for (const video of refresh.videos) {
        const outsideWindow =
          differenceInDays(now, video.postedAt) > freezeDays;
        const row = rowByVideoId.get(video.platformVideoId);

        if (!row) {
          // No age gate: an out-of-window video is attributed like any other,
          // at the counts we just read, and is born FROZEN so this is the only
          // time its number is ever written. The deal page's
          // DealViewWindowBanner is what tells the user those older videos'
          // payout numbers can be off.
          if (outsideWindow) result.videosOutsideWindow++;
          // The row genuinely does not exist (we just read it). A plain
          // create makes that explicit; the only way it can fail is a
          // concurrent writer minting the same (account, video) pair, which
          // P2002 reports and which the next run refreshes.
          try {
            const created = await prisma.platformPost.create({
              data: {
                connectedAccountId: account.id,
                platformPostId: video.platformVideoId,
                platform: "YOUTUBE",
                caption: video.caption,
                ...platformPostThumbnailFields(
                  mirrorByVideoId.get(video.platformVideoId) ??
                    NO_THUMBNAIL_MIRROR,
                ),
                permalinkUrl: video.postUrl,
                mediaType: "VIDEO",
                viewCount: video.viewCount,
                likeCount: video.likeCount,
                commentCount: video.commentCount,
                postedAt: video.postedAt,
                // DERIVED, not asserted — a video already past its deal's
                // window is frozen at the count this create just wrote.
                viewsFrozen: outsideWindow,
                viewsSyncedAt: now,
                // A post FIRST SEEN at high views is history, not a fresh
                // crossing — seed the marker at its current tier so the
                // congrats cron only emails FUTURE growth. CREATE only, like
                // every other PlatformPost producer.
                milestoneEmailedViews: highestTierReached(video.viewCount),
                ...paySnapshot,
              },
              select: { id: true },
            });
            result.postsDiscovered++;
            await appendViewSnapshot(created.id, {
              views: video.viewCount,
              likes: video.likeCount,
              comments: video.commentCount,
            });
          } catch (err) {
            if (
              err instanceof Prisma.PrismaClientKnownRequestError &&
              err.code === "P2002"
            ) {
              continue;
            }
            throw err;
          }
          continue;
        }

        // A normal-rail post that happens to sit on this handle is not ours.
        if (!isOursToTouch(row)) continue;

        // Out of the deal's window: the freeze sweep above already stamped it,
        // and its stored count is final. (`applyCounts`' own
        // `viewsFrozen: false` WHERE is the second line of defence.)
        if (outsideWindow) continue;

        if (await applyCounts(row, video)) result.postsUpdated++;
      }

      if (firstScan) await markScanCompleted(account.id);
    } catch (err) {
      if (isQuotaStop(err)) {
        console.warn(
          "[boosted-youtube] YouTube quota is spent — stopping this pass:",
          err instanceof Error ? err.message : String(err),
        );
        return { ...result, status: "quota-exhausted" };
      }
      result.errors++;
      console.error(
        `[boosted-youtube] @${account.handle} failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  console.log(
    `[boosted-youtube] done: ${result.videosSeen} videos seen, ` +
      `${result.postsDiscovered} rows minted ` +
      `(${result.videosOutsideWindow} of them already past the deal's window), ` +
      `${result.postsUpdated} updated, ${result.postsFrozen} frozen, ` +
      `${result.accountsConsidered} handles (${result.firstScans} first scans), ` +
      `${result.errors} errors.`,
  );
  return result;
}
