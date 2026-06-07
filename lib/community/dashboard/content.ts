/**
 * Community-LEADER dashboard — CONTENT / PLATFORM aggregations (visuals 13–15)
 * plus the period-over-period HERO KPI deltas (visual 16).
 *
 * Server-only: imports `prisma` + `toNum` and the pay-snapshot columns, so this
 * file must NEVER be pulled into the member-facing path or a client bundle.
 * Client chart components import the *types* from
 * `@/lib/community/dashboard-types`, never this module.
 *
 * Every aggregation groups by member `userId` across ALL their connected
 * accounts (community is a layer above brands — never a single campaignId),
 * sources views/videos from `PlatformPost` (all synced content, not just
 * Ripple-posted ScheduledPost), and coalesces null views/likes/comments/
 * earnings to 0. See docs/plans/community-dashboard.md.
 *
 * Visuals owned here:
 *  - (13) Top videos     — PlatformPost ordered by viewCount desc, proxied
 *                          thumbnail + caption + platform + views + creator.
 *  - (14) Platform donut — sum PlatformPost.viewCount (+ video count) by platform.
 *  - (15) View histogram — fixed log-ish buckets of PlatformPost.viewCount.
 *  - (16) Hero KPI deltas — trailing 30d vs prior 30d on members/videos/views/
 *                          earnings (leader-only earnings). Lives here per task.
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { proxiedThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import type {
  ContentData,
  DashboardPlatform,
  TopVideo,
  PlatformViewsSlice,
  ViewDistributionBucket,
  HeroKpis,
  KpiDelta,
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

/** UTC midnight `daysAgo` days before today (today = 0), for window bounds. */
function utcDayStart(daysAgo: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d;
}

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

  return {
    topVideos: buildTopVideos(rows, nameByCreator, topN),
    platformViews: buildPlatformViews(rows),
    viewDistribution: buildViewDistribution(rows),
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

// ─────────────────────── HERO KPI deltas (visual 16) ───────────────────────

/** A locked-in view-bonus tier from a PlatformPost pay snapshot. */
interface ViewBonusTier {
  views: number;
  bonus: number;
}

/**
 * Parse a JSON view-bonus snapshot into a typed tier list (defensive).
 * Mirrors `aggregate.ts::parseViewBonuses` (not exported there) so the windowed
 * earnings delta pays each video at the exact rate the all-time earnings path
 * does — kept local to avoid a cross-lane import collision.
 */
function parseViewBonuses(raw: unknown): ViewBonusTier[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is { views: number; bonus: number } =>
        !!t &&
        typeof (t as { views?: unknown }).views === "number" &&
        typeof (t as { bonus?: unknown }).bonus === "number",
    )
    .map((t) => ({ views: t.views, bonus: t.bonus }));
}

/**
 * Pay one video at its locked-in snapshot rate. Mirrors
 * `aggregate.ts::payForVideo`: base pay (gated by a min-views floor) plus the
 * highest matching view-bonus tier (ADD stacks on base, otherwise MAX).
 */
function payForVideo(
  views: number,
  paymentPerVideo: number,
  basePayMinViews: number,
  viewBonuses: ViewBonusTier[],
  viewBonusMode: string,
): number {
  const basePay =
    basePayMinViews > 0 && views < basePayMinViews ? 0 : paymentPerVideo;
  let bonus = 0;
  if (views > 0 && viewBonuses.length > 0) {
    const sorted = [...viewBonuses].sort((a, b) => a.views - b.views);
    for (const tier of sorted) if (views >= tier.views) bonus = tier.bonus;
  }
  return bonus > 0
    ? viewBonusMode === "ADD"
      ? basePay + bonus
      : Math.max(basePay, bonus)
    : basePay;
}

/**
 * Build one {@link KpiDelta} from a trailing-period total and the prior period's
 * total. `deltaPct` is null when `previous` is 0 (treated as "new", avoids
 * divide-by-zero). `direction` is `flat` when current === previous.
 */
function makeDelta(current: number, previous: number): KpiDelta {
  const deltaPct =
    previous === 0 ? null : Math.round(((current - previous) / previous) * 100);
  const direction: KpiDelta["direction"] =
    current > previous ? "up" : current < previous ? "down" : "flat";
  return { current, previous, deltaPct, direction };
}

