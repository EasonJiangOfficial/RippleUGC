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
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  dedupePlatformPosts,
  platformPostKey,
} from "@/lib/platform-post-identity";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { metricReported } from "@/lib/platform-metric-support";
import { orgCanonicalAccountWhere } from "@/lib/brand/member-visibility";
import {
  groupSameVideo,
  postedInWindow,
  type SameVideoGroup,
  type SameVideoInputRow,
} from "@/lib/org/video-group";
import type {
  ContentData,
  DashboardPlatform,
  TopVideo,
  TopVideosPage,
  TopVideosRange,
  TopVideosSort,
  CreatorVideosSort,
  PlatformViewsSlice,
  PlatformVideosSlice,
  ViewDistributionBucket,
} from "@/lib/community/dashboard-types";

// ───────────────────────────── shared helpers ─────────────────────────────

/** All four platform discriminators, in donut/legend display order. */
const PLATFORMS: readonly DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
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
  { label: "1-100", min: 1, max: 100 },
  { label: "100-1K", min: 100, max: 1_000 },
  { label: "1K-10K", min: 1_000, max: 10_000 },
  { label: "10K-100K", min: 10_000, max: 100_000 },
  { label: "100K-1M", min: 100_000, max: 1_000_000 },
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
  /** PlatformPost ROW id (DB PK) — keys the thumbnail self-heal endpoint. */
  id: string;
  platformPostId: string;
  platform: DashboardPlatform;
  mediaUrl: string | null;
  /** Canonical post URL captured at sync time (null for legacy rows). */
  permalinkUrl: string | null;
  caption: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  postedAt: Date | null;
  creatorId: string;
  /** Handle of the connected account the post went out on (no "@"). */
  username: string | null;
  /** UnifiedVideo this post belongs to (cross-platform copies share one). */
  unifiedVideoId: string | null;
  /** Set by {@link rankDedupedVideos}: every platform of the de-duped video. */
  platforms?: DashboardPlatform[];
}

/**
 * Columns every Top-Videos read selects. Shared so the initial-bake query
 * (`aggregateContent`) and the paginated query (`aggregateTopVideos`) can never
 * project a different shape and drift apart.
 */
const TOP_VIDEOS_SELECT = {
  id: true,
  platformPostId: true,
  platform: true,
  mediaUrl: true,
  permalinkUrl: true,
  caption: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
  connectedAccount: { select: { userId: true, username: true } },
  unifiedVideoLink: { select: { unifiedVideoId: true } },
} satisfies Prisma.PlatformPostSelect;

/**
 * Deterministic physical read order for EVERY Top-Videos query.
 *
 * The de-dup loop in {@link rankDedupedVideos} keeps a UnifiedVideo's
 * representative by replacing only on STRICTLY greater views, so for
 * cross-platform copies that TIE on views the *first row seen* wins. Postgres
 * may return equal-view rows in a different physical order each call, which would
 * (a) pick a different representative and (b) order page 1 differently — so the
 * INITIAL baked grid (`aggregateContent`) and the first paginated page
 * (`aggregateTopVideos`, the "Show more" endpoint) could disagree for the same
 * data. Pinning the SAME order on both paths makes the representative pick and the
 * page-1 sequence identical and reproducible. The trailing `id` (PlatformPost PK,
 * globally unique) guarantees a TOTAL order. Mirrors the ranked tie-break in
 * `rankDedupedVideos` (views desc → postedAt desc → id asc).
 */
const TOP_VIDEOS_ORDER_BY: Prisma.PlatformPostOrderByWithRelationInput[] = [
  { viewCount: "desc" },
  { postedAt: "desc" },
  { id: "asc" },
];

/**
 * The per-creator Videos card's read: {@link TOP_VIDEOS_SELECT} plus the edges
 * {@link groupSameVideo} joins copies on (the scheduled post, directly or
 * through a Facebook crosspost leg) and the posting account's UGC deal.
 */
const CREATOR_VIDEOS_SELECT = {
  ...TOP_VIDEOS_SELECT,
  connectedAccountId: true,
  connectedAccount: { select: { userId: true, username: true, campaignId: true } },
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
} satisfies Prisma.PlatformPostSelect;

type RawCreatorVideoRow = Prisma.PlatformPostGetPayload<{
  select: typeof CREATOR_VIDEOS_SELECT;
}>;

/** One per-creator row: the content row plus the grouping edges. */
type CreatorVideoRow = ContentPostRow & SameVideoInputRow;

