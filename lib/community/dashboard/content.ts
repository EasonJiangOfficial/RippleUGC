/**
 * Community-LEADER dashboard — CONTENT / PLATFORM aggregations (visuals 13–15).
 *
 * Server-only: imports `prisma` + the PlatformPost columns, so this file must
 * NEVER be pulled into the member-facing path or a client bundle. Client chart
 * components import the *types* from `@/lib/community/dashboard-types`, never
 * this module. (The hero KPIs — visual 16 — live in `./trends.ts`, the single
 * source of truth; this module no longer carries a duplicate aggregator.)
 *
 * Every aggregation groups by member `userId` across ALL their connected
 * accounts (community is a layer above brands — never a single campaignId),
 * sources views/videos from `PlatformPost` (all synced content, not just
 * Ripple-posted ScheduledPost), and coalesces null views/likes/comments to 0.
 * See docs/plans/community-dashboard.md.
 *
 * Visuals owned here:
 *  - (13) Top videos     — PlatformPost ordered by viewCount desc, proxied
 *                          thumbnail + caption + platform + views + creator.
 *  - (14) Platform donut — sum PlatformPost.viewCount (+ video count) by platform.
 *  - (15) View histogram — fixed log-ish buckets of PlatformPost.viewCount.
 */
import { prisma } from "@/lib/prisma";
import { proxiedThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import type {
  ContentData,
  DashboardPlatform,
  TopVideo,
  PlatformViewsSlice,
  PlatformVideosSlice,
  ViewDistributionBucket,
} from "@/lib/community/dashboard-types";

// ───────────────────────────── shared helpers ─────────────────────────────

/** All three platform discriminators, in donut/legend display order. */
const PLATFORMS: readonly DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
] as const;

/**
 * Fixed, log-ish histogram buckets for the view-distribution visual (15).
 * `min` is inclusive, `max` is exclusive; the final bucket is open-ended
 * (`max: null`). Mirrors the bucket bounds documented on
 * {@link ViewDistributionBucket}.
 */
const VIEW_BUCKETS: ReadonlyArray<{
  label: string;
  min: number;
  max: number | null;
}> = [
  { label: "0", min: 0, max: 1 },
  { label: "1–100", min: 1, max: 100 },
  { label: "100–1K", min: 100, max: 1_000 },
  { label: "1K–10K", min: 1_000, max: 10_000 },
  { label: "10K–100K", min: 10_000, max: 100_000 },
  { label: "100K–1M", min: 100_000, max: 1_000_000 },
  { label: "1M+", min: 1_000_000, max: null },
];

/** Round a fraction to a whole percent in [0, 100]; 0 when `total` is 0. */
function pctOf(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 100);
}

// ─────────────────────── CONTENT aggregations (13–15) ──────────────────────

/**
 * One PlatformPost row shape the content visuals need. A single query feeds all
 * three so we never re-scan the table per visual.
 */
interface ContentPostRow {
  platformPostId: string;
  platform: DashboardPlatform;
  mediaUrl: string | null;
  caption: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  creatorId: string;
  /** UnifiedVideo this post belongs to (cross-platform copies share one). */
  unifiedVideoId: string | null;
}

/**
 * Build the content/platform bundle (visuals 13–15) for the community leader.
 *
 * - topVideos: PlatformPost across members' connected accounts ordered by
 *   viewCount desc, capped at `topN`. `mediaUrl` is wrapped with
 *   {@link proxiedThumbUrl} (self-heal byte proxy) → `thumbnailUrl` (null →
 *   placeholder). `creatorName` is resolved from the passed-in `members` list so
 *   no extra `User` query is needed.
 * - platformViews: sum viewCount + count rows by platform, with each slice's
 *   `pct` of the grand total (0 when total is 0) for the donut legend.
 * - viewDistribution: count posts into the fixed {@link VIEW_BUCKETS}.
 *
 * Coalesces null views/likes/comments to 0. Returns a fully-zeroed-but-shaped
 * bundle when `memberIds` is empty (every platform slice present at 0, every
 * histogram bucket present at 0) so the client renders empty states, not gaps.
 */
