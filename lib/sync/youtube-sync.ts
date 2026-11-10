/**
 * Sync all YouTube videos for a connected channel.
 *
 * - Lists the channel's uploads: channels.list (contentDetails.relatedPlaylists
 *   .uploads, 1 unit) then playlistItems.list on that playlist (1 unit per page
 *   of 50), then enriches with snippet + statistics + status via videos.list
 *   (1 unit per 50 ids).
 * - Refresh: updates view counts for non-frozen posts
 *
 * ⚠️ NOT search.list. It cost 100 units PER PAGE and this walk runs on every
 * sync, so on Ripple's own project (10,000 units/day, shared with the
 * inspiration and boosted readers — lib/scrape/youtube-data-budget.ts) it would
 * have priced every direct channel out. Same output as before: the uploads
 * playlist also holds the owner's private and unlisted uploads, which a
 * search never returned, so only `privacyStatus: "public"` videos are kept.
 *
 * Docs:
 *  - https://developers.google.com/youtube/v3/docs/channels/list
 *  - https://developers.google.com/youtube/v3/docs/playlistItems/list
 *  - https://developers.google.com/youtube/v3/docs/videos/list
 */
import axios from "axios";
import { loadOrgViewRefreshCutoff, orgViewRefreshCutoff } from "@/lib/sync/org-view-refresh";
import { historicalPostIds } from "@/lib/sync/historical-post-ids";
import { prisma } from "@/lib/prisma";
import { highestTierReached } from "@/lib/milestones/select";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { getSiteSettings } from "@/lib/site-settings";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import {
  mirrorThumbnails,
  platformPostThumbnailFields,
  NO_THUMBNAIL_MIRROR,
  type ThumbnailMirrorResult,
} from "@/lib/inspiration/thumbnail-mirror";
import { differenceInDays } from "date-fns";

const YT_PLAYLIST_ITEMS_URL = "https://www.googleapis.com/youtube/v3/playlistItems";
const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const YT_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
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
  status?: { privacyStatus?: string };
}

/**
 * Fetch all video IDs for a channel: its uploads playlist, newest first,
 * paginated. 1 unit for the channel + 1 per page.
 */
async function fetchAllVideoIds(channelId: string, accessToken: string, postedSince?: Date): Promise<string[]> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const channelRes = await axios.get<{
    items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
  }>(YT_CHANNELS_URL, {
    params: { part: "contentDetails", id: channelId },
    headers,
    timeout: 15_000,
  });
  const playlistId =
    channelRes.data?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!playlistId) return [];

  const ids: string[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const params: Record<string, string> = {
      part: "contentDetails",
      playlistId,
      maxResults: String(MAX_RESULTS_PER_PAGE),
    };
    if (pageToken) params.pageToken = pageToken;

    const res = await axios.get<{
      items?: Array<{ contentDetails?: { videoId?: string; videoPublishedAt?: string } }>;
      nextPageToken?: string;
    }>(YT_PLAYLIST_ITEMS_URL, { params, headers, timeout: 15_000 });

    for (const item of res.data?.items ?? []) {
      const publishedAt = Date.parse(item.contentDetails?.videoPublishedAt ?? "");
      if (postedSince && publishedAt < postedSince.getTime()) continue;
      const vid = item.contentDetails?.videoId;
      if (vid && !seen.has(vid)) {
        seen.add(vid);
        ids.push(vid);
      }
    }
    pageToken = res.data?.nextPageToken;
  } while (pageToken);

  return ids;
}

/**
 * Fetch snippet + statistics for a list of video IDs (batched 50 at a time).
 * Public videos only — see the module docblock.
 */
