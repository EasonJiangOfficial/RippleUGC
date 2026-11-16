/**
 * GET /api/campaigns/[id]/stats — engagement over time for a single campaign.
 *
 * Buckets PlatformPost rows across all ConnectedAccounts assigned to the
 * campaign, excluding soft-disconnected accounts (mirrors the dashboard filter
 * so totals stay consistent post-disconnect).
 *
 * `?tz=<IANA zone>` buckets by the VIEWER's calendar day (default UTC), so the
 * deal performance card's last bucket is the viewer's today and lines up with
 * the Posts metric it buckets locally (review F1, 2026-10-22).
 *
 * The all-time `viewCount`/`likeCount`/... sums were dropped (review F7): the
 * only consumer, the deal performance card, sums the time-series instead.
 *
 * PARTNER handles (the retired boosted rail's token-less rows) are left out of
 * EVERY figure here: the deal page never shows them (page.tsx isPartnerAccount),
 * so their engagement or followers would be figures for accounts the page says
 * are not there (review F2, 2026-10-22).
 *
 * Tracking-only handles (PUBLIC_HANDLE, added by username) ARE counted: the
 * deal page shows them. One clip can then sit on two of the deal's rows, the
 * handle row and the student's login row for the same account, so the extra
 * copy is dropped (`dropCrossRailCopies`, the helper the daily target uses)
 * from the post count and the chart. Owner ruling D10, 2026-11-03.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { countSyncedPosts } from "@/lib/connected-account/synced-post-counts";
import {
  PARTNER_PROVIDER,
  isPublicHandleAccount,
} from "@/lib/connected-account/rails";
import { dropCrossRailCopies } from "@/lib/finances/cross-rail-dedupe";

type Params = { params: Promise<{ id: string }> };

/** The deal's own accounts: connected, and not a PARTNER handle. */
const ownAccounts = (campaignId: string) => ({
  campaignId,
  disconnectedAt: null,
  provider: { not: PARTNER_PROVIDER },
});

interface CrossRailCopies {
  /** PlatformPost ids that are a second copy of a clip already counted. */
  dropped: string[];
  /** Kept copies with no group of their own that take a dropped copy's group. */
  adoptedRowIds: string[];
  adoptedGroupIds: string[];
}

/**
 * The extra copies of one clip across this deal's accounts. Only a platform
 * holding a tracking-only handle row AND another account can have one, so the
 * ordinary deal skips the read entirely.
 */
async function findCrossRailCopies(
  accounts: readonly { id: string; platform: string; provider: string }[],
): Promise<CrossRailCopies> {
  const none: CrossRailCopies = { dropped: [], adoptedRowIds: [], adoptedGroupIds: [] };
  const onPlatform = (p: string) => accounts.filter((a) => a.platform === p);
  const ids = [...new Set(accounts.filter(isPublicHandleAccount).map((a) => a.platform))]
    .filter((p) => onPlatform(p).length > 1)
    .flatMap((p) => onPlatform(p).map((a) => a.id));
  if (ids.length === 0) return none;

  const rows = await prisma.platformPost.findMany({
    where: { connectedAccountId: { in: ids } },
    select: {
      id: true,
      platform: true,
      connectedAccountId: true,
      permalinkUrl: true,
      viewCount: true,
      excludeFromEarnings: true,
      markedIrrelevantAt: true,
      manualEarningsOverride: true,
      paymentPerVideoSnapshot: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  const kept = dropCrossRailCopies(rows);
  if (kept === rows) return none;
  const keptIds = new Set(kept.map((r) => r.id));
  const hadGroup = new Set(rows.filter((r) => r.unifiedVideoLink).map((r) => r.id));
  const adopted = kept.filter((r) => r.unifiedVideoLink && !hadGroup.has(r.id));
  return {
    dropped: rows.filter((r) => !keptIds.has(r.id)).map((r) => r.id),
    adoptedRowIds: adopted.map((r) => r.id),
    adoptedGroupIds: adopted.map((r) => r.unifiedVideoLink!.unifiedVideoId),
  };
}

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
    /** Synced PlatformPost rows for this account (all time). 0 = not synced
     *  yet, so the card can say "first sync" per platform, not show 0. */
    syncedPostCount: number;
  }>;
}

// Parse the ?range= query string into 7 / 30 / 90 (default 30). Anything
// else is treated as the default — input is user-controlled.
function parseRange(req: NextRequest): 7 | 30 | 90 {
  const raw = req.nextUrl.searchParams.get("range");
  if (raw === "7" || raw === "90") return Number(raw) as 7 | 90;
  return 30;
}

// ?tz= is user-controlled and goes into SQL as a bound parameter. Only IANA
// names ("America/Los_Angeles", "Etc/GMT+5") pass: a bare offset like
// "+05:00" is valid to Intl but Postgres reads its sign POSIX-inverted.
function parseTimeZone(req: NextRequest): string {
  const raw = req.nextUrl.searchParams.get("tz");
  if (!raw || raw.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/.test(raw)) {
    return "UTC";
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: raw });
    return raw;
  } catch {
    return "UTC";
  }
}

