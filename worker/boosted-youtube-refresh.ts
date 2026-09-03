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
 * ═══ ⛔ THE MONEY DETAIL — WHY "SCRAPE ALL" ≠ "ATTRIBUTE ALL" ══════════════
 * `PlatformPost.viewCount` feeds earnings (`lib/video-earnings.ts`). The
 * freeze window stops UPDATES to a count; it does NOT stop the FIRST count
 * from being written. So the naive reading of "scrape everything, then freeze
 * what is old" would mint a row for the creator's ENTIRE back catalogue, each
 * at its full lifetime view total, credit all of it once, and then freeze it
 * there. A single silent overpayment, larger than the problem it solves.
 *
 * ⛳ THE RULE THIS MODULE IMPLEMENTS, THEREFORE:
 *
 *   SCAN        every video on the channel — the whole uploads page. Cheap,
 *               and it is what discovers posts staff never pasted a link for.
 *   ATTRIBUTE   only a video that is INSIDE the deal's window the first time
 *               we see it. An out-of-window video we have never seen before
 *               mints NOTHING: no `PlatformPost`, no view count, no earning
 *               row. It is counted in `videosOutsideWindow` and logged, so
 *               the scan's knowledge is visible without being payable.
 *   REFRESH     a row that already exists and is still inside the window gets
 *               its counts refreshed (monotone — see `applyCounts`).
 *   FREEZE      a row that already exists and has LEFT the window is stamped
 *               `viewsFrozen: true` and its `viewCount` is never rewritten.
 *               Freeze state is DERIVED from the window here; it is never
 *               asserted. (Before 2026-09-03 this module wrote
 *               `viewsFrozen: false` unconditionally, which un-froze posts
 *               the sync paths had correctly frozen.) Un-FREEZING is not a
 *               thing this module does, matching post-for-me.ts where the
 *               reset to `false` is Facebook-gated.
 *
 * A video published 60 days ago on a boosted channel with the default 14-day
 * window: SEEN by the scan, never minted, never attributed, earns nothing. If
 * a row for it already exists — because it was inside the window when Ripple
 * first saw it, or staff pasted its link — it is frozen at its stored count.
 *
 * ⚠️ TRADE THE OWNER CHOSE. Because the join is now time and not title, ANY
 * video the boosted channel publishes inside the window becomes an earning
 * row, including one Ripple never briefed. That is the same contract every
 * OWNED account already has (instagram-sync / tiktok-sync mint every post on
 * the account), and it uses the same escape hatch: staff set
 * `excludeFromEarnings` or `markedIrrelevantAt` on the row, both of which
 * this module's write guards honour.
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
 * (100 units) stays structurally unreachable. Cost is 4 units per boosted
 * handle per run: 1 to resolve the handle to a `UC…` id, then 3 for the
 * refresh (channels + playlistItems + videos).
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
import { differenceInDays } from "date-fns";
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

/** Bounds a single run's quota spend (4 units each). */
export const MAX_ACCOUNTS_PER_RUN = 100;

export interface BoostedYouTubeRefreshResult {
  status: "ok" | "skipped-no-api-key" | "quota-exhausted";
  accountsConsidered: number;
  /** Every video the channel scan returned, across all handles. */
  videosSeen: number;
  /** Videos the scan saw that are older than the deal's window and have no
   *  row — deliberately NOT attributed. The back catalogue. */
  videosOutsideWindow: number;
  /** In-window videos newly minted as a PlatformPost. */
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
}

async function collectBoostedYouTubeAccounts(): Promise<BoostedAccount[]> {
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      platform: "YOUTUBE",
      provider: "PARTNER",
      disconnectedAt: null,
      // The owner's trigger is "a boosted UGC deal that HAS a YouTube channel
      // connected" — not "…that already has a handed-off post". A channel is
      // scanned from the moment it is attached to a deal, which is what makes
      // "scrape all of the posts initially" true on day one.
      campaign: { isNot: null },
    },
    select: { id: true, username: true },
    orderBy: { id: "asc" },
    take: MAX_ACCOUNTS_PER_RUN,
  });
  return accounts
    .map((a) => ({ id: a.id, handle: (a.username ?? "").trim() }))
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
      );
      if (refresh.skipped !== null || refresh.videos.length === 0) continue;
      result.videosSeen += refresh.videos.length;

      // The deal's window + the pay snapshot in ONE query — `loadCampaignPaySnapshot`
      // rides `campaignViewFreezeDays` along for exactly this reason, and every
      // sync path resolves it the same way. `campaignViewFreezeDays` must be
      // destructured OFF before the rest is spread into a create block: it is
      // not a Prisma column.
      const { campaignViewFreezeDays, ...paySnapshot } =
        await loadCampaignPaySnapshot(account.id);
      const freezeDays = resolveViewFreezeDays(
        campaignViewFreezeDays ?? null,
        siteFreezeDays,
      );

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

      const now = new Date();

      // Mirror thumbnails ONLY for the videos this pass will actually mint —
      // a create is the only write here that stores one, and the back
      // catalogue must not cost S3 work it will never use. `mediaUrl` and its
      // `thumbnailMirroredAt` stamp are written together through
      // `platformPostThumbnailFields` so they can never disagree
      // (lib/inspiration/__tests__/thumbnail-write-sites.test.ts).
      const toMint = refresh.videos.filter(
        (v) =>
          !rowByVideoId.has(v.platformVideoId) &&
          differenceInDays(now, v.postedAt) <= freezeDays,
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
          // ⛔ THE BACK-CATALOGUE GUARD. First sighting, already outside the
          // deal's window: seen, logged, NOT attributed. Minting here is the
          // one-off overpayment this module exists to avoid.
          if (outsideWindow) {
            result.videosOutsideWindow++;
            continue;
          }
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
                viewsFrozen: false,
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

        if (outsideWindow) {
          if (!row.viewsFrozen) {
            const frozen = await prisma.platformPost.updateMany({
              where: { id: row.id, viewsFrozen: false },
              data: { viewsFrozen: true },
            });
            result.postsFrozen += frozen.count;
          }
          continue;
        }

        if (await applyCounts(row, video)) result.postsUpdated++;
      }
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
      `${result.postsDiscovered} in-window rows minted, ` +
      `${result.videosOutsideWindow} out-of-window videos left unattributed, ` +
      `${result.postsUpdated} updated, ${result.postsFrozen} frozen, ` +
      `${result.accountsConsidered} handles, ${result.errors} errors.`,
  );
  return result;
}