function toCreatorVideoRow(p: RawCreatorVideoRow): CreatorVideoRow {
  return {
    ...toContentPostRow(p),
    connectedAccountId: p.connectedAccountId ?? null,
    campaignId: p.connectedAccount.campaignId ?? null,
    scheduledPostId:
      p.scheduledPostTarget?.scheduledPostId ??
      p.facebookCrosspostTarget?.scheduledPostId ??
      null,
  };
}

/** Shape of one raw PlatformPost row returned by {@link TOP_VIDEOS_SELECT}. */
type RawTopVideoRow = Prisma.PlatformPostGetPayload<{
  select: typeof TOP_VIDEOS_SELECT;
}>;

/**
 * Normalize one raw PlatformPost row into a {@link ContentPostRow} (coalescing
 * null counts to 0, flattening the relations). Shared by both Top-Videos paths so
 * the projection can't drift.
 */
function toContentPostRow(p: RawTopVideoRow): ContentPostRow {
  return {
    id: p.id,
    platformPostId: p.platformPostId,
    platform: p.platform as DashboardPlatform,
    mediaUrl: p.mediaUrl,
    permalinkUrl: p.permalinkUrl,
    caption: p.caption,
    viewCount: p.viewCount ?? 0,
    likeCount: p.likeCount ?? 0,
    commentCount: p.commentCount ?? 0,
    shareCount: p.shareCount ?? 0,
    savedCount: p.savedCount ?? 0,
    postedAt: p.postedAt,
    creatorId: p.connectedAccount.userId,
    username: p.connectedAccount.username ?? null,
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
  };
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
  // `email` is optional — the BRAND surfaces pass it (their ranked Top-Videos
  // rows show it); community callers omit it and TopVideo.creatorEmail is null.
  members: ReadonlyArray<{
    creatorId: string;
    name: string | null;
    email?: string | null;
  }>,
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
  /**
   * Optional single-CAMPAIGN scope. When set, content is sourced ONLY from
   * posts on accounts CURRENTLY attached to this exact campaign
   * (`connectedAccount.campaignId === scopeCampaignId`) — the per-campaign
   * creator-analytics slice (THIS campaign only, never the cohort's other
   * campaigns or brands). Stricter than (and combinable with) `scopeBrandId`.
   * Community/brand callers omit it and stay byte-identical.
   */
  scopeCampaignId?: string,
  /**
   * Extra `ConnectedAccount` predicate ANDed onto the account filter — the
   * creator-dashboard View-as tenant scope, exactly like
   * {@link aggregateTopVideos}'s parameter of the same name. Omitted
   * everywhere else → the query is byte-identical to before it existed.
   */
  accountWhere?: Prisma.ConnectedAccountWhereInput,
  /**
   * Optional `postedAt` window — the CREATOR dashboard's page-level range
   * selector (1d/1w/2w/1m/custom). `aggregateContent` has never been date-
   * windowed before (the platform-mix donuts + histogram were always
   * all-time by design); this is an ADDITIVE, backward-compatible filter —
   * omitted everywhere else, the query is byte-identical to before this
   * param existed. Mirrors {@link resolveRangeWindow}'s `{gte, lte}` shape.
   */
  dateWindow?: { gte?: Date; lte?: Date },
): Promise<ContentData> {
  const identityByCreator = toIdentityMap(members);
  const postedAtFilter =
    dateWindow && (dateWindow.gte || dateWindow.lte)
      ? {
          postedAt: {
            ...(dateWindow.gte ? { gte: dateWindow.gte } : {}),
            ...(dateWindow.lte ? { lte: dateWindow.lte } : {}),
          },
        }
      : {};

  const rawRows: ContentPostRow[] =
    memberIds.length === 0
      ? []
      : (
          await prisma.platformPost.findMany({
            where: {
              // SHARED canonical org lens (lib/brand/member-visibility.ts):
              // brand → this brand's campaign accounts; community → every live
              // member account, unattached ones included (an account with no
              // campaign is NOT an orphan). Built by that helper rather than
              // re-typed here so this donut/histogram/Top-Videos set can never
              // drift from the per-creator detail routes again.
              connectedAccount: {
                ...orgCanonicalAccountWhere(memberIds, scopeBrandId),
                ...(scopeCampaignId ? { campaignId: scopeCampaignId } : {}),
                ...(accountWhere ?? {}),
              },
              // BRAND lens only: "Mark Irrelevant" drops the post from the
              // brand's top-videos/donut/histogram. Community (no-scope)
              // readers deliberately keep it.
              ...(scopeBrandId ? { markedIrrelevantAt: null } : {}),
              ...postedAtFilter,
            },
            select: TOP_VIDEOS_SELECT,
            // SAME deterministic order as `aggregateTopVideos` so the INITIAL
            // baked Top-Videos grid and the first paginated "Show more" page pick
            // the same representative + order for tied-view cross-posts. See
            // {@link TOP_VIDEOS_ORDER_BY}. (Harmless for the donut/histogram —
            // those aggregate order-independently.)
            orderBy: TOP_VIDEOS_ORDER_BY,
          })
        ).map(toContentPostRow);

  // CROSS-PROVIDER DEDUPE, before anything counts. One social account
  // connected through both Outstand and Post for Me syncs the same media
  // twice and nothing above filters on provider, so the donut, the histogram
  // and the video totals would each see one post as two.
  // `rankDedupedVideos` already keyed on `post::<platformPostId>` and so was
  // already immune; this gives the rest of the bundle the SAME answer rather
  // than a second one. See lib/platform-post-identity.ts.
  const rows = dedupePlatformPosts(rawRows);

  const { platformVideos, totalVideosDeduped } = buildPlatformVideos(rows);

  return {
    topVideos: buildTopVideos(rows, identityByCreator, topN),
    platformViews: buildPlatformViews(rows),
    viewDistribution: buildViewDistribution(rows),
    platformVideos,
    totalVideosDeduped,
  };
}

