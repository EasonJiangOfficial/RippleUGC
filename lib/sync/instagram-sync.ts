/**
 * Sync all Instagram posts for a connected account.
 *
 * - Initial sync: fetches all media and stores in PlatformPost
 * - Refresh: updates view counts for non-frozen posts
 *
 * Uses Graph API v21.0.
 * Docs: https://developers.facebook.com/docs/instagram-api/reference/ig-user/media
 */
import axios from "axios";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";

const GRAPH = "https://graph.instagram.com/v25.0";
const DEFAULT_VIEW_FREEZE_DAYS = 30;

interface IGMedia {
  id: string;
  caption?: string;
  media_type: string;
  media_url?: string;
  thumbnail_url?: string;
  timestamp: string;
  like_count?: number;
  comments_count?: number;
  view_count?: number;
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
 * Fetch all media from an Instagram account (paginated).
 */
async function fetchAllMedia(igUserId: string, accessToken: string): Promise<IGMedia[]> {
  const allMedia: IGMedia[] = [];
  let url: string | null = `${GRAPH}/${igUserId}/media`;
  const params: Record<string, string> = {
    fields: "id,caption,media_type,media_url,thumbnail_url,timestamp,like_count,comments_count,view_count",
    limit: "50",
    access_token: accessToken,
  };

  while (url) {
    const res: { data: { data?: IGMedia[]; paging?: { next?: string } } } =
      await axios.get(url, {
        params: url.includes("?") ? undefined : params,
        timeout: 15_000,
      });
    allMedia.push(...(res.data.data ?? []));
    url = res.data.paging?.next ?? null;
  }

  return allMedia;
}

/**
 * Fetch view count for a single reel.
 * Tries: 1) view_count field, 2) insights endpoint with "views" metric.
 */
async function fetchReelViews(mediaId: string, accessToken: string): Promise<number> {
  // Strategy 1: direct view_count field
  try {
    const res = await axios.get(`${GRAPH}/${mediaId}`, {
      params: {
        fields: "view_count",
        access_token: accessToken,
      },
      // 30s — IG's API takes longer to return view counts for viral
      // posts (heavier server-side aggregation). 10s timed out reliably
      // on reels with 100K+ views, falling back to 0. See comment in
      // lib/instagram/insights.ts:REQUEST_TIMEOUT_MS.
      timeout: 30_000,
    });
    const count = res.data?.view_count;
    if (typeof count === "number" && count > 0) {
      console.log(`[IG Views] ${mediaId}: ${count} views (via view_count field)`);
      return count;
    }
    console.log(`[IG Views] ${mediaId}: view_count field returned ${JSON.stringify(count)}, trying insights...`);
  } catch (err: unknown) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`[IG Views] ${mediaId}: view_count field failed (${status ?? msg}), trying insights...`);
  }

  // Strategy 2: insights endpoint (requires instagram_business_manage_insights)
  try {
    const res = await axios.get(`${GRAPH}/${mediaId}/insights`, {
      params: {
        metric: "views",
        access_token: accessToken,
      },
      // 30s — IG's API takes longer to return view counts for viral
      // posts (heavier server-side aggregation). 10s timed out reliably
      // on reels with 100K+ views, falling back to 0. See comment in
      // lib/instagram/insights.ts:REQUEST_TIMEOUT_MS.
      timeout: 30_000,
    });
    const viewsMetric = res.data?.data?.find(
      (m: { name: string }) => m.name === "views"
    );
    const value = viewsMetric?.values?.[0]?.value;
    if (typeof value === "number" && value > 0) {
      console.log(`[IG Views] ${mediaId}: ${value} views (via insights endpoint)`);
      return value;
    }
    console.log(`[IG Views] ${mediaId}: insights returned ${JSON.stringify(res.data?.data)}`);
  } catch (err: unknown) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`[IG Views] ${mediaId}: insights failed (${status ?? msg})`);
  }

  return 0;
}

/**
 * Full sync: fetch all posts, upsert into PlatformPost, fetch views for reels.
 */
