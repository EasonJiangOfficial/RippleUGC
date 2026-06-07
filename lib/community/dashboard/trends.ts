/**
 * TRENDS aggregations (visuals 1–4) + the hero period-over-period KPIs
 * (visual 16) for the community-LEADER dashboard.
 *
 * Community is a LAYER ABOVE BRANDS: every series groups by member `userId`
 * across ALL their campaigns/brands (never a single `campaignId`). Views/videos
 * come from `PlatformPost` (all synced content across each member's CONNECTED
 * ACCOUNTS), NOT `ScheduledPost`. Earnings reuse the same pay-snapshot path as
 * `aggregate.ts::aggregateMemberEarnings` (pay once per de-duped UnifiedVideo,
 * on the best-performing platform), attributed to the post's `postedAt` day.
 *
 * Money is a read-only LEADER METRIC — these helpers must NEVER reach the
 * member-facing path. All Decimal pay snapshots cross the boundary via `toNum`.
 *
 * Conventions (shared with the other dashboard modules):
 *  - Accepts `memberIds` resolved once via `getCommunityMemberIds` so lanes
 *    never re-query memberships; owns its own `platformPost.findMany` for
 *    parallel-lane independence.
 *  - Buckets by UTC day; every day in the window is zero-seeded for a
 *    continuous x-axis.
 *  - Coalesces null views/earnings to 0 (totals never NaN).
 *
 * See docs/plans/community-dashboard.md.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import type {
  DashboardWindow,
  DashboardPlatform,
  ViewsByPlatformPoint,
  CadencePoint,
  EarningsPoint,
  NewMembersPoint,
  TrendsData,
  HeroKpis,
  KpiDelta,
} from "@/lib/community/dashboard-types";

// ───────────────────────────── date helpers ──────────────────────────────

/** YYYY-MM-DD (UTC) key for a date. */
function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Window length in days. */
function windowDays(window: DashboardWindow): number {
  return window === "90d" ? 90 : 30;
}

/**
 * UTC midnight `days` ago, inclusive of today (so a 30d window covers the
 * trailing 30 calendar days including the current one).
 */