/** "YYYY-MM-DD" of `d` on the calendar of `timeZone`. */
function dayKeyIn(d: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

// Build a zero-filled date map for the last N days (in `timeZone`) so the
// chart x-axis stays continuous even on sparse data. Keys are "YYYY-MM-DD".
// Day arithmetic runs on the date-only key, so a DST change cannot skip or
// repeat a day.
function buildDateBuckets(
  rangeDays: number,
  timeZone: string,
): Map<string, DayMetrics & { byPlatform: Record<string, DayMetrics> }> {
  const buckets = new Map<string, DayMetrics & { byPlatform: Record<string, DayMetrics> }>();
  const today = new Date(`${dayKeyIn(new Date(), timeZone)}T00:00:00.000Z`);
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
  const timeZone = parseTimeZone(req);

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

  const buckets = buildDateBuckets(rangeDays, timeZone);
  // The first bucket's local midnight is at the earliest 14h before that
  // day's UTC midnight (UTC+14). Rows between this coarse bound and the real
  // local midnight land on a day key before the first bucket and are skipped.
  const since = new Date(`${buckets.keys().next().value}T00:00:00.000Z`);
  since.setUTCHours(since.getUTCHours() - 14);

  // The roster first: which platforms hold a tracking-only handle decides
  // whether a clip can have a second copy to drop below.
  const accounts = await prisma.connectedAccount.findMany({
    where: ownAccounts(id),
    select: {
      id: true,
      platform: true,
      username: true,
      provider: true,
      profilePictureUrl: true,
      followersCount: true,
      mediaCount: true,
    },
    orderBy: { createdAt: "asc" },
  });
  // POST_FOR_ME accounts don't have mediaCount populated by PFM (it's not in
  // the SocialAccountDto), so fall back to counting synced PlatformPost rows,
  // for THESE accounts only (see countSyncedPosts).
  const [copies, postCounts] = await Promise.all([
    findCrossRailCopies(accounts),
    countSyncedPosts(accounts.map((a) => a.id)),
  ]);
  const linkedToDeal = {
    links: {
      some: {
        platformPost: {
          connectedAccount: ownAccounts(id),
          ...(copies.dropped.length > 0 ? { id: { notIn: copies.dropped } } : {}),
        },
      },
    },
  };
  const notCountedAlone = [...copies.dropped, ...copies.adoptedRowIds];

  const [unifiedCount, unmatchedCount, timeseriesRows] = await Promise.all([
    // postCount however must dedupe: UnifiedVideo groups count as 1
    // regardless of how many platforms they posted to. Mirrors the
    // dashboard's pattern (app/api/dashboard/route.ts:169-180). A dropped
    // rail copy's group still counts through the copy that adopted it.
    prisma.unifiedVideo.count({
      where: {
        userId: userId!,
        ...(copies.adoptedGroupIds.length > 0
          ? { OR: [linkedToDeal, { id: { in: copies.adoptedGroupIds } }] }
          : linkedToDeal),
      },
    }),
    prisma.platformPost.count({
      where: {
        connectedAccount: ownAccounts(id),
        unifiedVideoLink: null,
        ...(notCountedAlone.length > 0 ? { id: { notIn: notCountedAlone } } : {}),
      },
    }),
    // ── WHY THIS IS BUCKETED IN SQL AND NOT PULLED ROW-BY-ROW (2026-08-02) ──
    //
    // This used to be `findMany({ …, take: 1000 })` with NO orderBy, bucketed
    // in JS. Its Promise.all sibling was then an UNCAPPED `aggregate` over the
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
    // prisma/migrations/.../baseline). `AT TIME ZONE 'UTC'` pins it to a
    // timestamptz WITHOUT reading the session zone, and `AT TIME ZONE tz`
    // turns that into the viewer's wall clock. With tz = 'UTC' the key is
    // exactly the old `postedAt.toISOString().slice(0,10)`. `::timestamp` on
    // the bound ISO string keeps the WHERE in the column's tz-free domain.
    // Engagement is summed across ALL PlatformPost rows: a video posted to IG
    // (1k views) AND TikTok (500 views) is 1.5k, not collapsed.
    prisma.$queryRaw<TimeseriesSqlRow[]>`
      SELECT to_char((pp."postedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}::text, 'YYYY-MM-DD') AS day,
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
        AND ca."provider" <> ${PARTNER_PROVIDER}
        AND pp."postedAt" >= ${since.toISOString()}::timestamp
        ${copies.dropped.length > 0 ? Prisma.sql`AND pp."id" <> ALL(${copies.dropped})` : Prisma.empty}
      GROUP BY 1, 2
    `,
  ]);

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
      mediaCount: a.mediaCount ?? postCounts.get(a.id) ?? 0,
      syncedPostCount: postCounts.get(a.id) ?? 0,
    })),
  };

  return NextResponse.json(response);
}