/**
 * Collapse cross-platform copies of one video (sharing a UnifiedVideo) down to
 * their highest-view instance, then sort the survivors by views desc. Posts with
 * no UnifiedVideo link stay standalone (keyed by their own id). This is the de-dup
 * the "Top videos" grid needs — otherwise a video posted to TikTok + IG + YouTube
 * would occupy up to three slots and the grid would repeat the same thumbnail. It
 * mirrors the de-dup the hero/trend totals already do.
 *
 * The tie-break (equal views) is `postedAt` desc then `platformPostId` asc, so the
 * ordering is STABLE/deterministic — a requirement for correct offset pagination
 * (an unstable sort could skip or repeat a row across batches).
 */
function rankDedupedVideos(
  rows: readonly ContentPostRow[],
): ContentPostRow[] {
  const bestByVideo = new Map<string, ContentPostRow>();
  const platformsByVideo = new Map<string, Set<DashboardPlatform>>();
  // Each count is its best platform, never the sum (owner 2026-11-03).
  const maxLikes = new Map<string, number>();
  const maxComments = new Map<string, number>();
  // Shares / saves: only copies whose platform REPORTS the metric compete
  // (a YouTube 0 means "not reported", never "nobody shared it").
  const maxShares = new Map<string, number>();
  const maxSaves = new Map<string, number>();
  for (const r of rows) {
    // Un-unified posts key on the SHARED platform-post identity rather than a
    // second hand-rolled one — same rule the rest of the bundle now uses.
    const key = r.unifiedVideoId
      ? `${r.creatorId}::${r.unifiedVideoId}`
      : `post::${platformPostKey(r)}`;
    const prev = bestByVideo.get(key);
    if (!prev || r.viewCount > prev.viewCount) bestByVideo.set(key, r);
    maxLikes.set(key, Math.max(maxLikes.get(key) ?? 0, r.likeCount));
    maxComments.set(key, Math.max(maxComments.get(key) ?? 0, r.commentCount));
    if (metricReported(r.platform, "shares")) maxShares.set(key, Math.max(maxShares.get(key) ?? 0, r.shareCount));
    if (metricReported(r.platform, "saves")) maxSaves.set(key, Math.max(maxSaves.get(key) ?? 0, r.savedCount));
    const seen = platformsByVideo.get(key);
    if (seen) seen.add(r.platform);
    else platformsByVideo.set(key, new Set([r.platform]));
  }

  // Attach every platform of each video (display order) to its representative.
  const reps: ContentPostRow[] = [];
  for (const [key, rep] of bestByVideo) {
    const seen = platformsByVideo.get(key)!;
    reps.push({
      ...rep,
      likeCount: maxLikes.get(key)!,
      commentCount: maxComments.get(key)!,
      shareCount: maxShares.get(key) ?? 0,
      savedCount: maxSaves.get(key) ?? 0,
      platforms: PLATFORMS.filter((p) => seen.has(p)),
    });
  }

  return reps.sort((a, b) => {
    if (b.viewCount !== a.viewCount) return b.viewCount - a.viewCount;
    const at = a.postedAt?.getTime() ?? 0;
    const bt = b.postedAt?.getTime() ?? 0;
    if (bt !== at) return bt - at; // newer first on a view tie
    return a.platformPostId < b.platformPostId ? -1 : 1; // final stable key
  });
}