export async function aggregateContent(
  memberIds: readonly string[],
  members: ReadonlyArray<{ creatorId: string; name: string | null }>,
  topN = 12,
  /**
   * Optional BRAND scope. When set, content (top videos / platform donut / view
   * histogram) is sourced ONLY from posts on accounts attached to this brand's
   * own campaigns (`connectedAccount.campaign.brandId === scopeBrandId`), so a
   * brand never sees a shared creator's unrelated viral content from another
   * brand (or from a campaign-less account). Omit for the community dashboard
   * (ALL the member's synced content).
   */
  scopeBrandId?: string,
): Promise<ContentData> {
  const nameByCreator = new Map<string, string | null>(
    members.map((m) => [m.creatorId, m.name]),
  );

  const rows: ContentPostRow[] =
    memberIds.length === 0
      ? []
      : (
          await prisma.platformPost.findMany({
            where: {
              connectedAccount: {
                userId: { in: [...memberIds] },
                disconnectedAt: null,
                ...(scopeBrandId
                  ? { campaign: { brandId: scopeBrandId } }
                  : {}),
              },
            },
            select: {
              platformPostId: true,
              platform: true,
              mediaUrl: true,
              caption: true,
              viewCount: true,
              likeCount: true,
              commentCount: true,
              postedAt: true,
              connectedAccount: { select: { userId: true } },
              unifiedVideoLink: { select: { unifiedVideoId: true } },
            },
          })
        ).map((p) => ({
          platformPostId: p.platformPostId,
          platform: p.platform as DashboardPlatform,
          mediaUrl: p.mediaUrl,
          caption: p.caption,
          viewCount: p.viewCount ?? 0,
          likeCount: p.likeCount ?? 0,
          commentCount: p.commentCount ?? 0,
          postedAt: p.postedAt,
          creatorId: p.connectedAccount.userId,
          unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
        }));

  const { platformVideos, totalVideosDeduped } = buildPlatformVideos(rows);

  return {
    topVideos: buildTopVideos(rows, nameByCreator, topN),
    platformViews: buildPlatformViews(rows),
    viewDistribution: buildViewDistribution(rows),
    platformVideos,
    totalVideosDeduped,
  };
}

/**
 * (13) Top videos by views. Cross-platform copies of one video share a single
 * UnifiedVideo, so we first collapse each `creator::unifiedVideo` group down to
 * its highest-view instance — otherwise a video posted to TikTok + IG + YouTube
 * would occupy up to three "Top videos" slots and the grid would show the same
 * thumbnail repeatedly. Posts with no UnifiedVideo link stay standalone (keyed
 * by their own id). This mirrors the de-dup the hero/trend totals already do.
 */
function buildTopVideos(
  rows: readonly ContentPostRow[],
  nameByCreator: ReadonlyMap<string, string | null>,
  topN: number,
): TopVideo[] {
  const bestByVideo = new Map<string, ContentPostRow>();
  for (const r of rows) {
    const key = r.unifiedVideoId
      ? `${r.creatorId}::${r.unifiedVideoId}`
      : `post::${r.platformPostId}`;
    const prev = bestByVideo.get(key);
    if (!prev || r.viewCount > prev.viewCount) bestByVideo.set(key, r);
  }

  return [...bestByVideo.values()]
    .sort((a, b) => b.viewCount - a.viewCount)
    .slice(0, Math.max(0, topN))
    .map((r) => ({
      platformPostId: r.platformPostId,
      platform: r.platform,
      thumbnailUrl: proxiedThumbUrl(r.mediaUrl),
      caption: r.caption,
      views: r.viewCount,
      likes: r.likeCount,
      comments: r.commentCount,
      creatorId: r.creatorId,
      creatorName: nameByCreator.get(r.creatorId) ?? null,
      postedAt: (r.postedAt ?? new Date(0)).toISOString(),
    }));
}

