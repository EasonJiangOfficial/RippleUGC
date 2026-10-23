/**
 * GET /api/campaigns/[id]/stats — aggregate engagement metrics for a single campaign.
 *
 * Aggregates PlatformPost rows across all ConnectedAccounts assigned to the
 * campaign, excluding soft-disconnected accounts (mirrors the dashboard filter
 * so totals stay consistent post-disconnect). Connected accounts are returned
 * even when disconnected so the UI can render them as inactive.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

/**
 * One day-bucket as Postgres returns it. `day` is already the "YYYY-MM-DD"
 * key `buildDateBuckets` uses; the sums are `bigint` (Postgres widens
 * `SUM(int)`), so every consumer must go through `Number()`.
 */
interface TimeseriesSqlRow {
  day: string;
  /** The connected account's platform ("INSTAGRAM", "TIKTOK", ...). */
  platform?: string;
  views: bigint | number;
  likes: bigint | number;
  comments: bigint | number;
  shares: bigint | number;
  saved: bigint | number;
}

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface DayMetrics {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saved: number;
}

interface CampaignStatsResponse {
  postCount: number;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  /** Per-day engagement over the requested range (default 30d). One entry
   *  per calendar day with `date: "YYYY-MM-DD"`. Days with zero activity
   *  are included so the line chart renders a continuous x-axis. */
  timeseries: Array<
    { date: string } & DayMetrics & {
      /** The same day split by the connected account's platform. Only
       *  platforms with synced posts that day appear. The deal performance
       *  card filters and stacks by platform from this, so one fetch serves
       *  every platform filter. */
      byPlatform: Record<string, DayMetrics>;
    }
  >;
  rangeDays: 7 | 30 | 90;
  connectedAccounts: Array<{
    id: string;
    platform: Platform;
    username: string;
    profilePictureUrl: string | null;
    followersCount: number | null;
    mediaCount: number | null;
  }>;
}

// Parse the ?range= query string into 7 / 30 / 90 (default 30). Anything
// else is treated as the default — input is user-controlled.
function parseRange(req: NextRequest): 7 | 30 | 90 {
  const raw = req.nextUrl.searchParams.get("range");
  if (raw === "7" || raw === "90") return Number(raw) as 7 | 90;
  return 30;
}

// Build a zero-filled date map for the last N days so the chart x-axis
// stays continuous even on sparse data. Keys are ISO "YYYY-MM-DD".
function buildDateBuckets(
  rangeDays: number,
): Map<string, DayMetrics & { byPlatform: Record<string, DayMetrics> }> {
  const buckets = new Map<string, DayMetrics & { byPlatform: Record<string, DayMetrics> }>();
  const today = new Date();
  for (let i = rangeDays - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    const key = d.toISOString().slice(0, 10);
    buckets.set(key, { views: 0, likes: 0, comments: 0, shares: 0, saved: 0, byPlatform: {} });
  }
  return buckets;
}