function startOfWindow(days: number): Date {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

/**
 * Ordered list of every UTC day key from `start` through today (inclusive),
 * used to zero-seed each series for a continuous x-axis.
 */
function dayKeysInWindow(start: Date): string[] {
  const keys: string[] = [];
  const now = new Date();
  const cursor = new Date(start);
  while (cursor <= now) {
    keys.push(toDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

// ─────────────────────────── pay-snapshot calc ───────────────────────────
// Mirrors aggregate.ts::aggregateMemberEarnings so a leader sees the same
// accrued earnings here as in the per-member rollup. Kept local to this module
// so the four dashboard lanes never edit the same file.

interface ViewBonusTier {
  views: number;
  bonus: number;
}

/** Parse a JSON view-bonus snapshot into a typed tier list (defensive). */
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
 * Pay one video at its locked-in snapshot rate: base pay (gated by a min-views
 * floor) plus the highest matching view-bonus tier (ADD = stack on base,
 * otherwise MAX). Mirrors aggregate.ts::payForVideo.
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

// ─────────────────────────── shared PlatformPost row ──────────────────────

/**
 * Pay snapshot + identity fields needed to compute per-day earnings, plus the
 * fields the views/cadence series need. One query feeds all PlatformPost-backed
 * series in `aggregateTrends`.
 */
interface PlatformPostRow {
  viewCount: number | null;
  platform: DashboardPlatform;
  postedAt: Date | null;
  paymentPerVideoSnapshot: Prisma.Decimal | null;
  basePayMinViewsSnapshot: number | null;
  viewBonusesSnapshot: unknown;
  viewBonusModeSnapshot: string | null;
  connectedAccount: { userId: string };
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/**
 * Fetch every in-window PlatformPost across the members' connected accounts.
 * `disconnectedAt: null` mirrors `aggregateMemberViewStats` (only live accounts
 * contribute reach). `postedAt >= start` bounds the window.
 */
async function fetchWindowPosts(
  memberIds: readonly string[],
  start: Date,
): Promise<PlatformPostRow[]> {
  if (memberIds.length === 0) return [];
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: { in: [...memberIds] },
        disconnectedAt: null,
      },
      postedAt: { gte: start },
    },
    select: {
      viewCount: true,
      platform: true,
      postedAt: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  return posts as unknown as PlatformPostRow[];
}

// ───────────────────────── visual 1 — views by platform ───────────────────

/**
 * (1) Views over time stacked by platform. Buckets PlatformPost.viewCount by
 * UTC day + platform; zero-seeds every day in the window; `total` is the row
 * sum (tooltip convenience).
 */
function buildViewsByPlatform(
  posts: readonly PlatformPostRow[],
  dayKeys: readonly string[],
): ViewsByPlatformPoint[] {
  const byDay = new Map<string, ViewsByPlatformPoint>();
  for (const key of dayKeys) {
    byDay.set(key, {
      date: key,
      INSTAGRAM: 0,
      TIKTOK: 0,
      YOUTUBE: 0,
      total: 0,
    });
  }
  for (const p of posts) {
    if (!p.postedAt) continue;
    const point = byDay.get(toDateKey(p.postedAt));
    if (!point) continue;
    const views = p.viewCount ?? 0;
    point[p.platform] += views;
    point.total += views;
  }
  return dayKeys.map((key) => byDay.get(key)!);
}

// ───────────────────────── visual 2 — posting cadence ─────────────────────

/** (2) Posting cadence — PlatformPost count per UTC day (zero-seeded). */
function buildCadence(
  posts: readonly PlatformPostRow[],
  dayKeys: readonly string[],
): CadencePoint[] {
  const byDay = new Map<string, number>();
  for (const key of dayKeys) byDay.set(key, 0);
  for (const p of posts) {
    if (!p.postedAt) continue;
    const key = toDateKey(p.postedAt);
    if (byDay.has(key)) byDay.set(key, byDay.get(key)! + 1);
  }
  return dayKeys.map((key) => ({ date: key, posts: byDay.get(key) ?? 0 }));
}

// ───────────────────────── visual 3 — earnings over time ──────────────────

/**
 * (3) Earnings over time — accrued pay-snapshot earnings summed per UTC day by
 * `postedAt` (zero-seeded). Cross-platform posts (one UnifiedVideo) pay ONCE,
 * on the highest-view post in the group, attributed to that winning post's day
 * (mirrors aggregateMemberEarnings's de-dup, projected onto the timeline).
 * Leader-only.
 */
function buildEarnings(
  posts: readonly PlatformPostRow[],
  dayKeys: readonly string[],
): EarningsPoint[] {
  interface PayPoint {
    day: string;
    views: number;
    pay: number;
  }
  // Per member + unified video, keep only the best-performing post (pay once),
  // remembering which day to attribute the pay to. Standalone posts pay each.
  const bestByGroup = new Map<string, PayPoint>(); // `${userId}::${uvId}`
  const standalone: PayPoint[] = [];

  for (const p of posts) {
    if (!p.postedAt) continue;
    if (p.paymentPerVideoSnapshot == null) continue;
    const views = p.viewCount ?? 0;
    const pay = payForVideo(
      views,
      toNum(p.paymentPerVideoSnapshot),
      p.basePayMinViewsSnapshot ?? 0,
      parseViewBonuses(p.viewBonusesSnapshot),
      p.viewBonusModeSnapshot ?? "MAX",
    );
    const day = toDateKey(p.postedAt);
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) {
      const key = `${p.connectedAccount.userId}::${uvId}`;
      const prev = bestByGroup.get(key);
      if (!prev || views > prev.views) bestByGroup.set(key, { day, views, pay });
    } else {
      standalone.push({ day, views, pay });
    }
  }

  const byDay = new Map<string, number>();
  for (const key of dayKeys) byDay.set(key, 0);
  const add = (point: PayPoint) => {
    if (byDay.has(point.day)) byDay.set(point.day, byDay.get(point.day)! + point.pay);
  };
  for (const point of bestByGroup.values()) add(point);
  for (const point of standalone) add(point);

  return dayKeys.map((key) => ({ date: key, earnings: byDay.get(key) ?? 0 }));
}

// ───────────────────────── visual 4 — new members over time ───────────────

/**
 * (4) New members over time — BrandMembership.joinedAt bucketed per UTC day,
 * with a running `cumulative` seeded by the count of members who joined BEFORE
 * the window (so the growth line starts at the right level).
 */
async function buildNewMembers(
  communityId: string,
  start: Date,
  dayKeys: readonly string[],
): Promise<NewMembersPoint[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: communityId },
    select: { joinedAt: true },
  });

  let priorCount = 0;
  const joinedByDay = new Map<string, number>();
  for (const key of dayKeys) joinedByDay.set(key, 0);
  for (const m of memberships) {
    // `joinedAt` is a non-null DateTime in the schema, but guard defensively so
    // a malformed/missing value never crashes the whole dashboard payload.
    if (!m.joinedAt) continue;
    if (m.joinedAt < start) {
      priorCount += 1;
      continue;
    }
    const key = toDateKey(m.joinedAt);
    if (joinedByDay.has(key)) joinedByDay.set(key, joinedByDay.get(key)! + 1);
  }

  let cumulative = priorCount;
  return dayKeys.map((key) => {
    const joined = joinedByDay.get(key) ?? 0;
    cumulative += joined;
    return { date: key, joined, cumulative };
  });
}