/**
 * Re-order an ALREADY-de-duped ranked list by RECENCY: representative
 * `postedAt` desc (missing dates coalesce to the epoch and sink to the
 * bottom), `platformPostId` asc on a timestamp tie so the order is TOTAL —
 * the same deterministic-order discipline as {@link TOP_VIDEOS_ORDER_BY},
 * which offset pagination ("Show more") requires to never skip/repeat a row
 * across batches.
 *
 * IMPORTANT: this runs AFTER {@link rankDedupedVideos}, so the best-views
 * representative still wins each UnifiedVideo group under EITHER sort — a
 * newer-but-lower-view cross-platform copy never displaces it, and never
 * bumps its group up the recency order (the group sorts by its
 * REPRESENTATIVE's `postedAt`). Only the ORDER of the de-duped list changes
 * between `views` and `recent`.
 */
function orderRankedByRecency(
  ranked: readonly ContentPostRow[],
): ContentPostRow[] {
  return [...ranked].sort((a, b) => {
    const at = a.postedAt?.getTime() ?? 0;
    const bt = b.postedAt?.getTime() ?? 0;
    if (bt !== at) return bt - at; // newest first
    return a.platformPostId < b.platformPostId ? -1 : 1; // final stable key
  });
}

/**
 * Metric each {@link CreatorVideosSort} ranks on. `recent` has none (a
 * constant), so it falls straight through to `postedAt` desc, then `id` asc.
 */
const CREATOR_SORT_METRIC: Record<CreatorVideosSort, (r: ContentPostRow) => number> = {
  recent: () => 0,
  views: (r) => r.viewCount,
  likes: (r) => r.likeCount,
  comments: (r) => r.commentCount,
  shares: (r) => r.shareCount,
  saves: (r) => r.savedCount,
};

/**
 * Re-order the de-duped list by a per-creator metric: metric desc, `postedAt`
 * desc, PlatformPost `id` asc — a TOTAL order, so offset pagination is stable.
 */
function orderRankedByMetric(
  ranked: readonly ContentPostRow[],
  sort: keyof typeof CREATOR_SORT_METRIC,
): ContentPostRow[] {
  const metric = CREATOR_SORT_METRIC[sort];
  return [...ranked].sort((a, b) => {
    if (metric(b) !== metric(a)) return metric(b) - metric(a);
    const at = a.postedAt?.getTime() ?? 0;
    const bt = b.postedAt?.getTime() ?? 0;
    if (bt !== at) return bt - at;
    return a.id < b.id ? -1 : 1;
  });
}

/** Per-creator identity the Top-Videos serializer resolves rows against. */
interface CreatorIdentity {
  name: string | null;
  email: string | null;
}

/** Normalize the callers' members list into the per-creator identity map. */
function toIdentityMap(
  members: ReadonlyArray<{
    creatorId: string;
    name: string | null;
    email?: string | null;
  }>,
): Map<string, CreatorIdentity> {
  return new Map(
    members.map((m) => [
      m.creatorId,
      { name: m.name, email: m.email ?? null },
    ]),
  );
}

/**
 * Serialize one de-duped row into the dashboards' client `TopVideo` shape
 * (no shares / saves / platforms keys: that payload is pinned unchanged).
 */
function toTopVideo(
  r: ContentPostRow,
  identityByCreator: ReadonlyMap<string, CreatorIdentity>,
): TopVideo {
  const identity = identityByCreator.get(r.creatorId);
  return {
    postId: r.id,
    platformPostId: r.platformPostId,
    platform: r.platform,
    // Self-healing: the byte-forward proxy can't re-sign an EXPIRED IG/TikTok
    // mediaUrl (it 410s → broken icon). /api/thumbnail re-fetches a fresh one.
    thumbnailUrl: selfHealingThumbUrl(r.id, "PLATFORM_POST", r.mediaUrl),
    permalinkUrl: r.permalinkUrl,
    caption: r.caption,
    views: r.viewCount,
    likes: r.likeCount,
    comments: r.commentCount,
    creatorId: r.creatorId,
    creatorName: identity?.name ?? null,
    username: r.username,
    creatorEmail: identity?.email ?? null,
    postedAt: (r.postedAt ?? new Date(0)).toISOString(),
  };
}