export async function GET(req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;
  const rangeDays = parseRange(req);

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    // brandId/userId/masterCampaignId feed the impersonation tenant guard below.
    select: { id: true, brandId: true, userId: true, masterCampaignId: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read the aggregate engagement + connected-account roster of a campaign owned
  // by ANOTHER brand M belongs to. Admit iff the campaign's owning org === the
  // bound org (`scopeOrgId`). 404 (this route's not-owned style). No-op
  // off-impersonation → self-access is byte-identical.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const since = new Date();
  since.setUTCDate(since.getUTCDate() - (rangeDays - 1));
  since.setUTCHours(0, 0, 0, 0);

  const [aggregate, unifiedCount, unmatchedCount, accounts, timeseriesRows] = await Promise.all([
    // Engagement metrics are summed across ALL PlatformPost rows — for a
    // video posted to IG (1k views) AND TikTok (500 views), the campaign
    // total is 1.5k, not collapsed. Cross-platform reach is the metric
    // brands actually want.
    prisma.platformPost.aggregate({
      where: {
        connectedAccount: {
          campaignId: id,
          disconnectedAt: null,
        },
      },
      _sum: {
        viewCount: true,
        likeCount: true,
        commentCount: true,
        shareCount: true,
        savedCount: true,
      },
    }),
    // postCount however must dedupe: UnifiedVideo groups count as 1
    // regardless of how many platforms they posted to. Mirrors the
    // dashboard's pattern (app/api/dashboard/route.ts:169-180).
    prisma.unifiedVideo.count({
      where: {
        userId: userId!,
        links: {
          some: {
            platformPost: {
              connectedAccount: { campaignId: id, disconnectedAt: null },
            },
          },
        },
      },
    }),
    prisma.platformPost.count({
      where: {
        connectedAccount: { campaignId: id, disconnectedAt: null },
        unifiedVideoLink: null,
      },
    }),
    prisma.connectedAccount.findMany({
      where: { campaignId: id, disconnectedAt: null },
      select: {
        id: true,
        platform: true,
        username: true,
        profilePictureUrl: true,
        followersCount: true,
        mediaCount: true,
        // POST_FOR_ME accounts don't have mediaCount populated by PFM
        // (it's not in the SocialAccountDto), so fall back to counting
        // synced PlatformPost rows. _count is a single aggregated
        // query, no N+1.
        _count: { select: { platformPosts: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    // ── WHY THIS IS BUCKETED IN SQL AND NOT PULLED ROW-BY-ROW (2026-08-02) ──
    //
    // This used to be `findMany({ …, take: 1000 })` with NO orderBy, bucketed
    // in JS. Its Promise.all sibling above is an UNCAPPED `aggregate` over the
    // same accounts, so the moment a campaign crossed 1000 rows in the range
    // the chart summed an arbitrary 1000-row subset while the KPI tiles beside
    // it showed the true totals — and because nothing ordered the rows, the
    // dropped ones were not even an explainable slice: two loads of the same
    // page could render two different charts. Nothing in the response said so.
    // Worst production campaign was at 813/1000 for the 90d range and growing.
    //
    // Bucketing in SQL removes the cap instead of papering over it: the result
    // set is now one row per DAY per platform (≤ 90 × platforms), which is both
    // correct and strictly cheaper than shipping a thousand rows to bucket them
    // here. The platform split (2026-10-22) feeds the deal performance card's
    // platform filter without a second query.
    //
    // `postedAt` is `TIMESTAMP(3)` WITHOUT time zone holding UTC (see
    // prisma/migrations/.../baseline), so `to_char(pp."postedAt",'YYYY-MM-DD')`
    // reproduces the old `postedAt.toISOString().slice(0,10)` key EXACTLY —
    // no `AT TIME ZONE` conversion, which would shift buckets by the session
    // offset. `::timestamp` on the bound ISO string keeps the comparison in
    // the same (tz-free) domain as the column.
    prisma.$queryRaw<TimeseriesSqlRow[]>`
      SELECT to_char(pp."postedAt", 'YYYY-MM-DD')  AS day,
             ca."platform"::text                   AS platform,
             COALESCE(SUM(pp."viewCount"), 0)      AS views,
             COALESCE(SUM(pp."likeCount"), 0)      AS likes,
             COALESCE(SUM(pp."commentCount"), 0)   AS comments,
             COALESCE(SUM(pp."shareCount"), 0)     AS shares,
             COALESCE(SUM(pp."savedCount"), 0)     AS saved
      FROM "PlatformPost" pp
      JOIN "ConnectedAccount" ca ON ca."id" = pp."connectedAccountId"
      WHERE ca."campaignId" = ${id}
        AND ca."disconnectedAt" IS NULL
        AND pp."postedAt" >= ${since.toISOString()}::timestamp
      GROUP BY 1, 2
    `,
  ]);

  const buckets = buildDateBuckets(rangeDays);
  for (const row of timeseriesRows) {
    const bucket = buckets.get(row.day);
    if (!bucket) continue;
    // Postgres SUM(int) returns bigint — Prisma hands those back as BigInt,
    // which JSON.stringify throws on. Normalise at the boundary.
    const m: DayMetrics = {
      views: Number(row.views),
      likes: Number(row.likes),
      comments: Number(row.comments),
      shares: Number(row.shares),
      saved: Number(row.saved),
    };
    bucket.views += m.views;
    bucket.likes += m.likes;
    bucket.comments += m.comments;
    bucket.shares += m.shares;
    bucket.saved += m.saved;
    // One row per (day, platform), so a platform appears at most once a day.
    if (row.platform) bucket.byPlatform[row.platform] = m;
  }
  const timeseries = Array.from(buckets.entries()).map(([date, m]) => ({
    date,
    ...m,
  }));

  const response: CampaignStatsResponse = {
    postCount: unifiedCount + unmatchedCount,
    viewCount: aggregate._sum.viewCount ?? 0,
    likeCount: aggregate._sum.likeCount ?? 0,
    commentCount: aggregate._sum.commentCount ?? 0,
    shareCount: aggregate._sum.shareCount ?? 0,
    savedCount: aggregate._sum.savedCount ?? 0,
    timeseries,
    rangeDays,
    connectedAccounts: accounts.map((a) => ({
      id: a.id,
      platform: a.platform as Platform,
      username: a.username,
      profilePictureUrl: a.profilePictureUrl,
      followersCount: a.followersCount,
      // Fall back to PlatformPost row count when mediaCount isn't
      // populated (PFM-provider accounts don't get it from upstream).
      mediaCount: a.mediaCount ?? a._count.platformPosts,
    })),
  };

  return NextResponse.json(response);
}