// ─────────────────────────────── aggregateTrends ──────────────────────────

/**
 * Build the four trend series (visuals 1–4) over the requested window. Owns a
 * single windowed `platformPost.findMany` shared by the views/cadence/earnings
 * series; new-members reads `brandMembership` directly (needs `communityId`).
 */
export async function aggregateTrends(
  memberIds: readonly string[],
  window: DashboardWindow,
  communityId: string,
): Promise<TrendsData> {
  const days = windowDays(window);
  const start = startOfWindow(days);
  const dayKeys = dayKeysInWindow(start);

  const [posts, newMembers] = await Promise.all([
    fetchWindowPosts(memberIds, start),
    buildNewMembers(communityId, start, dayKeys),
  ]);

  return {
    window,
    viewsByPlatform: buildViewsByPlatform(posts, dayKeys),
    cadence: buildCadence(posts, dayKeys),
    earnings: buildEarnings(posts, dayKeys),
    newMembers,
  };
}

// ───────────────────────── visual 16 — hero KPIs ──────────────────────────

/** Build a period-over-period delta from a current vs previous total. */
function makeDelta(current: number, previous: number): KpiDelta {
  let deltaPct: number | null;
  let direction: KpiDelta["direction"];
  if (previous === 0) {
    deltaPct = null;
    direction = current > 0 ? "up" : "flat";
  } else {
    const pct = ((current - previous) / previous) * 100;
    deltaPct = Math.round(pct);
    direction = current > previous ? "up" : current < previous ? "down" : "flat";
  }
  return { current, previous, deltaPct, direction };
}

/** UTC midnight `days` ago (inclusive window boundary). */
function utcDaysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d;
}

interface PeriodTotals {
  videos: number; // de-duped video count
  views: number;
  earnings: number;
}

/**
 * Roll up de-duped videos, total-reach views and accrued earnings for posts
 * whose `postedAt` falls in [start, end).
 *
 * - `views` is TOTAL REACH: the raw sum of every in-window post's views (a video
 *   cross-posted to 3 platforms contributes all 3 platforms' views). This
 *   matches the views-by-platform charts, the content donut, and the shared
 *   `aggregateMemberViewStats` helper so the hero KPI reconciles with the rest
 *   of the dashboard and the members table.
 * - `videos` and `earnings` are de-duped by UnifiedVideo: one cross-posted video
 *   counts once and pays once (on the best-performing platform), mirroring
 *   aggregateMemberEarnings. Standalone posts count individually.
 */