/**
 * Serialize one VIDEO for the per-creator Videos card: the representative
 * copy's identity (row id, link, thumbnail, caption, handle) carrying the
 * video's BEST-platform figures (max per count over the platforms it went out
 * on, never a sum), every platform, and the date it was first posted.
 */
function toCreatorTopVideo(
  g: SameVideoGroup<CreatorVideoRow>,
  identityByCreator: ReadonlyMap<string, CreatorIdentity>,
): TopVideo {
  return {
    ...toTopVideo(g.representative, identityByCreator),
    views: g.totals.views,
    likes: g.totals.likes,
    comments: g.totals.comments,
    shares: g.totals.shares,
    saves: g.totals.saves,
    platforms: PLATFORMS.filter((p) => g.platforms.includes(p)),
    postedAt: (g.firstPostedAt ?? new Date(0)).toISOString(),
  };
}

/** The best-platform figure each per-creator sort ranks on; an unreported metric sorts last. */
function creatorSortValue(g: SameVideoGroup<CreatorVideoRow>, sort: CreatorVideosSort): number {
  switch (sort) {
    case "recent":
      return 0;
    case "views":
      return g.totals.views;
    case "likes":
      return g.totals.likes;
    case "comments":
      return g.totals.comments;
    case "shares":
      return g.totals.shares ?? -1;
    case "saves":
      return g.totals.saves ?? -1;
  }
}

/**
 * Per-creator order: the sort's figure desc, then first-posted desc, then the
 * representative's row id asc. A TOTAL order, so offset paging never repeats
 * or skips a tile. "Newest" (`recent`) is the first-posted date alone.
 */
