/**
 * Sync all TikTok videos for a connected account.
 *
 * - Initial sync: fetches all videos via /v2/video/list/
 * - Refresh: updates view counts for non-frozen posts
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-reference-get-video-list
 */
import axios from "axios";
import { prisma } from "@/lib/prisma";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { highestTierReached } from "@/lib/milestones/select";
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

// loadCampaignPaySnapshot moved to lib/sync/campaign-pay-snapshot.ts so the
// Post for Me provider can use the identical logic (cross-feature P0-1).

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
 *
 * `force` (OAuth reconnect) NO LONGER bypasses the freeze — owner ruling
 * (stack 2): a post beyond its campaign-over-site counting window stays
 * frozen through reconnect resyncs. The option is kept for call-site
 * compatibility; the freeze decision below deliberately ignores it (this is
 * where the bypass used to live).
 */
export async function syncTikTokPosts(
  connectedAccountId: string,
  accessToken: string,
  options: {
    viewFreezeDays?: number;
    force?: boolean;
  } = {},
): Promise<{ synced: number; errors: number }> {
  console.log(`[TT Sync] Starting for account ${connectedAccountId}`);
  const videos = await fetchAllVideos(accessToken);
  console.log(`[TT Sync] Fetched ${videos.length} videos from TikTok`);

  // Load the campaign pay rate ONCE (per-account, not per-post) for the
  // snapshot. campaignViewFreezeDays is a ride-along, NOT a snapshot column —
  // destructured off so the spread below writes only real Prisma columns.
  const { campaignViewFreezeDays, ...paySnapshot } =
    (await loadCampaignPaySnapshot(connectedAccountId)) ?? {};
  // Effective counting window (stack 2): campaign override → caller's site
  // value → 30-day default. `?? null` guards mocked/legacy snapshot shapes.
  const viewFreezeDays = resolveViewFreezeDays(
    campaignViewFreezeDays ?? null,
    options.viewFreezeDays ?? DEFAULT_VIEW_FREEZE_DAYS,
  );

  // Mirror each video's TikTok-hosted cover to durable storage BEFORE the
  // upsert loop — same bounded-concurrency batch pattern as
  // lib/popular-creator-sync.ts / lib/inspiration/ingest.ts. `cover_image_url`
  // is a SIGNED CDN url that expires within hours; once expired the stored
  // PlatformPost.mediaUrl renders blank on Top Videos / Latest Posts grids
  // until a viewer's page load happens to trigger heal-on-serve
  // (/api/thumbnail). Mirroring here — while the url is still fresh, straight
  // off the TikTok API response — removes that window for good. Idempotent +
  // best-effort: mirrorThumbnails skips already-durable urls with no network
  // call, and falls back to the original url on any failure, so a storage
  // hiccup can never block the sync.
  const mirroredThumbnails = await mirrorThumbnails(
    videos.map((video) => ({
      key: `platformpost-tiktok-${video.id}`,
      url: video.cover_image_url ?? null,
    })),
  );
  const mirroredThumbnailById = new Map<string, ThumbnailMirrorResult>(
    videos.map((video, i) => [video.id, mirroredThumbnails[i]]),
  );

  let synced = 0;
  let errors = 0;

  for (const video of videos) {
    try {
      const postedAt = new Date(video.create_time * 1000);
      // Posts older than the counting window are frozen: no view refresh,
      // display and pay stop counting together. The former `!force &&`
      // bypass (OAuth reconnect) was REMOVED here (stack 2, owner ruling):
      // a frozen post stays frozen through reconnect resyncs — the freeze
      // is a pay-counting boundary, not a rate-limit throttle.
      const isFrozen = differenceInDays(new Date(), postedAt) > viewFreezeDays;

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
          platform: "TIKTOK",
          caption: video.title ?? null,
          ...platformPostThumbnailFields(
            mirroredThumbnailById.get(video.id) ?? NO_THUMBNAIL_MIRROR,
          ),
          mediaType: "VIDEO",
          viewCount: video.view_count ?? 0,
          likeCount: video.like_count ?? 0,
          commentCount: video.comment_count ?? 0,
          shareCount: video.share_count ?? 0,
          // TikTok doesn't expose saved counts on the standard /user/posts
          // endpoint — leave as 0 (matches the schema default).
          postedAt,
          viewsFrozen: isFrozen,
          // viewCount above came from this /video/list fetch — stamp the
          // freshness watermark (CREATE always ingests provider view data).
          viewsSyncedAt: new Date(),
          // A post FIRST SEEN at high views is history, not a fresh milestone
          // crossing — seed the marker at its current tier (null below 5k) so
          // the congrats cron only emails FUTURE growth. CREATE only: the
          // update branch never touches the marker (markTierEmailed owns it).
          milestoneEmailedViews: highestTierReached(video.view_count ?? 0),
          // Snapshot pay fields ONLY on initial create — never on update.
          // Spread covers ALL snapshot columns (base pay, bonuses, CPM) so a
          // newly-added component can't silently miss one writer.
          ...paySnapshot,
        },
        update: {
          caption: video.title ?? null,
          ...platformPostThumbnailFields(
            mirroredThumbnailById.get(video.id) ?? NO_THUMBNAIL_MIRROR,
          ),
          likeCount: video.like_count ?? 0,
          commentCount: video.comment_count ?? 0,
          // Frozen branch writes NO viewCount → must NOT stamp viewsSyncedAt;
          // the non-frozen branch just fetched views, so it stamps.
          ...(isFrozen
            ? { viewsFrozen: true }
            : {
                viewCount: video.view_count ?? 0,
                shareCount: video.share_count ?? 0,
                viewsFrozen: false,
                viewsSyncedAt: new Date(),
              }),
        },
      });
      // View-history heartbeat — same operation that just wrote viewCount.
      // Uses the post-write row (create OR update branch both land here),
      // so a frozen update (no viewCount write) still snapshots the
      // unchanged stored value, which the dedupe rule collapses to at most
      // a ~daily heartbeat.
      await appendViewSnapshot(post.id, {
        views: post.viewCount,
        likes: post.likeCount,
        comments: post.commentCount,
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
 * Refresh view counts for non-frozen TikTok posts. The freeze (posts older
 * than the campaign-over-site counting window — lib/view-freeze.ts) ALWAYS
 * applies: the former `force=true` bypass was removed (stack 2, owner
 * ruling). `force` now only widens the CANDIDATE set to already-frozen rows
 * so they re-evaluate against the current window (e.g. a widened campaign
 * window legitimately un-freezes them); rows beyond the window stay frozen.
 */
export async function refreshTikTokViews(
  connectedAccountId: string,
  accessToken: string,
  options: {
    viewFreezeDays?: number;
    force?: boolean;
  } = {},
): Promise<number> {
  const viewFreezeDays = await resolveViewFreezeDaysForAccount(
    connectedAccountId,
    options.viewFreezeDays ?? DEFAULT_VIEW_FREEZE_DAYS,
  );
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

  // Mark newly-frozen posts so future refreshes skip them. Runs for force
  // too — the former `if (!force)` guard was the freeze bypass this ruling
  // removed (stack 2): a post beyond its counting window freezes, period.
  const toFreeze = posts.filter(
    (p) => differenceInDays(new Date(), p.postedAt) > viewFreezeDays,
  );
  if (toFreeze.length > 0) {
    await prisma.platformPost.updateMany({
      where: { id: { in: toFreeze.map((p) => p.id) } },
      data: { viewsFrozen: true },
    });
  }

  // Fetch views ONLY for posts still inside their counting window — the
  // former force branch fetched everything (the second half of the bypass).
  const activeIds = posts
    .filter((p) => differenceInDays(new Date(), p.postedAt) <= viewFreezeDays)
    .map((p) => p.platformPostId);

  if (activeIds.length === 0) return 0;

  const viewMap = await fetchVideoViews(activeIds, accessToken);

  let updated = 0;
  for (const post of posts) {
    const views = viewMap.get(post.platformPostId);
    if (views !== undefined && views > 0) {
      await prisma.platformPost.update({
        where: { id: post.id },
        // viewsFrozen: false — only in-window posts reach here (activeIds),
        // so a force-included previously-frozen row that is STILL inside a
        // (widened) window legitimately un-freezes; IG refresh parity.
        // viewsSyncedAt: this IS a provider reading landing — stamp the
        // freshness watermark or the row stays indistinguishable from one
        // that was never read (and renders as an em dash, PR #1483).
        data: { viewCount: views, viewsFrozen: false, viewsSyncedAt: new Date() },
      });
      await appendViewSnapshot(post.id, { views });
      updated++;
    }
  }

  return updated;
}