function periodTotals(
  posts: readonly PlatformPostRow[],
  start: Date,
  end: Date,
): PeriodTotals {
  const bestPayByGroup = new Map<string, number>(); // `${userId}::${uvId}` → best-views pay
  const bestViewsByGroup = new Map<string, number>(); // tracks the max views seen per group
  let standalonePay = 0;
  let standaloneCount = 0;
  let totalViews = 0; // TOTAL REACH — every in-window post counts.

  for (const p of posts) {
    if (!p.postedAt) continue;
    if (p.postedAt < start || p.postedAt >= end) continue;
    const views = p.viewCount ?? 0;
    totalViews += views;
    const pay =
      p.paymentPerVideoSnapshot == null
        ? 0
        : payForVideo(
            views,
            toNum(p.paymentPerVideoSnapshot),
            p.basePayMinViewsSnapshot ?? 0,
            parseViewBonuses(p.viewBonusesSnapshot),
            p.viewBonusModeSnapshot ?? "MAX",
          );
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) {
      const key = `${p.connectedAccount.userId}::${uvId}`;
      const prevViews = bestViewsByGroup.get(key);
      if (prevViews === undefined || views > prevViews) {
        bestViewsByGroup.set(key, views);
        bestPayByGroup.set(key, pay);
      }
    } else {
      standalonePay += pay;
      standaloneCount += 1;
    }
  }

  let videos = standaloneCount;
  let earnings = standalonePay;
  for (const pay of bestPayByGroup.values()) {
    videos += 1;
    earnings += pay;
  }
  return { videos, views: totalViews, earnings };
}

/**
 * (16) Hero KPIs: all-time totals plus a trailing-30d vs prior-30d delta on
 * each of members / videos / views / earnings.
 *
 * - Members: all-time membership count + 30d-vs-prior-30d joins by joinedAt.
 * - Videos / views / earnings: all-time from the full PlatformPost set (de-duped
 *   videos, summed views, accrued pay), with the 30d/prior-30d deltas computed
 *   over the trailing 60 days of posts. Mirrors the windowed de-dup so the hero
 *   numbers reconcile with the per-member rollups.
 */
export async function aggregateHeroKpis(
  memberIds: readonly string[],
  communityId: string,
): Promise<HeroKpis> {
  const now = new Date();
  const start30 = utcDaysAgo(30);
  const start60 = utcDaysAgo(60);

  const [allPosts, recentPosts, memberships] = await Promise.all([
    // All-time PlatformPost set for the totals.
    memberIds.length === 0
      ? Promise.resolve<PlatformPostRow[]>([])
      : (prisma.platformPost.findMany({
          where: {
            connectedAccount: {
              userId: { in: [...memberIds] },
              disconnectedAt: null,
            },
          },
          select: {
            viewCount: true,
            platform: true,
            postedAt: true,
            paymentPerVideoSnapshot: true,
            basePayMinViewsSnapshot: true,
            viewBonusesSnapshot: true,
            viewBonusModeSnapshot: true,
            connectedAccount: { select: { userId: true } },
            unifiedVideoLink: { select: { unifiedVideoId: true } },
          },
        }) as unknown as Promise<PlatformPostRow[]>),
    // Trailing 60d window powers both the current and prior period deltas.
    fetchWindowPosts(memberIds, start60),
    prisma.brandMembership.findMany({
      where: { brandId: communityId },
      select: { joinedAt: true },
    }),
  ]);

  // All-time totals (de-duped across the entire set).
  const allTime = periodTotals(allPosts, new Date(0), new Date(8.64e15));

  // Members.
  const totalMembers = memberships.length;
  let membersCurrent = 0;
  let membersPrevious = 0;
  for (const m of memberships) {
    if (!m.joinedAt) continue;
    if (m.joinedAt >= start30 && m.joinedAt < now) membersCurrent += 1;
    else if (m.joinedAt >= start60 && m.joinedAt < start30) membersPrevious += 1;
  }

  // Videos / views / earnings deltas over current vs prior 30d.
  const current = periodTotals(recentPosts, start30, now);
  const previous = periodTotals(recentPosts, start60, start30);

  return {
    totalMembers,
    totalVideos: allTime.videos,
    totalViews: allTime.views,
    totalEarnings: allTime.earnings,
    deltas: {
      members: makeDelta(membersCurrent, membersPrevious),
      videos: makeDelta(current.videos, previous.videos),
      views: makeDelta(current.views, previous.views),
      earnings: makeDelta(current.earnings, previous.earnings),
    },
  };
}