async function fetchVideoDetails(
  videoIds: string[],
  accessToken: string,
): Promise<YouTubeVideoItem[]> {
  const out: YouTubeVideoItem[] = [];
  for (let i = 0; i < videoIds.length; i += VIDEOS_BATCH_SIZE) {
    const batch = videoIds.slice(i, i + VIDEOS_BATCH_SIZE);
    const res = await axios.get<{ items?: YouTubeVideoItem[] }>(YT_VIDEOS_URL, {
      params: { part: "snippet,statistics,status", id: batch.join(",") },
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15_000,
    });
    for (const item of res.data?.items ?? []) {
      // Absent status (an older recorded shape) is kept, as search kept it.
      const privacy = item.status?.privacyStatus;
      if (privacy === undefined || privacy === "public") out.push(item);
    }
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
  viewFreezeDays?: number,
  orgRefreshAt?: Date,
): Promise<{ synced: number; errors: number }> {
  console.log(`[YT Sync] Starting for account ${connectedAccountId}, channel ${channelId}`);

  const postedSince = orgRefreshAt && await loadOrgViewRefreshCutoff(connectedAccountId, orgRefreshAt, viewFreezeDays);
  const listedIds = await fetchAllVideoIds(channelId, accessToken, postedSince);
  const historical = postedSince && await historicalPostIds(connectedAccountId, postedSince);
  const videoIds = historical ? listedIds.filter((id) => !historical.has(id)) : listedIds;
  console.log(`[YT Sync] Found ${videoIds.length} video ids on channel`);

  if (videoIds.length === 0) {
    // Still record the platform-true video total (covers brand-new or
    // fully-private channels showing an honest 0 rather than null).
    await syncYouTubeChannelStats(connectedAccountId, channelId, accessToken);
    return { synced: 0, errors: 0 };
  }

  const details = await fetchVideoDetails(videoIds, accessToken);

  const candidates = postedSince
    ? details.filter((video) => Date.parse(video.snippet?.publishedAt ?? "") >= postedSince.getTime())
    : details;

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
    candidates.map((video) => ({
      key: `platformpost-youtube-${video.id}`,
      url: pickThumbnailUrl(video.snippet),
    })),
  );
  const mirroredThumbnailById = new Map<string, ThumbnailMirrorResult>(
    candidates.map((video, i) => [video.id, mirroredThumbnails[i]]),
  );

  // Load the campaign pay rate ONCE (per-account, not per-post) for the
  // snapshot — mirrors tiktok-sync / instagram-sync / track-published-post.
  // Without this a YouTube post is created snapshotless and reprices to the
  // campaign's CURRENT rate on every edit (F2). campaignViewFreezeDays is a
  // ride-along, NOT a snapshot column — destructured off so the spread below
  // writes only real Prisma columns.
  const { campaignViewFreezeDays, ...paySnapshot } =
    (await loadCampaignPaySnapshot(connectedAccountId)) ?? {};
  // Effective counting window (stack 2): campaign override → the site value →
  // the shared DEFAULT_VIEW_FREEZE_DAYS. `?? null` guards mocked/legacy
  // snapshot shapes. There is deliberately NO local NUMERIC fallback here:
  // resolveViewFreezeDays already ends at lib/view-freeze-defaults.ts, and a
  // module-local one would shadow it with a second, wrong number.
  //
  // ⚠️ A caller that supplies NO site value gets it READ HERE rather than
  // silently landing on the 14-day default — see the same block in
  // lib/sync/instagram-sync.ts for the five entry points that supply nothing
  // (the YouTube OAuth reconnect resync is one of them). `getSiteSettings` is
  // cached 30s, not a per-sync query.
  const effectiveFreezeDays = resolveViewFreezeDays(
    campaignViewFreezeDays ?? null,
    viewFreezeDays ?? (await getSiteSettings()).viewFreezeDays,
  );

  const cutoff = orgRefreshAt && orgViewRefreshCutoff(orgRefreshAt, effectiveFreezeDays);
  // If the campaign changed during the fetch, use the same late policy read
  // for write eligibility and pay. A broader window is picked up on the next sync.
  const historicalAtWrite = cutoff && cutoff.getTime() !== postedSince?.getTime()
    ? await historicalPostIds(connectedAccountId, cutoff)
    : historical;
  const videos = cutoff
    ? candidates.filter((video) => Date.parse(video.snippet?.publishedAt ?? "") >= cutoff.getTime() && !historicalAtWrite?.has(video.id))
    : candidates;
  console.log(`[YT Sync] Fetched ${videos.length} video details from YouTube`);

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
          permalinkUrl: `https://www.youtube.com/watch?v=${video.id}`,
          caption: video.snippet?.title?.trim() || video.snippet?.description?.trim() || null,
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
          permalinkUrl: `https://www.youtube.com/watch?v=${video.id}`,
          caption: video.snippet?.title?.trim() || video.snippet?.description?.trim() || null,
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
