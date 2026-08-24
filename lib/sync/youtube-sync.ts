/**
 * Sync all YouTube videos for a connected channel.
 *
 * - Initial sync: fetches all videos via /youtube/v3/search (channel uploads, ordered by date)
 *   then enriches with snippet + statistics via /youtube/v3/videos
 * - Refresh: updates view counts for non-frozen posts
 *
 * Docs:
 *  - https://developers.google.com/youtube/v3/docs/search/list
 *  - https://developers.google.com/youtube/v3/docs/videos/list
 */
import axios from "axios";
import { prisma } from "@/lib/prisma";
import { highestTierReached } from "@/lib/milestones/select";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import {
  resolveViewFreezeDays,
  resolveViewFreezeDaysForAccount,
} from "@/lib/view-freeze";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import {
  mirrorThumbnails,
  platformPostThumbnailFields,
  NO_THUMBNAIL_MIRROR,
  type ThumbnailMirrorResult,
} from "@/lib/inspiration/thumbnail-mirror";
import { differenceInDays } from "date-fns";

const YT_SEARCH_URL = "https://www.googleapis.com/youtube/v3/search";
const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const YT_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
const DEFAULT_VIEW_FREEZE_DAYS = 30;
const MAX_RESULTS_PER_PAGE = 50;
const VIDEOS_BATCH_SIZE = 50; // YouTube allows up to 50 ids per videos.list call

interface YouTubeSnippet {
  title?: string;
  description?: string;
  publishedAt?: string;
  thumbnails?: {
    default?: { url?: string };
    medium?: { url?: string };
    high?: { url?: string };
  };
}

interface YouTubeStatistics {
  viewCount?: string;
  likeCount?: string;
  commentCount?: string;
}

interface YouTubeVideoItem {
  id: string;
  snippet?: YouTubeSnippet;
  statistics?: YouTubeStatistics;
}

interface SearchItem {
  id?: { videoId?: string };
}

/**
 * Fetch all video IDs for a channel via search.list (paginated).
 */
async function fetchAllVideoIds(channelId: string, accessToken: string): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;

  do {
    const params: Record<string, string> = {
      part: "id",
      channelId,
      type: "video",
      order: "date",
      maxResults: String(MAX_RESULTS_PER_PAGE),
    };
    if (pageToken) params.pageToken = pageToken;

    const res = await axios.get<{
      items?: SearchItem[];
      nextPageToken?: string;
    }>(YT_SEARCH_URL, {
      params,
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15_000,
    });

    const items = res.data?.items ?? [];
    for (const item of items) {
      const vid = item.id?.videoId;
      if (vid) ids.push(vid);
    }
    pageToken = res.data?.nextPageToken;
  } while (pageToken);

  return ids;
}

/**
 * Fetch snippet + statistics for a list of video IDs (batched 50 at a time).
 */
async function fetchVideoDetails(
  videoIds: string[],
  accessToken: string,
): Promise<YouTubeVideoItem[]> {
  const out: YouTubeVideoItem[] = [];
  for (let i = 0; i < videoIds.length; i += VIDEOS_BATCH_SIZE) {
    const batch = videoIds.slice(i, i + VIDEOS_BATCH_SIZE);
    const res = await axios.get<{ items?: YouTubeVideoItem[] }>(YT_VIDEOS_URL, {
      params: { part: "snippet,statistics", id: batch.join(",") },
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15_000,
    });
    out.push(...(res.data?.items ?? []));
  }
  return out;
}

