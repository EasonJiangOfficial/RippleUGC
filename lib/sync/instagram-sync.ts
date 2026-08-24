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

const GRAPH = "https://graph.instagram.com/v25.0";
const DEFAULT_VIEW_FREEZE_DAYS = 30;

interface IGMedia {
  id: string;
  caption?: string;
  media_type: string;
  media_url?: string;
  thumbnail_url?: string;
  // Canonical instagram.com URL of the media (IG Media node `permalink`
  // field — supported for FEED/REELS/VIDEO media, absent for Stories).
  // Stored as PlatformPost.permalinkUrl: the numeric Graph media id can
  // never be reconstructed into a working URL client-side (B3).
  permalink?: string;
  timestamp: string;
  like_count?: number;
  comments_count?: number;
  view_count?: number;
}

// loadCampaignPaySnapshot moved to lib/sync/campaign-pay-snapshot.ts so the
// Post for Me provider can use the identical logic (cross-feature P0-1).

/**
 * Fetch all media from an Instagram account (paginated).
 */
async function fetchAllMedia(igUserId: string, accessToken: string): Promise<IGMedia[]> {
  const allMedia: IGMedia[] = [];
  let url: string | null = `${GRAPH}/${igUserId}/media`;
  const params: Record<string, string> = {
    fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count,view_count",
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
 *
 * `options.viewFreezeDays` is the SITE-level window; the effective window is
 * campaign-over-site (lib/view-freeze.ts) — a campaign's own counting window
 * wins when set.
 *
 * `force` (OAuth reconnect) NO LONGER bypasses the freeze — owner ruling
 * (stack 2): once a post's counting window ends, its views stop counting,
 * PERMANENTLY, including through a disconnect + reconnect resync. `force` is
 * kept in the options type for call-site compatibility; the freeze decision
 * below deliberately ignores it (this is where the bypass used to live).
 */
export async function syncInstagramPosts(
  connectedAccountId: string,
  igUserId: string,
  accessToken: string,
  options: {
    viewFreezeDays?: number;
    force?: boolean;
  } = {},
): Promise<{ synced: number; errors: number }> {
  console.log(`[IG Sync] Starting for account ${connectedAccountId}`);
  const media = await fetchAllMedia(igUserId, accessToken);
  console.log(`[IG Sync] Fetched ${media.length} posts from Instagram`);

  // Log first 3 items to debug what fields the API actually returns
  for (const item of media.slice(0, 3)) {
    console.log(`[IG Sync] Sample media item: id=${item.id}, type=${item.media_type}, view_count=${item.view_count}, keys=${Object.keys(item).join(",")}`);
  }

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

  // Mirror each post's IG-hosted thumbnail to durable storage BEFORE the
  // upsert loop — same bounded-concurrency batch pattern as
  // lib/popular-creator-sync.ts / lib/inspiration/ingest.ts. `thumbnail_url`/
  // `media_url` are SIGNED CDN urls that expire within hours; once expired the
  // stored PlatformPost.mediaUrl renders blank on Top Videos / Latest Posts
  // grids until a viewer's page load happens to trigger heal-on-serve
  // (/api/thumbnail). Mirroring here — while the url is still fresh, straight
  // off the Graph API response — removes that window for good. Idempotent +
  // best-effort: mirrorThumbnails skips already-durable urls with no network
  // call, and falls back to the original url on any failure, so a storage
  // hiccup can never block the sync.
  const mirroredThumbnails = await mirrorThumbnails(
    media.map((item) => ({
      key: `platformpost-instagram-${item.id}`,
      url: item.thumbnail_url ?? item.media_url ?? null,
    })),
  );
  const mirroredThumbnailById = new Map<string, ThumbnailMirrorResult>(
    media.map((item, i) => [item.id, mirroredThumbnails[i]]),
  );

  let synced = 0;
  let errors = 0;

  for (const item of media) {
    try {
      const postedAt = new Date(item.timestamp);
      // Posts older than the counting window are frozen: no view refresh,
      // display and pay stop counting together. The former `!force &&`
      // bypass (OAuth reconnect) was REMOVED here (stack 2, owner ruling):
      // a frozen post stays frozen through reconnect resyncs — the freeze
      // is a pay-counting boundary, not a rate-limit throttle.
      const isFrozen = differenceInDays(new Date(), postedAt) > viewFreezeDays;
      const isReel = item.media_type === "VIDEO" || item.media_type === "REELS";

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

      const post = await prisma.platformPost.upsert({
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
          ...platformPostThumbnailFields(
            mirroredThumbnailById.get(item.id) ?? NO_THUMBNAIL_MIRROR,
          ),
          permalinkUrl: item.permalink ?? null,
          mediaType: item.media_type,
          viewCount,
          likeCount: item.like_count ?? 0,
          commentCount: item.comments_count ?? 0,
          shareCount,
          savedCount,
          postedAt,
          viewsFrozen: isFrozen,
          // viewCount above was written from this Graph fetch — stamp the
          // freshness watermark so the payments-page snapshot flow knows how
          // stale the counted views are. CREATE always ingests provider data.
          viewsSyncedAt: new Date(),
          // A post FIRST SEEN at high views is history, not a fresh milestone
          // crossing — seed the marker at its current tier (null below 5k) so
          // the congrats cron only emails FUTURE growth. CREATE only: the
          // update branch never touches the marker (markTierEmailed owns it).
          milestoneEmailedViews: highestTierReached(viewCount),
          // Snapshot pay fields ONLY on initial create — never on update.
          // Spread covers ALL snapshot columns (base pay, bonuses, CPM) so a
          // newly-added component can't silently miss one writer.
          ...paySnapshot,
        },
        update: {
          caption: item.caption ?? null,
          ...platformPostThumbnailFields(
            mirroredThumbnailById.get(item.id) ?? NO_THUMBNAIL_MIRROR,
          ),
          // Refresh ONLY when the API returned one — never null out a stored
          // permalink because a degraded payload omitted the field. This is
          // also the legacy-row backfill: pre-permalink rows heal on their
          // next sync pass (no prod backfill script needed).
          ...(item.permalink ? { permalinkUrl: item.permalink } : {}),
          likeCount: item.like_count ?? 0,
          commentCount: item.comments_count ?? 0,
          // Skip viewCount refresh for frozen posts — the counting window
          // ended, so the stored count is final (force included; see the
          // docstring). The frozen branch writes NO viewCount, so it must NOT
          // stamp viewsSyncedAt; the non-frozen branch just fetched views, so it does.
          ...(isFrozen
            ? { viewsFrozen: true }
            : { viewCount, viewsFrozen: false, viewsSyncedAt: new Date() }),
          // shareCount and savedCount are populated by a separate
          // insights-fetch path (planned), not by the cheap listing
          // sync. Don't overwrite existing values with 0 here.
        },
      });
      // View-history heartbeat — same operation that just wrote viewCount
      // (create OR update branch, frozen or not; dedupe collapses a frozen
      // pass's unchanged value to at most a ~daily heartbeat).
      await appendViewSnapshot(post.id, {
        views: post.viewCount,
        likes: post.likeCount,
        comments: post.commentCount,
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
 * Refresh view counts for reel/video posts. The freeze (posts older than the
 * campaign-over-site counting window — lib/view-freeze.ts) ALWAYS applies:
 * the former `force=true` bypass (OAuth reconnect) was removed (stack 2,
 * owner ruling — a frozen post stays frozen through reconnect resyncs).
 * `force` now only widens the CANDIDATE set to already-frozen rows so they
 * are re-evaluated against the current window (e.g. a widened campaign
 * window legitimately un-freezes them); rows beyond the window stay frozen.
 */
export async function refreshInstagramViews(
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
      platform: "INSTAGRAM",
      mediaType: { in: ["VIDEO", "REELS"] },
      ...(force ? {} : { viewsFrozen: false }),
    },
    select: { id: true, platformPostId: true, postedAt: true },
  });

  console.log(`[IG Refresh] Refreshing views for ${posts.length} posts (force=${force})`);
  let updated = 0;

  for (const post of posts) {
    // Posts older than the counting window freeze — force included (the
    // former `!force &&` bypass was removed; stack 2 owner ruling).
    if (differenceInDays(new Date(), post.postedAt) > viewFreezeDays) {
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