/**
 * Aggregate the four HERO KPIs with their period-over-period deltas (visual 16):
 * trailing 30d vs the prior 30d on members, videos, views, and earnings.
 *
 * - members: `BrandMembership.joinedAt` for this community — all-time total plus
 *   the count joined in each 30d period.
 * - videos: distinct PlatformPost rows posted in each period (per-post count;
 *   the period delta is a flow, not the de-duped all-time video count).
 * - views: sum PlatformPost.viewCount by `postedAt` in each period; all-time
 *   total is the sum across every member post.
 * - earnings: pay snapshot per post by `postedAt` in each period (leader-only);
 *   all-time total sums every paid post. Cross-platform dedup is intentionally
 *   NOT applied to the periodised flow (each post's accrual lands on its own
 *   postedAt day); the all-time total mirrors the same per-post accrual.
 *
 * Money NEVER reaches the member-facing path — earnings are read-only metrics.
 * Returns a fully-zeroed shape when `memberIds` is empty.
 */
export async function aggregateHeroKpis(
  memberIds: readonly string[],
  communityId: string,
): Promise<HeroKpis> {
  const recentStart = utcDayStart(29); // trailing 30d (today + prior 29)
  const priorStart = utcDayStart(59); // the 30d before that

  const zeroDelta: KpiDelta = {
    current: 0,
    previous: 0,
    deltaPct: null,
    direction: "flat",
  };

  if (memberIds.length === 0) {
    return {
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      totalEarnings: 0,
      deltas: {
        members: zeroDelta,
        videos: zeroDelta,
        views: zeroDelta,
        earnings: zeroDelta,
      },
    };
  }

  const [memberships, posts] = await Promise.all([
    prisma.brandMembership.findMany({
      where: { brandId: communityId },
      select: { joinedAt: true },
    }),
    prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: [...memberIds] },
          disconnectedAt: null,
        },
      },
      select: {
        viewCount: true,
        postedAt: true,
        paymentPerVideoSnapshot: true,
        basePayMinViewsSnapshot: true,
        viewBonusesSnapshot: true,
        viewBonusModeSnapshot: true,
      },
    }),
  ]);

  // Members: all-time count + per-period joins.
  let totalMembers = 0;
  let membersRecent = 0;
  let membersPrior = 0;
  for (const m of memberships) {
    totalMembers += 1;
    const t = m.joinedAt;
    if (t >= recentStart) membersRecent += 1;
    else if (t >= priorStart) membersPrior += 1;
  }

  // Videos / views / earnings: all-time totals + per-period flows.
  let totalVideos = 0;
  let totalViews = 0;
  let totalEarnings = 0;
  let videosRecent = 0;
  let videosPrior = 0;
  let viewsRecent = 0;
  let viewsPrior = 0;
  let earningsRecent = 0;
  let earningsPrior = 0;

  for (const p of posts) {
    const views = p.viewCount ?? 0;
    const pay =
      p.paymentPerVideoSnapshot === null
        ? 0
        : payForVideo(
            views,
            toNum(p.paymentPerVideoSnapshot),
            p.basePayMinViewsSnapshot ?? 0,
            parseViewBonuses(p.viewBonusesSnapshot),
            p.viewBonusModeSnapshot ?? "MAX",
          );

    totalVideos += 1;
    totalViews += views;
    totalEarnings += pay;

    const t = p.postedAt;
    if (t && t >= recentStart) {
      videosRecent += 1;
      viewsRecent += views;
      earningsRecent += pay;
    } else if (t && t >= priorStart) {
      videosPrior += 1;
      viewsPrior += views;
      earningsPrior += pay;
    }
  }

  return {
    totalMembers,
    totalVideos,
    totalViews,
    totalEarnings,
    deltas: {
      members: makeDelta(membersRecent, membersPrior),
      videos: makeDelta(videosRecent, videosPrior),
      views: makeDelta(viewsRecent, viewsPrior),
      earnings: makeDelta(earningsRecent, earningsPrior),
    },
  };
}
