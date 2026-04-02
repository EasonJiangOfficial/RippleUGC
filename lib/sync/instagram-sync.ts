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
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";

const GRAPH = "https://graph.instagram.com/v21.0";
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
  ig_reels_video_view_count?: number;
}

/**
 * Fetch all media from an Instagram account (paginated).
 */
async function fetchAllMedia(igUserId: string, accessToken: string): Promise<IGMedia[]> {
  const allMedia: IGMedia[] = [];
  let url: string | null = `${GRAPH}/${igUserId}/media`;
  const params: Record<string, string> = {
    fields: "id,caption,media_type,media_url,thumbnail_url,timestamp,like_count,comments_count",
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
 */
async function fetchReelViews(mediaId: string, accessToken: string): Promise<number> {
  try {
    const res = await axios.get(`${GRAPH}/${mediaId}`, {
      params: {
        fields: "ig_reels_video_view_count",
        access_token: accessToken,
      },
      timeout: 10_000,
    });
    return res.data?.ig_reels_video_view_count ?? 0;
  } catch {
    return 0;
  }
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

  let synced = 0;
  let errors = 0;

  for (const item of media) {
    try {
      const postedAt = new Date(item.timestamp);
      const isFrozen = dayjs().diff(dayjs(postedAt), "day") > viewFreezeDays;
      const isReel = item.media_type === "VIDEO" || item.media_type === "REELS";

      // Fetch views for reels that aren't frozen
      let viewCount = 0;
      if (isReel && !isFrozen) {
        viewCount = await fetchReelViews(item.id, accessToken);
      }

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
          postedAt,
          viewsFrozen: isFrozen,
        },
        update: {
          caption: item.caption ?? null,
          mediaUrl: item.thumbnail_url ?? item.media_url ?? null,
          likeCount: item.like_count ?? 0,
          commentCount: item.comments_count ?? 0,
          ...(isFrozen ? { viewsFrozen: true } : { viewCount }),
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