function parseStatNumber(value: string | undefined): number {
  if (typeof value !== "string") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function pickThumbnailUrl(snippet: YouTubeSnippet | undefined): string | null {
  return (
    snippet?.thumbnails?.high?.url ??
    snippet?.thumbnails?.medium?.url ??
    snippet?.thumbnails?.default?.url ??
    null
  );
}

/**
 * Parse a channels.list statistics counter. YouTube serializes these
 * unsigned longs as JSON strings (e.g. `"52"`); only an all-numeric string
 * parses — sentinel/garbage values return null so a degraded payload never
 * overwrites a real stored count.
 */
function parseChannelStat(raw: string | undefined): number | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Fetch the channel's public statistics and persist the platform-true total
 * video count as ConnectedAccount.mediaCount AND the subscriber count as
 * ConnectedAccount.followersCount.
 *
 * The accounts list shows `mediaCount ?? count(platformPosts)` as "N posts" —
 * Instagram populates mediaCount via the profile sync and TikTok via its OAuth
 * callback, but YouTube never set it, so a YouTube account showed the synced
 * PlatformPost count (0 until the history sync lands) instead of the channel's
 * real total. channels.list costs 1 quota unit, so this is cheap to run on
 * every sync.
 *
 * followersCount rides the SAME response (`statistics.subscriberCount` —
 * zero extra quota; verified against the channels resource docs,
 * developers.google.com/youtube/v3/docs/channels, 2026-06-10) so the brand
 * Overview "Audience" tile gets a real number for direct YouTube accounts.
 * Skipped when `hiddenSubscriberCount` is true (the channel hides its count;
 * writing the placeholder would clobber a previously captured real value).
 * Each field writes only when it parses — a degraded stats payload never
 * zeroes out last-known-good values.
 *
 * Never throws — a stats failure must not fail the surrounding post sync.
 */
export async function syncYouTubeChannelStats(
  connectedAccountId: string,
  channelId: string,
  accessToken: string,
): Promise<void> {
  try {
    const res = await axios.get<{
      items?: Array<{
        statistics?: {
          videoCount?: string;
          subscriberCount?: string;
          hiddenSubscriberCount?: boolean;
        };
      }>;
    }>(YT_CHANNELS_URL, {
      params: { part: "statistics", id: channelId },
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15_000,
    });

    const stats = res?.data?.items?.[0]?.statistics;
    const data: { mediaCount?: number; followersCount?: number } = {};

    const videoCount = parseChannelStat(stats?.videoCount);
    if (videoCount !== null) data.mediaCount = videoCount;

    if (stats?.hiddenSubscriberCount !== true) {
      const subscriberCount = parseChannelStat(stats?.subscriberCount);
      if (subscriberCount !== null) data.followersCount = subscriberCount;
    }

    if (Object.keys(data).length === 0) return;

    await prisma.connectedAccount.update({
      where: { id: connectedAccountId },
      data,
    });
    console.log(
      `[YT Sync] Channel stats: mediaCount=${data.mediaCount ?? "kept"} ` +
        `followersCount=${data.followersCount ?? "kept"} for account ${connectedAccountId}`,
    );
  } catch (err) {
    console.error(
      `[YT Sync] Channel stats fetch failed for account ${connectedAccountId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Full sync: fetch all videos, upsert into PlatformPost.
 *
 * `viewFreezeDays` is the caller's SITE-level window; the effective window is
 * campaign-over-site (lib/view-freeze.ts) — a campaign's own counting window
 * wins when set.
 */
export async function syncYouTubePosts(
  connectedAccountId: string,
  channelId: string,
  accessToken: string,
  viewFreezeDays: number = DEFAULT_VIEW_FREEZE_DAYS,
): Promise<{ synced: number; errors: number }> {
  console.log(`[YT Sync] Starting for account ${connectedAccountId}, channel ${channelId}`);

  const videoIds = await fetchAllVideoIds(channelId, accessToken);
  console.log(`[YT Sync] Found ${videoIds.length} video ids on channel`);

  if (videoIds.length === 0) {
    // Still record the platform-true video total (covers brand-new or
    // fully-private channels showing an honest 0 rather than null).
    await syncYouTubeChannelStats(connectedAccountId, channelId, accessToken);
    return { synced: 0, errors: 0 };
  }

  const videos = await fetchVideoDetails(videoIds, accessToken);
  console.log(`[YT Sync] Fetched ${videos.length} video details from YouTube`);

  // Mirror each video's YouTube-hosted thumbnail to durable storage BEFORE the
  // upsert loop — same bounded-concurrency batch pattern as instagram-sync /
  // tiktok-sync. Unlike IG/TikTok, `i.ytimg.com` URLs are NOT signed and do
  // not expire, so this is not fixing a live rot bug here; it is closing the
  // last PlatformPost producer that stored a third-party URL, so the invariant
  // "every stored thumbnail lives on OUR storage" holds for the whole model
  // rather than three quarters of it. Cost is bounded to ONE download per
  // video ever: the first sync mirrors it, and from then on the stored URL is
  // durable so mirrorThumbnails' isDurableThumbnailUrl guard short-circuits
  // with zero network calls. Best-effort — a failure falls back to the
  // (perfectly serviceable, non-expiring) ytimg URL and is recorded as a null
  // `thumbnailMirroredAt`.
  const mirroredThumbnails = await mirrorThumbnails(
    videos.map((video) => ({
      key: `platformpost-youtube-${video.id}`,
      url: pickThumbnailUrl(video.snippet),
    })),
  );
  const mirroredThumbnailById = new Map<string, ThumbnailMirrorResult>(
    videos.map((video, i) => [video.id, mirroredThumbnails[i]]),
  );

  // Load the campaign pay rate ONCE (per-account, not per-post) for the
  // snapshot — mirrors tiktok-sync / instagram-sync / track-published-post.
  // Without this a YouTube post is created snapshotless and reprices to the
  // campaign's CURRENT rate on every edit (F2). campaignViewFreezeDays is a
  // ride-along, NOT a snapshot column — destructured off so the spread below
  // writes only real Prisma columns.
  const { campaignViewFreezeDays, ...paySnapshot } =
    (await loadCampaignPaySnapshot(connectedAccountId)) ?? {};
  // Effective counting window (stack 2): campaign override → caller's site
  // value → 30-day default. `?? null` guards mocked/legacy snapshot shapes.
  const effectiveFreezeDays = resolveViewFreezeDays(
    campaignViewFreezeDays ?? null,
    viewFreezeDays,
  );

  let synced = 0;
  let errors = 0;

  for (const video of videos) {
    try {
      const publishedAt = video.snippet?.publishedAt
        ? new Date(video.snippet.publishedAt)
        : new Date();
      const isFrozen =
        differenceInDays(new Date(), publishedAt) > effectiveFreezeDays;

      const viewCount = parseStatNumber(video.statistics?.viewCount);
      const likeCount = parseStatNumber(video.statistics?.likeCount);
      const commentCount = parseStatNumber(video.statistics?.commentCount);

      const post = await prisma.platformPost.upsert({
        where: {
          connectedAccountId_platformPostId: {
            connectedAccountId,
            platformPostId: video.id,
          },
        },
        create: {
          connectedAccountId,
          platformPostId: video.id,
          platform: "YOUTUBE",
          caption: video.snippet?.title ?? video.snippet?.description ?? null,
          ...platformPostThumbnailFields(
            mirroredThumbnailById.get(video.id) ?? NO_THUMBNAIL_MIRROR,
          ),
          mediaType: "VIDEO",
          viewCount,
          likeCount,
          commentCount,
          postedAt: publishedAt,
          viewsFrozen: isFrozen,
          // viewCount above came from this videos.list fetch — stamp the
          // freshness watermark (CREATE always ingests provider view data).
          viewsSyncedAt: new Date(),
          // A post FIRST SEEN at high views is history, not a fresh milestone
          // crossing — seed the marker at its current tier (null below 5k) so
          // the congrats cron only emails FUTURE growth. CREATE only: the
          // update branch never touches the marker (markTierEmailed owns it).
          milestoneEmailedViews: highestTierReached(viewCount),
          // Snapshot pay fields ONLY on initial create — never on update.
          // Spread covers ALL snapshot columns (base pay, bonuses, CPM, AND the
          // tier-evaluation mode) so a newly-added component can't silently
          // miss this writer (F2).
          ...paySnapshot,
        },
        update: {
          caption: video.snippet?.title ?? video.snippet?.description ?? null,
          ...platformPostThumbnailFields(
            mirroredThumbnailById.get(video.id) ?? NO_THUMBNAIL_MIRROR,
          ),
          likeCount,
          commentCount,
          // Frozen branch writes NO viewCount → must NOT stamp viewsSyncedAt;
          // the non-frozen branch just fetched views, so it stamps.
          ...(isFrozen
            ? { viewsFrozen: true }
            : { viewCount, viewsSyncedAt: new Date() }),
        },
      });
      // View-history heartbeat — same operation that just wrote viewCount.
      await appendViewSnapshot(post.id, {
        views: post.viewCount,
        likes: post.likeCount,
        comments: post.commentCount,
      });
      synced++;
    } catch (err) {
      console.error(`[YT Sync] Error syncing video ${video.id}:`, err);
      errors++;
    }
  }

  // Keep the accounts-list "N posts" platform-true (1 quota unit; never
  // throws, so a stats hiccup can't fail an otherwise-successful sync).
  await syncYouTubeChannelStats(connectedAccountId, channelId, accessToken);

  console.log(`[YT Sync] Complete: ${synced} synced, ${errors} errors`);
  return { synced, errors };
}

/**
 * Refresh view counts only for non-frozen YouTube posts. `viewFreezeDays` is
 * the caller's SITE-level window; campaign-over-site resolution applies
 * (lib/view-freeze.ts).
 */
export async function refreshYouTubeViews(
  connectedAccountId: string,
  accessToken: string,
  viewFreezeDays: number = DEFAULT_VIEW_FREEZE_DAYS,
): Promise<number> {
  const effectiveFreezeDays = await resolveViewFreezeDaysForAccount(
    connectedAccountId,
    viewFreezeDays,
  );
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId,
      platform: "YOUTUBE",
      viewsFrozen: false,
    },
    select: { id: true, platformPostId: true, postedAt: true },
  });

  console.log(`[YT Refresh] Refreshing views for ${posts.length} posts`);

  // Freeze posts that just crossed the freeze threshold
  const toFreeze = posts.filter(
    (p) => differenceInDays(new Date(), p.postedAt) > effectiveFreezeDays,
  );
  if (toFreeze.length > 0) {
    await prisma.platformPost.updateMany({
      where: { id: { in: toFreeze.map((p) => p.id) } },
      data: { viewsFrozen: true },
    });
  }

  const activePosts = posts.filter(
    (p) => differenceInDays(new Date(), p.postedAt) <= effectiveFreezeDays,
  );
  if (activePosts.length === 0) return 0;

  const activeIds = activePosts.map((p) => p.platformPostId);
  const videos = await fetchVideoDetails(activeIds, accessToken);

  const statsById = new Map<string, { viewCount: number; likeCount: number; commentCount: number }>();
  for (const v of videos) {
    statsById.set(v.id, {
      viewCount: parseStatNumber(v.statistics?.viewCount),
      likeCount: parseStatNumber(v.statistics?.likeCount),
      commentCount: parseStatNumber(v.statistics?.commentCount),
    });
  }

  let updated = 0;
  for (const post of activePosts) {
    const stats = statsById.get(post.platformPostId);
    if (!stats) continue;
    await prisma.platformPost.update({
      where: { id: post.id },
      data: {
        viewCount: stats.viewCount,
        likeCount: stats.likeCount,
        commentCount: stats.commentCount,
        // viewsSyncedAt: this IS a provider reading landing — stamp the
        // freshness watermark or the row stays indistinguishable from one
        // that was never read (and renders as an em dash, PR #1483).
        viewsSyncedAt: new Date(),
      },
    });
    await appendViewSnapshot(post.id, {
      views: stats.viewCount,
      likes: stats.likeCount,
      comments: stats.commentCount,
    });
    updated++;
  }

  return updated;
}
