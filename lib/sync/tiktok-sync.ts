/**
 * Sync all TikTok videos for a connected account.
 *
 * - Initial sync: fetches all videos via /v2/video/list/
 * - Refresh: updates view counts for non-frozen posts
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-reference-get-video-list
 */
import axios from "axios";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";

const TIKTOK_API = "https://open.tiktokapis.com/v2";
const DEFAULT_VIEW_FREEZE_DAYS = 30;

interface TikTokVideo {
  id: string;
  title?: string;
  cover_image_url?: string;
  create_time: number; // unix timestamp
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  share_count?: number;
}

interface ViewBonus {
  views: number;
  bonus: number;
}

interface CampaignPaySnapshot {
  paymentPerVideoSnapshot: number | null;
  basePayMinViewsSnapshot: number;
  viewBonusesSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  viewBonusModeSnapshot: string;
}

/**
 * Look up the campaign pay rate for a connected account at sync time.
 * Returned values are written into the PlatformPost's snapshot fields on
 * CREATE only — re-syncs do not overwrite an existing snapshot.
 */
async function loadCampaignPaySnapshot(
  connectedAccountId: string
): Promise<CampaignPaySnapshot> {
  const account = await prisma.connectedAccount.findUnique({
    where: { id: connectedAccountId },
    select: {
      campaign: {
        select: {
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
        },
      },
    },
  });

  const campaign = account?.campaign;
  if (!campaign) {
    return {
      paymentPerVideoSnapshot: null,
      basePayMinViewsSnapshot: 0,
      viewBonusesSnapshot: Prisma.JsonNull,
      viewBonusModeSnapshot: "REPLACE",
    };
  }

  const viewBonuses = (campaign.viewBonuses as ViewBonus[] | null) ?? null;
  return {
    paymentPerVideoSnapshot: campaign.paymentPerVideo,
    basePayMinViewsSnapshot: campaign.basePayMinViews,
    viewBonusesSnapshot:
      viewBonuses === null
        ? Prisma.JsonNull
        : (viewBonuses as unknown as Prisma.InputJsonValue),
    viewBonusModeSnapshot: campaign.viewBonusMode,
  };
}

/**
 * Fetch all videos from a TikTok account (paginated via cursor).
 */
async function fetchAllVideos(accessToken: string): Promise<TikTokVideo[]> {
  const allVideos: TikTokVideo[] = [];
  let cursor: number | null = null;
  let hasMore = true;

  while (hasMore) {
    const body: Record<string, unknown> = { max_count: 20 };
    if (cursor !== null) body.cursor = cursor;

    const res = await axios.post(`${TIKTOK_API}/video/list/`, body, {
      params: {
        fields: "id,title,cover_image_url,create_time,view_count,like_count,comment_count,share_count",
      },
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      timeout: 15_000,
    });

    const data = res.data?.data;
    const videos: TikTokVideo[] = data?.videos ?? [];
    allVideos.push(...videos);

    hasMore = data?.has_more ?? false;
    cursor = data?.cursor ?? null;
  }

  return allVideos;
}

/**
 * Fetch view counts for specific video IDs via the query API.
 */
async function fetchVideoViews(
  videoIds: string[],
  accessToken: string
): Promise<Map<string, number>> {
  const viewMap = new Map<string, number>();
  if (videoIds.length === 0) return viewMap;

  try {
    const res = await axios.post(
      `${TIKTOK_API}/video/query/`,
      { filters: { video_ids: videoIds } },
      {
        params: { fields: "id,view_count,like_count,comment_count" },
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        timeout: 15_000,
      }
    );

    const videos: any[] = res.data?.data?.videos ?? [];
    for (const v of videos) {
      if (v.id && typeof v.view_count === "number") {
        viewMap.set(String(v.id), v.view_count);
      }
    }
  } catch (err) {
    console.error("[TT Sync] Error fetching video views:", err);
  }

  return viewMap;
}

/**
 * Full sync: fetch all videos, upsert into PlatformPost.
 */