/** (14) Sum views + count videos per platform; every platform slice present. */
function buildPlatformViews(rows: readonly ContentPostRow[]): PlatformViewsSlice[] {
  const views = new Map<DashboardPlatform, number>();
  const videos = new Map<DashboardPlatform, number>();
  for (const p of PLATFORMS) {
    views.set(p, 0);
    videos.set(p, 0);
  }
  let totalViews = 0;
  for (const r of rows) {
    views.set(r.platform, (views.get(r.platform) ?? 0) + r.viewCount);
    videos.set(r.platform, (videos.get(r.platform) ?? 0) + 1);
    totalViews += r.viewCount;
  }
  return PLATFORMS.map((platform) => {
    const v = views.get(platform) ?? 0;
    return {
      platform,
      views: v,
      videos: videos.get(platform) ?? 0,
      pct: pctOf(v, totalViews),
    };
  });
}

/**
 * Posted-VIDEO COUNT per platform + a de-duped combined total.
 *
 * Within a platform a UnifiedVideo is de-duped (the same video re-posted to the
 * same platform counts once); standalone (un-linked) posts each count once. The
 * COMBINED total de-dupes across platforms as well — one cross-posted UnifiedVideo
 * (IG + TikTok + YouTube) is ONE combined video, not three. `pct` is each
 * platform's share of the (non-deduped-across-platforms) per-platform sum, so the
 * legend sums to 100% per the platform-split convention used by the views donut.
 */
function buildPlatformVideos(rows: readonly ContentPostRow[]): {
  platformVideos: PlatformVideosSlice[];
  totalVideosDeduped: number;
} {
  // Per-platform de-dup: a UnifiedVideo counts once per platform; standalone posts
  // each count once. Keyed sets keep the counts idempotent across duplicate rows.
  const unifiedByPlatform = new Map<DashboardPlatform, Set<string>>();
  const standaloneByPlatform = new Map<DashboardPlatform, number>();
  for (const p of PLATFORMS) {
    unifiedByPlatform.set(p, new Set<string>());
    standaloneByPlatform.set(p, 0);
  }

  // Combined de-dup: one cross-posted UnifiedVideo is a single combined video.
  const globalUnified = new Set<string>();
  let globalStandalone = 0;

  for (const r of rows) {
    if (r.unifiedVideoId) {
      unifiedByPlatform.get(r.platform)?.add(r.unifiedVideoId);
      globalUnified.add(r.unifiedVideoId);
    } else {
      standaloneByPlatform.set(
        r.platform,
        (standaloneByPlatform.get(r.platform) ?? 0) + 1,
      );
      globalStandalone += 1;
    }
  }

  const counts = new Map<DashboardPlatform, number>();
  let perPlatformSum = 0;
  for (const p of PLATFORMS) {
    const c =
      (unifiedByPlatform.get(p)?.size ?? 0) + (standaloneByPlatform.get(p) ?? 0);
    counts.set(p, c);
    perPlatformSum += c;
  }

  const platformVideos: PlatformVideosSlice[] = PLATFORMS.map((platform) => {
    const v = counts.get(platform) ?? 0;
    return { platform, videos: v, pct: pctOf(v, perPlatformSum) };
  });

  return {
    platformVideos,
    totalVideosDeduped: globalUnified.size + globalStandalone,
  };
}

/** (15) Count posts into the fixed view buckets; every bucket present at ≥0. */
function buildViewDistribution(
  rows: readonly ContentPostRow[],
): ViewDistributionBucket[] {
  const counts = VIEW_BUCKETS.map(() => 0);
  for (const r of rows) {
    const v = r.viewCount;
    for (let i = 0; i < VIEW_BUCKETS.length; i++) {
      const b = VIEW_BUCKETS[i];
      if (v >= b.min && (b.max === null || v < b.max)) {
        counts[i] += 1;
        break;
      }
    }
  }
  return VIEW_BUCKETS.map((b, i) => ({
    label: b.label,
    min: b.min,
    max: b.max,
    count: counts[i],
  }));
}