export async function syncInstagramPosts(
  connectedAccountId: string,
  igUserId: string,
  accessToken: string,
  viewFreezeDays: number = DEFAULT_VIEW_FREEZE_DAYS
): Promise<{ synced: number; errors: number }> {
  console.log(`[IG Sync] Starting for account ${connectedAccountId}`);
  const media = await fetchAllMedia(igUserId, accessToken);
  console.log(`[IG Sync] Fetched ${media.length} posts from Instagram`);

  // Log first 3 items to debug what fields the API actually returns
  for (const item of media.slice(0, 3)) {
    console.log(`[IG Sync] Sample media item: id=${item.id}, type=${item.media_type}, view_count=${item.view_count}, keys=${Object.keys(item).join(",")}`);
  }

  // Load the campaign pay rate ONCE (per-account, not per-post) for the snapshot.
  const paySnapshot = await loadCampaignPaySnapshot(connectedAccountId);

  let synced = 0;
  let errors = 0;

  for (const item of media) {
    try {
      const postedAt = new Date(item.timestamp);
      const isFrozen = dayjs().diff(dayjs(postedAt), "day") > viewFreezeDays;
      const isReel = item.media_type === "VIDEO" || item.media_type === "REELS";

      // Use view_count from the media listing if available (free, no extra API call)
      // For non-frozen reels, also try individual fetch if listing didn't include it
      let viewCount = 0;
      if (isReel) {
        if (typeof item.view_count === "number" && item.view_count > 0) {
          viewCount = item.view_count;
        } else if (!isFrozen) {
          viewCount = await fetchReelViews(item.id, accessToken);
        }
      }

      // shares + saved aren't in the cheap /media listing — they require a
      // /{media-id}/insights call. We tried fetching them per-post during
      // sync (commit df5f1b6) but each call costs ~10s when IG's API is
      // slow, and Vercel's serverless function timeout kills the loop
      // before all posts are synced. Better to write 0 here and backfill
      // lazily via a dedicated "Refresh insights" path or a BullMQ job on
      // the Railway worker. shareCount/savedCount stay at the schema
      // default (0) on create; the upsert update path doesn't touch them.
      const shareCount = 0;
      const savedCount = 0;

      await prisma.platformPost.upsert({
        where: {
          connectedAccountId_platformPostId: {
            connectedAccountId,
            platformPostId: item.id,
          },
        },
        create: {
          connectedAccountId,
          platformPostId: item.id,
          platform: "INSTAGRAM",
          caption: item.caption ?? null,
          mediaUrl: item.thumbnail_url ?? item.media_url ?? null,
          mediaType: item.media_type,
          viewCount,
          likeCount: item.like_count ?? 0,
          commentCount: item.comments_count ?? 0,
          shareCount,
          savedCount,
          postedAt,
          viewsFrozen: isFrozen,
          // Snapshot pay fields ONLY on initial create — never on update.
          paymentPerVideoSnapshot: paySnapshot.paymentPerVideoSnapshot,
          basePayMinViewsSnapshot: paySnapshot.basePayMinViewsSnapshot,
          viewBonusesSnapshot: paySnapshot.viewBonusesSnapshot,
          viewBonusModeSnapshot: paySnapshot.viewBonusModeSnapshot,
        },
        update: {
          caption: item.caption ?? null,
          mediaUrl: item.thumbnail_url ?? item.media_url ?? null,
          likeCount: item.like_count ?? 0,
          commentCount: item.comments_count ?? 0,
          ...(isFrozen ? { viewsFrozen: true } : { viewCount, shareCount, savedCount }),
        },
      });
      synced++;
    } catch (err) {
      console.error(`[IG Sync] Error syncing media ${item.id}:`, err);
      errors++;
    }
  }

  console.log(`[IG Sync] Complete: ${synced} synced, ${errors} errors`);
  return { synced, errors };
}

/**
 * Refresh view counts only for non-frozen reel posts.
 */
export async function refreshInstagramViews(
  connectedAccountId: string,
  accessToken: string,
  viewFreezeDays: number = DEFAULT_VIEW_FREEZE_DAYS
): Promise<number> {
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId,
      platform: "INSTAGRAM",
      viewsFrozen: false,
      mediaType: { in: ["VIDEO", "REELS"] },
    },
    select: { id: true, platformPostId: true, postedAt: true },
  });

  console.log(`[IG Refresh] Refreshing views for ${posts.length} posts`);
  let updated = 0;

  for (const post of posts) {
    const isFrozen = dayjs().diff(dayjs(post.postedAt), "day") > viewFreezeDays;
    if (isFrozen) {
      await prisma.platformPost.update({
        where: { id: post.id },
        data: { viewsFrozen: true },
      });
      continue;
    }

    const views = await fetchReelViews(post.platformPostId, accessToken);
    if (views > 0) {
      await prisma.platformPost.update({
        where: { id: post.id },
        data: { viewCount: views },
      });
      updated++;
    }
  }

  return updated;
}