export async function syncTikTokPosts(
  connectedAccountId: string,
  accessToken: string,
  options: {
    viewFreezeDays?: number;
    force?: boolean;
  } = {},
): Promise<{ synced: number; errors: number }> {
  const viewFreezeDays = options.viewFreezeDays ?? DEFAULT_VIEW_FREEZE_DAYS;
  const force = options.force ?? false;

  console.log(`[TT Sync] Starting for account ${connectedAccountId}`);
  const videos = await fetchAllVideos(accessToken);
  console.log(`[TT Sync] Fetched ${videos.length} videos from TikTok`);

  // Load the campaign pay rate ONCE (per-account, not per-post) for the snapshot.
  const paySnapshot = await loadCampaignPaySnapshot(connectedAccountId);

  let synced = 0;
  let errors = 0;

  for (const video of videos) {
    try {
      const postedAt = new Date(video.create_time * 1000);
      // Freeze logic: posts older than N days don't get view-count
      // refreshes on periodic syncs (rate-limit throttle). force=true
      // (e.g. OAuth reconnect) bypasses the freeze for a clean resync.
      const isFrozen =
        !force && dayjs().diff(dayjs(postedAt), "day") > viewFreezeDays;

      await prisma.platformPost.upsert({
        where: {
          connectedAccountId_platformPostId: {
            connectedAccountId,
            platformPostId: video.id,
          },
        },
        create: {
          connectedAccountId,
          platformPostId: video.id,
          platform: "TIKTOK",
          caption: video.title ?? null,
          mediaUrl: video.cover_image_url ?? null,
          mediaType: "VIDEO",
          viewCount: video.view_count ?? 0,
          likeCount: video.like_count ?? 0,
          commentCount: video.comment_count ?? 0,
          shareCount: video.share_count ?? 0,
          // TikTok doesn't expose saved counts on the standard /user/posts
          // endpoint — leave as 0 (matches the schema default).
          postedAt,
          viewsFrozen: isFrozen,
          // Snapshot pay fields ONLY on initial create — never on update.
          paymentPerVideoSnapshot: paySnapshot.paymentPerVideoSnapshot,
          basePayMinViewsSnapshot: paySnapshot.basePayMinViewsSnapshot,
          viewBonusesSnapshot: paySnapshot.viewBonusesSnapshot,
          viewBonusModeSnapshot: paySnapshot.viewBonusModeSnapshot,
        },
        update: {
          caption: video.title ?? null,
          mediaUrl: video.cover_image_url ?? null,
          likeCount: video.like_count ?? 0,
          commentCount: video.comment_count ?? 0,
          ...(isFrozen
            ? { viewsFrozen: true }
            : {
                viewCount: video.view_count ?? 0,
                shareCount: video.share_count ?? 0,
                viewsFrozen: false,
              }),
        },
      });
      synced++;
    } catch (err) {
      console.error(`[TT Sync] Error syncing video ${video.id}:`, err);
      errors++;
    }
  }

  console.log(`[TT Sync] Complete: ${synced} synced, ${errors} errors`);
  return { synced, errors };
}

/**
 * Refresh view counts for non-frozen TikTok posts. Use the `force`
 * option (e.g. from OAuth reconnect) to bypass the freeze.
 */
export async function refreshTikTokViews(
  connectedAccountId: string,
  accessToken: string,
  options: {
    viewFreezeDays?: number;
    force?: boolean;
  } = {},
): Promise<number> {
  const viewFreezeDays = options.viewFreezeDays ?? DEFAULT_VIEW_FREEZE_DAYS;
  const force = options.force ?? false;

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId,
      platform: "TIKTOK",
      ...(force ? {} : { viewsFrozen: false }),
    },
    select: { id: true, platformPostId: true, postedAt: true },
  });

  console.log(`[TT Refresh] Refreshing views for ${posts.length} posts (force=${force})`);

  if (posts.length === 0) return 0;

  if (!force) {
    // Mark newly-frozen posts so future refreshes skip them.
    const toFreeze = posts.filter(
      (p) => dayjs().diff(dayjs(p.postedAt), "day") > viewFreezeDays,
    );
    if (toFreeze.length > 0) {
      await prisma.platformPost.updateMany({
        where: { id: { in: toFreeze.map((p) => p.id) } },
        data: { viewsFrozen: true },
      });
    }
  }

  // Fetch views for whatever's still "active" (or everything when forced).
  const activeIds = force
    ? posts.map((p) => p.platformPostId)
    : posts
        .filter((p) => dayjs().diff(dayjs(p.postedAt), "day") <= viewFreezeDays)
        .map((p) => p.platformPostId);

  if (activeIds.length === 0) return 0;

  const viewMap = await fetchVideoViews(activeIds, accessToken);

  let updated = 0;
  for (const post of posts) {
    const views = viewMap.get(post.platformPostId);
    if (views !== undefined && views > 0) {
      await prisma.platformPost.update({
        where: { id: post.id },
        data: { viewCount: views },
      });
      updated++;
    }
  }

  return updated;
}