function orderCreatorVideos(
  groups: readonly SameVideoGroup<CreatorVideoRow>[],
  sort: CreatorVideosSort,
): SameVideoGroup<CreatorVideoRow>[] {
  return [...groups].sort((a, b) => {
    const d = creatorSortValue(b, sort) - creatorSortValue(a, sort);
    if (d !== 0) return d;
    const t = (b.firstPostedAt?.getTime() ?? 0) - (a.firstPostedAt?.getTime() ?? 0);
    if (t !== 0) return t;
    const ai = a.representative.id;
    const bi = b.representative.id;
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
}

/**
 * (13) Top videos by views — de-duped per UnifiedVideo, capped at `topN`.
 */
function buildTopVideos(
  rows: readonly ContentPostRow[],
  identityByCreator: ReadonlyMap<string, CreatorIdentity>,
  topN: number,
): TopVideo[] {
  return rankDedupedVideos(rows)
    .slice(0, Math.max(0, topN))
    .map((r) => toTopVideo(r, identityByCreator));
}

/**
 * Minimal row shape {@link buildPlatformViews} needs. `ContentPostRow` satisfies
 * it structurally; exported so the brand OVERVIEW aggregation
 * (lib/brand/overview.ts) can reuse the SAME platform-views rollup on its own
 * lighter select instead of reimplementing the split.
 */
export interface PlatformViewsInputRow {
  platform: DashboardPlatform;
  viewCount: number;
}

/**
 * Minimal row shape {@link buildPlatformVideos} needs. Exported for the same
 * brand-overview reuse as {@link PlatformViewsInputRow}.
 */
export interface PlatformVideosInputRow {
  platform: DashboardPlatform;
  unifiedVideoId: string | null;
}

/** (14) Sum views + count videos per platform; every platform slice present. */
export function buildPlatformViews(
  rows: readonly PlatformViewsInputRow[],
): PlatformViewsSlice[] {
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
export function buildPlatformVideos(rows: readonly PlatformVideosInputRow[]): {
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

// ───────────────────── TOP VIDEOS · range + pagination ─────────────────────

/** Max de-duped videos returnable in one "Show more" batch (DoS / payload cap). */
export const TOP_VIDEOS_MAX_LIMIT = 48;
/** Default batch size when the caller doesn't specify a `limit` — the
 * dashboards' initial page (owner 2026-07-21: "keep them at like five"). */
export const TOP_VIDEOS_DEFAULT_LIMIT = 5;

import { zonedClock, zonedDayWindow } from "@/lib/targets/daily-target";
import { lastLocalDays } from "@/lib/org/daily-target-calendar";

/**
 * A custom-range bound (`YYYY-MM-DD` or a full ISO datetime) as a Date, or
 * null when it is missing, unparseable, or names a day the calendar does not
 * have. `Date.parse("2026-02-30")` silently rolls into March 2; this refuses it.
 */
export function parseRangeBound(value: string | null | undefined): Date | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (ymd) {
    const [y, m, d] = ymd.slice(1).map(Number);
    const real = new Date(Date.UTC(y, m - 1, d));
    if (real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return null;
  }
  return new Date(ms);
}

/**
 * Resolve a {@link TopVideosRange} to an inclusive-start `postedAt` window.
 *
 * - With `timeZone`, ranges use whole local days, today included (1 / 7 / 30).
 * - Otherwise `day`/`week`/`month` keep trailing windows (last 24h / 7d / 30d).
 * - `all` returns `null` (no `postedAt` filter — every post in scope).
 * - `custom` uses the explicit `start`/`end` (end is treated as end-of-its-day so a
 *   single-day custom pick `2026-01-05 → 2026-01-05` includes all of Jan 5). Invalid
 *   or missing custom bounds (an impossible day like `2026-02-30` included, see
 *   {@link parseRangeBound}) leave that side open rather than throwing.
 *
 * Boundaries are inclusive `[gte, lte]` against `postedAt`; the caller passes the
 * resolved `gte`/`lte` straight into the prisma `where`.
 */
export function resolveRangeWindow(
  range: TopVideosRange,
  opts: { start?: string | null; end?: string | null; now?: Date; timeZone?: string } = {},
): { gte?: Date; lte?: Date } {
  const now = opts.now ?? new Date();
  const DAY_MS = 24 * 60 * 60 * 1000;

  if (opts.timeZone) {
    const timeZone = opts.timeZone;
    if (range === "all") return {};
    if (range === "custom") {
      const localDay = (value?: string | null): string | undefined => {
        const at = parseRangeBound(value);
        if (!at) return undefined;
        return /^\d{4}-\d{2}-\d{2}$/.test(value!) ? value! : zonedClock(at, timeZone).day;
      };
      const start = localDay(opts.start);
      const end = localDay(opts.end);
      return {
        gte: start ? zonedDayWindow(start, timeZone).start : undefined,
        lte: end ? new Date(zonedDayWindow(end, timeZone).end.getTime() - 1) : undefined,
      };
    }
    const today = zonedClock(now, timeZone).day;
    const count = range === "day" ? 1 : range === "week" ? 7 : 30;
    return {
      gte: zonedDayWindow(lastLocalDays(today, count)[0], timeZone).start,
      lte: new Date(zonedDayWindow(today, timeZone).end.getTime() - 1),
    };
  }

  switch (range) {
    case "day":
      return { gte: new Date(now.getTime() - DAY_MS) };
    case "week":
      return { gte: new Date(now.getTime() - 7 * DAY_MS) };
    case "month":
      return { gte: new Date(now.getTime() - 30 * DAY_MS) };
    case "all":
      return {};
    case "custom": {
      const start = parseRangeBound(opts.start);
      const end = parseRangeBound(opts.end);
      const gte = start ?? undefined;
      // Extend an end-of-day so a custom pick is inclusive of its last day.
      const lte = end ? new Date(end.getTime() + DAY_MS - 1) : undefined;
      return { gte, lte };
    }
    default:
      return {};
  }
}

/** Inputs for {@link aggregateTopVideos}. */
export interface TopVideosQuery {
  range: TopVideosRange;
  /** ISO date (YYYY-MM-DD or full ISO) — only read when `range === "custom"`. */
  start?: string | null;
  end?: string | null;
  /** 0-based offset into the ranked, de-duped list (the "Show more" cursor). */
  offset?: number;
  /** Page size; clamped to `[1, TOP_VIDEOS_MAX_LIMIT]`. */
  limit?: number;
  /**
   * Order of the de-duped list: `views` (default — views desc, the original
   * behavior byte-identical) or `recent` (representative postedAt desc).
   * De-dup is identical under both; see {@link orderRankedByRecency}.
   * Community callers omit it and keep the views ranking.
   */
  sort?: TopVideosSort | CreatorVideosSort;
  /**
   * PER-CREATOR routes only (contract D, owner 2026-10-28: one block per
   * video). Rows are grouped into VIDEOS by {@link groupSameVideo} over the
   * creator's whole lens, each video's counts are its best platform copy's
   * (max, never a sum), and each row also carries `shares`, `saves` and `platforms`.
   * Every sort breaks a full tie on first-posted desc, then the representative
   * row `id` asc (a total order). The dashboard routes omit it, so their order
   * and their payload keys stay byte-identical.
   */
  perCreator?: boolean;
  /** PER-CREATOR only: use calendar days in the creator's resolved zone. */
  timeZone?: string;
  /**
   * PER-CREATOR only: list a video when ANY member row is on this UGC deal.
   * A video can appear under several deals; its representative, figures and
   * order stay unchanged. Applied after grouping over the whole lens.
   */
  campaignId?: string;
  /** Injectable clock for deterministic trailing-window tests. */
  now?: Date;
}

/**
 * Paginated, range-filtered top videos for a brand (visual 13, brand variant).
 *
 * Loads the brand's PlatformPosts in the resolved `postedAt` window (brand-scoped
 * exactly like {@link aggregateContent} — `connectedAccount.campaign.brandId ===
 * scopeBrandId`, so #244 cross-brand scoping is preserved), de-dupes cross-platform
 * copies per UnifiedVideo, ranks by views desc (stable tie-break), then returns the
 * `[offset, offset+limit)` slice plus a `nextOffset` cursor and the de-duped `total`.
 *
 * `query.sort === "recent"` re-orders the SAME de-duped list by representative
 * `postedAt` desc before slicing ({@link orderRankedByRecency}); the default
 * (`views` / omitted) keeps the original views ranking byte-identical.
 *
 * De-dup happens BEFORE the slice (in-memory) because pagination must page over
 * de-duped *videos*, not raw posts — a raw-row offset would mis-skip cross-posted
 * copies. The brand scope bounds the row set (one brand's campaign accounts), so the
 * in-memory pass is safe; mirrors the existing `buildTopVideos` approach.
 */
export async function aggregateTopVideos(
  memberIds: readonly string[],
  // `email` optional — brand callers pass it for the ranked-row layout.
  members: ReadonlyArray<{
    creatorId: string;
    name: string | null;
    email?: string | null;
  }>,
  query: TopVideosQuery,
  scopeBrandId?: string,
  /**
   * Extra `ConnectedAccount` predicate ANDed onto the account filter. The
   * CREATOR dashboard route (`/api/dashboard/top-videos`) passes the View-as
   * tenant scope here (`connectedAccountScopeWhere` — accounts admitted only
   * when their CURRENT campaign is owned by the bound org), mirroring how the
   * rest of `/api/dashboard` scopes under impersonation. Omitted everywhere
   * else → the query is byte-identical to before this parameter existed.
   * Deliberately independent of `scopeBrandId`: this predicate carries NO
   * brand lens, so marked-irrelevant posts keep counting (creator lens).
   */
  accountWhere?: Prisma.ConnectedAccountWhereInput,
  /**
   * Opt a caller into hiding brand-marked-irrelevant posts WITHOUT also
   * narrowing the account set the way `scopeBrandId` does (line above —
   * `scopeBrandId` ANDs `campaign.brandId === scopeBrandId` onto the account
   * filter, which drops unattached/personal-campaign accounts). Some brand
   * callers (e.g. the per-creator Top Videos route) intentionally pass
   * `scopeBrandId: undefined` and instead scope accounts entirely via
   * `accountWhere` (the DISPLAY lens, #244/#1178 — unattached accounts are
   * NOT orphans) while still wanting brand-marked-irrelevant posts hidden.
   * Independent of `scopeBrandId`: either one alone is enough to apply the
   * `markedIrrelevantAt: null` filter below. Omitted everywhere except that
   * one caller → byte-identical to before this parameter existed.
   */
  hideMarkedIrrelevant?: boolean,
): Promise<TopVideosPage> {
  const range = query.range;
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const limit = Math.min(
    TOP_VIDEOS_MAX_LIMIT,
    Math.max(1, Math.floor(query.limit ?? TOP_VIDEOS_DEFAULT_LIMIT)),
  );

  if (memberIds.length === 0) {
    return { videos: [], nextOffset: null, total: 0, range };
  }

  const identityByCreator = toIdentityMap(members);

  const window = resolveRangeWindow(range, {
    start: query.start,
    end: query.end,
    now: query.now,
  });

  if (query.perCreator) {
    // Group the whole lens before applying deal and date filters, so all
    // copies still contribute their best-platform figures and deal membership.
    const creatorWindow = query.timeZone
      ? resolveRangeWindow(range, { start: query.start, end: query.end, now: query.now, timeZone: query.timeZone })
      : window;
    const raw = await prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: [...memberIds] },
          disconnectedAt: null,
          ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
          ...(accountWhere ?? {}),
        },
        ...(scopeBrandId || hideMarkedIrrelevant ? { markedIrrelevantAt: null } : {}),
      },
      select: CREATOR_VIDEOS_SELECT,
      orderBy: TOP_VIDEOS_ORDER_BY,
    });
    const deal = query.campaignId?.trim() || null;
    // No `dedupePlatformPosts` first: `groupSameVideo` already counts one
    // platform post fetched by two providers as ONE clip (max, never sum),
    // and dropping the duplicate row up front would also drop its edges (the
    // scheduled post may sit on the lower-viewed copy).
    const rows = raw.map(toCreatorVideoRow);
    const dealMemberIds = new Set(rows.filter((r) => r.campaignId === deal).map((r) => r.id));
    // Known gaps against the identity block's "N videos in 7d" and the
    // calendar cells, by design (do not close them here):
    //  - this card lists every media type; the calendar counts video rows only;
    //  - the calendar also counts published Ripple posts not synced yet;
    //  - `groupSameVideo` and the calendar's `listDoneVideos` group copies by
    //    different twin rules (clip keys, rail copies, Ripple-post unions), so a
    //    pair can be one video here and two there, or the reverse;
    //  - the brand lens hides marked-irrelevant posts here; the calendar does not;
    //  - for one clip on two rails, this card's representative is the most-viewed
    //    copy (`groupSameVideo`), while the calendar keeps the copy
    //    `dropCrossRailCopies` ranks first (a decision, then a UnifiedVideo link,
    //    then a rate snapshot, then views), so the two can date it differently.
    const groups = groupSameVideo(rows).filter((g) => {
      if (deal && !g.memberIds.some((id) => dealMemberIds.has(id))) return false;
      if (!query.timeZone) return postedInWindow(g, creatorWindow);
      if (!creatorWindow.gte && !creatorWindow.lte) return true;
      const at = g.representative.postedAt;
      return at !== null &&
        (!creatorWindow.gte || at >= creatorWindow.gte) &&
        (!creatorWindow.lte || at <= creatorWindow.lte);
    });
    const ordered = orderCreatorVideos(groups, query.sort ?? "views");
    const slice = ordered.slice(offset, offset + limit);
    return {
      videos: slice.map((g) => toCreatorTopVideo(g, identityByCreator)),
      nextOffset: offset + slice.length < ordered.length ? offset + slice.length : null,
      total: ordered.length,
      range,
    };
  }
  const postedAtFilter =
    window.gte || window.lte
      ? {
          postedAt: {
            ...(window.gte ? { gte: window.gte } : {}),
            ...(window.lte ? { lte: window.lte } : {}),
          },
        }
      : {};

  const rawRows: ContentPostRow[] = (
    await prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: [...memberIds] },
          disconnectedAt: null,
          ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
          ...(accountWhere ?? {}),
        },
        ...postedAtFilter,
        // BRAND lens only: a marked-irrelevant post never ranks in the
        // brand's paginated Top Videos. No-scope readers keep it. Either
        // `scopeBrandId` (account-narrowing brand callers) OR the
        // independent `hideMarkedIrrelevant` opt-in (display-lens brand
        // callers, e.g. per-creator Top Videos) is enough to apply this.
        ...(scopeBrandId || hideMarkedIrrelevant
          ? { markedIrrelevantAt: null }
          : {}),
      },
      select: TOP_VIDEOS_SELECT,
      // SAME deterministic order as the initial-bake query in `aggregateContent`
      // (shared {@link TOP_VIDEOS_ORDER_BY}) so the first paginated page matches
      // the baked grid byte-for-byte, and so offset pagination can't skip/repeat
      // tied-view videos across "Show more" boundaries.
      orderBy: TOP_VIDEOS_ORDER_BY,
    })
  ).map(toContentPostRow);

  // Same cross-provider dedupe as the initial bake above, so the paginated
  // page and the baked grid keep reading the same row set.
  const rows = dedupePlatformPosts(rawRows);

  const ranked = rankDedupedVideos(rows);
  // `recent` re-orders the SAME de-duped list (representative pick untouched);
  // both orders are total/deterministic, so the offset cursor stays stable.
  const sort = query.sort ?? "views";
  const ordered =
    sort !== "recent" && sort !== "views"
      ? orderRankedByMetric(ranked, sort)
      : sort === "recent"
        ? orderRankedByRecency(ranked)
        : ranked;
  const total = ordered.length;
  const slice = ordered.slice(offset, offset + limit);
  const nextOffset = offset + slice.length < total ? offset + slice.length : null;

  return {
    videos: slice.map((r) => toTopVideo(r, identityByCreator)),
    nextOffset,
    total,
    range,
  };
}
