/**
 * TRENDS aggregations (visuals 1–4) + the hero period-over-period KPIs
 * (visual 16) for the community-LEADER dashboard.
 *
 * Community is a LAYER ABOVE BRANDS: every series groups by member `userId`
 * across ALL their campaigns/brands (never a single `campaignId`). Views/videos
 * come from `PlatformPost` (all synced content across each member's CONNECTED
 * ACCOUNTS), NOT `ScheduledPost`. Earnings use the SAME basis as
 * `aggregate.ts::aggregateMemberEarnings`: the CURRENT campaign pay rate per
 * connected account applied to ALL posts (no per-post snapshot), pay once per
 * de-duped UnifiedVideo on the best-performing platform, OVERRIDE-FIRST when a
 * post carries a `manualEarningsOverride`, attributed to the post's `postedAt`
 * day. This keeps the trend/hero earnings reconciled with the members table.
 *
 * Money is a read-only LEADER METRIC — these helpers must NEVER reach the
 * member-facing path. All Decimal pay rates/overrides cross the boundary via
 * `toNum`.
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
import { toNum, toNumOrNull, type MaybeDecimal } from "@/lib/money";
import { computeCpmPay, type CpmTier } from "@/lib/pay-cpm";
import type { CampaignConfig } from "@/lib/dashboard-earnings";
import type {
  DashboardWindow,
  DashboardPlatform,
  ViewsByPlatformPoint,
  CadencePoint,
  EarningsPoint,
  EngagementRatePoint,
  NewMembersPoint,
  TrendsData,
  TrendsLifetime,
  HeroKpis,
  KpiDelta,
} from "@/lib/community/dashboard-types";
import type {
  MemberHeroKpis,
  MemberTrendsData,
} from "@/lib/community/member-view/dashboard-types";

// ───────────────────────────── date helpers ──────────────────────────────
// The window/day helpers are exported so the per-CAMPAIGN analytics composer
// (`lib/campaigns/creator-analytics/aggregate.ts`) builds its series on the
// SAME bucketing — its numbers reconcile with the community dashboards.

/** YYYY-MM-DD (UTC) key for a date. */
function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Window length in days. */
export function windowDays(window: DashboardWindow): number {
  return window === "90d" ? 90 : 30;
}

/**
 * UTC midnight `days` ago, inclusive of today (so a 30d window covers the
 * trailing 30 calendar days including the current one).
 */
export function startOfWindow(days: number): Date {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

/**
 * Ordered list of every UTC day key from `start` through today (inclusive),
 * used to zero-seed each series for a continuous x-axis.
 */
export function dayKeysInWindow(start: Date): string[] {
  const keys: string[] = [];
  const now = new Date();
  const cursor = new Date(start);
  while (cursor <= now) {
    keys.push(toDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

/**
 * Bounded counterpart to {@link dayKeysInWindow} for a caller-supplied CUSTOM
 * date range (`aggregateTrends`'s `dateRange` param) — every UTC day key from
 * `start` through `end` inclusive, rather than a trailing window ending at
 * "now". Used to zero-seed the creator-dashboard analytics bands' trend
 * series for a page-level range-selector window (1d/1w/2w/1m/custom), which
 * doesn't fit the shared "30d"/"90d" trailing-window vocabulary.
 */
export function dayKeysInRange(start: Date, end: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(start);
  cursor.setUTCHours(0, 0, 0, 0);
  const endDay = new Date(end);
  endDay.setUTCHours(0, 0, 0, 0);
  while (cursor <= endDay) {
    keys.push(toDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

// ───────────────────────── current-rate pay calc ─────────────────────────
// Mirrors aggregate.ts::aggregateMemberEarnings so a leader sees the same
// accrued earnings here as in the per-member rollup: the CURRENT campaign rate
// per connected account (NOT a per-post snapshot), pay once per de-duped
// UnifiedVideo, override-first. Kept local to this module so the four dashboard
// lanes never edit the same file.

interface ViewBonusTier {
  views: number;
  bonus: number;
}

/** Parse a JSON view-bonus config into a typed tier list (defensive). */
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

/** The two pay lanes of one video, kept UNCOMPOSED (Bugbot, PR #341). */
interface PayLanes {
  /** Base pay + view-bonus lane (per-video tier, the pre-existing basis). */
  baseBonus: number;
  /** Marginal CPM lane (lib/pay-cpm.ts). */
  cpm: number;
}

/** Per-deal lane sums; composed once by `composeDeal`. */
interface DealLanes {
  cpmMode: string;
  baseBonus: number;
  cpm: number;
  /** Overridden videos bypass the lanes entirely (canonical overrideSum). */
  overrides: number;
}

/**
 * Pay LANES for one video at the CURRENT campaign rate: base pay (gated by a
 * min-views floor) plus the highest matching view-bonus tier (ADD = stack on
 * base, otherwise MAX), and the CPM component — returned SEPARATELY. cpmMode
 * REPLACE is non-additive (max), so composing per video then summing inflates
 * totals (sum of maxes >= max of sums) and disagrees with the canonical
 * computeAggregatePay member rollups; composition happens once per DEAL via
 * `composeDeal`. Mirrors lib/dashboard-earnings::payLanesForVideo.
 */
function payLanesForVideo(views: number, config: CampaignConfig): PayLanes {
  const basePay =
    config.basePayMinViews > 0 && views < config.basePayMinViews
      ? 0
      : config.paymentPerVideo;
  let bonus = 0;
  if (views > 0 && config.viewBonuses.length > 0) {
    const sorted = [...config.viewBonuses].sort((a, b) => a.views - b.views);
    for (const tier of sorted) if (views >= tier.views) bonus = tier.bonus;
  }
  const cpm = toNum(
    computeCpmPay(views, {
      ratePerUnit: config.cpmRate ?? null,
      viewUnit: config.cpmViewUnit ?? 1000,
      capViews: config.cpmCapViews ?? null,
      tiers: config.cpmTiers ?? [],
      minViews: config.cpmMinViews ?? null,
    }),
  );
  const baseBonus =
    bonus > 0
      ? config.viewBonusMode === "ADD"
        ? basePay + bonus
        : Math.max(basePay, bonus)
      : basePay;
  return { baseBonus, cpm };
}

/**
 * Compose a deal's summed lanes ONCE, mirroring lib/pay-aggregate
 * computeAggregatePay: ADD = CPM on top; REPLACE = the better of the two lane
 * SUMS (never per video). Under bonus-type exclusivity (view bonuses XOR CPM)
 * this agrees with the canonical member rollup exactly.
 */
function composeDeal(deal: DealLanes): number {
  const lanes =
    deal.cpmMode === "REPLACE"
      ? Math.max(deal.baseBonus, deal.cpm)
      : deal.baseBonus + deal.cpm;
  return lanes + deal.overrides;
}

/** Fold one paying video's lanes (or its override) into a deals map. */
function addToDeal(
  deals: Map<string, DealLanes>,
  dealKey: string,
  cpmMode: string,
  lanes: PayLanes,
  override: number | null,
): void {
  const prev =
    deals.get(dealKey) ??
    ({ cpmMode, baseBonus: 0, cpm: 0, overrides: 0 } as DealLanes);
  const next =
    override !== null
      ? { ...prev, overrides: prev.overrides + override }
      : {
          ...prev,
          baseBonus: prev.baseBonus + lanes.baseBonus,
          cpm: prev.cpm + lanes.cpm,
        };
  deals.set(dealKey, next);
}

/**
 * Deal identity for lane composition: one member × one campaign.
 * `buildAccountToCampaign` reuses ONE CampaignConfig object per campaign, so
 * reference identity is campaign identity — the side-table hands each config
 * a stable ordinal.
 */
function dealKeyFor(
  userId: string,
  config: CampaignConfig,
  configIds: Map<CampaignConfig, number>,
): string {
  let id = configIds.get(config);
  if (id === undefined) {
    id = configIds.size;
    configIds.set(config, id);
  }
  return `${userId}::c${id}`;
}

/**
 * Build the `connectedAccountId → CampaignConfig` map from the members' CURRENT
 * paying campaigns — the same source the per-member rollup uses, so the trend /
 * hero earnings reconcile with the members table. Posts on accounts NOT in a
 * paying campaign earn $0 (config lookup misses).
 */
async function buildAccountToCampaign(
  memberIds: readonly string[],
  scopeBrandId?: string,
): Promise<Map<string, CampaignConfig>> {
  const map = new Map<string, CampaignConfig>();
  if (memberIds.length === 0) return map;
  const campaigns = await prisma.campaign.findMany({
    where: {
      userId: { in: [...memberIds] },
      // "Paying campaign" = ANY pay component configured: base pay-per-video,
      // a flat CPM rate, marginal CPM TIERS (a tiers-only deal with a null
      // flat rate still pays — Bugbot, PR #280) or view bonuses.
      OR: [
        { paymentPerVideo: { not: null } },
        { cpmRate: { not: null } },
        { cpmTiers: { not: Prisma.AnyNull } },
        { viewBonuses: { not: Prisma.AnyNull } },
      ],
      // BRAND scope: only this brand's own paying campaigns.
      ...(scopeBrandId ? { brandId: scopeBrandId } : {}),
    },
    select: {
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmTiers: true,
      cpmMode: true,
      cpmMinViews: true,
      connectedAccounts: { select: { id: true } },
    },
  });
  for (const c of campaigns) {
    const config: CampaignConfig = {
      paymentPerVideo: toNum(c.paymentPerVideo),
      basePayMinViews: c.basePayMinViews,
      viewBonuses: parseViewBonuses(c.viewBonuses),
      viewBonusMode: c.viewBonusMode,
      cpmRate: toNumOrNull(c.cpmRate),
      cpmViewUnit: c.cpmViewUnit ?? 1000,
      cpmCapViews: c.cpmCapViews ?? null,
      cpmTiers: (c.cpmTiers as CpmTier[] | null) ?? [],
      cpmMode: c.cpmMode ?? "ADD",
      cpmMinViews: c.cpmMinViews ?? null,
    };
    for (const acc of c.connectedAccounts ?? []) map.set(acc.id, config);
  }
  return map;
}

// ─────────────────────────── shared PlatformPost row ──────────────────────

/**
 * Identity + override fields needed to compute per-day earnings at the current
 * campaign rate, plus the fields the views/cadence series need. One query feeds
 * all PlatformPost-backed series in `aggregateTrends`. The pay RATE is resolved
 * from the post's `connectedAccountId` via the account→campaign map (current
 * rate), NOT a per-post snapshot.
 */
interface PlatformPostRow {
  viewCount: number | null;
  /** Likes/comments feed the BRAND engagement-rate series; null-coalesced to 0
   *  there. Optional because the hero-KPI all-time select never reads them. */
  likeCount?: number | null;
  commentCount?: number | null;
  platform: DashboardPlatform;
  postedAt: Date | null;
  connectedAccountId: string;
  manualEarningsOverride: number | null;
  excludeFromEarnings: boolean;
  // "Mark Irrelevant" (brand-side). On the BRAND path flagged rows never reach
  // here (filtered in the WHERE); on the COMMUNITY path the row stays (its
  // reach still counts) but the EARNINGS lanes skip it — the brand disowned
  // the video and will never pay it.
  markedIrrelevantAt: Date | null;
  connectedAccount: { userId: string };
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/** Raw row shape as selected from Prisma (override is a Decimal before toNum). */
interface RawPlatformPostRow {
  viewCount: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  platform: DashboardPlatform;
  postedAt: Date | null;
  connectedAccountId: string;
  manualEarningsOverride: MaybeDecimal;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  connectedAccount: { userId: string };
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/** Collapse a raw row's Decimal override to a plain number at the boundary. */
function normalizeRow(r: RawPlatformPostRow): PlatformPostRow {
  return {
    viewCount: r.viewCount,
    likeCount: r.likeCount ?? null,
    commentCount: r.commentCount ?? null,
    platform: r.platform,
    postedAt: r.postedAt,
    connectedAccountId: r.connectedAccountId,
    manualEarningsOverride:
      r.manualEarningsOverride == null ? null : toNum(r.manualEarningsOverride),
    excludeFromEarnings: r.excludeFromEarnings,
    markedIrrelevantAt: r.markedIrrelevantAt,
    connectedAccount: r.connectedAccount,
    unifiedVideoLink: r.unifiedVideoLink,
  };
}

/** True when a row must earn $0 (pay-only exclude OR brand "Mark Irrelevant"). */
function isPayExcluded(p: PlatformPostRow): boolean {
  // Loose != so a row that never selected the column (money-free casts) is
  // treated as relevant, never as flagged.
  return p.excludeFromEarnings || p.markedIrrelevantAt != null;
}

/**
 * The scope predicate EVERY posts read in this module shares: the member's own
 * connected accounts, optionally narrowed to one brand's campaigns and to a
 * caller-supplied account predicate (the creator dashboard's View-as tenant
 * binding). Extracted so the windowed series and the all-time empty-state
 * context can never drift apart — an empty state that counted a different set
 * of posts than the chart would be a worse lie than no empty state at all.
 */
function postScopeWhere(
  memberIds: readonly string[],
  scopeBrandId?: string,
  accountWhere?: Prisma.ConnectedAccountWhereInput,
): Prisma.PlatformPostWhereInput {
  return {
    connectedAccount: {
      userId: { in: [...memberIds] },
      disconnectedAt: null,
      // BRAND scope: only accounts on this brand's own campaigns.
      ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
      // Extra caller predicate (creator-dashboard View-as tenant binding —
      // see aggregateTrends' `accountWhere`). Omitted everywhere else.
      ...(accountWhere ?? {}),
    },
    // BRAND lens only: marked-irrelevant posts vanish from every brand
    // trend (views/cadence/earnings). The community (no-scope) read keeps
    // them for reach/cadence; its earnings lanes skip them via the
    // selected markedIrrelevantAt on each row.
    ...(scopeBrandId ? { markedIrrelevantAt: null } : {}),
  };
}

/**
 * All-time context for the trend cards' EMPTY states — the most recent
 * `postedAt` across the SAME scope, with NO date bound.
 *
 * ONE indexed read, plotted by nothing, no pay logic, no effect on any series.
 * It exists so a blank chart can say whether the creator has never published
 * or has simply not published inside the selected dates.
 *
 * A null answer IS "nothing has ever been published" — `PlatformPost.postedAt`
 * is non-null in the schema, so any scoped row is a published post. That makes
 * a separate count redundant, which is why there isn't one.
 */
async function fetchLifetimeContext(
  memberIds: readonly string[],
  scopeBrandId?: string,
  accountWhere?: Prisma.ConnectedAccountWhereInput,
): Promise<TrendsLifetime> {
  if (memberIds.length === 0) return { lastPostedAt: null };
  const latest = await prisma.platformPost.findFirst({
    where: postScopeWhere(memberIds, scopeBrandId, accountWhere),
    orderBy: { postedAt: "desc" },
    select: { postedAt: true },
  });
  return { lastPostedAt: latest ? latest.postedAt.toISOString() : null };
}

/**
 * Fetch every in-window PlatformPost across the members' connected accounts.
 * `disconnectedAt: null` mirrors `aggregateMemberViewStats` (only live accounts
 * contribute reach). `postedAt >= start` bounds the window.
 */
async function fetchWindowPosts(
  memberIds: readonly string[],
  start: Date,
  scopeBrandId?: string,
  accountWhere?: Prisma.ConnectedAccountWhereInput,
  /**
   * Optional inclusive upper bound — the CREATOR dashboard's page-level
   * custom/preset range selector (`aggregateTrends`'s `dateRange` param)
   * needs a real end bound, not just a trailing-from-now window. Omitted
   * everywhere else → the query is byte-identical to before this param
   * existed (open-ended through "now").
   */
  end?: Date,
): Promise<PlatformPostRow[]> {
  if (memberIds.length === 0) return [];
  const posts = await prisma.platformPost.findMany({
    where: {
      ...postScopeWhere(memberIds, scopeBrandId, accountWhere),
      postedAt: { gte: start, ...(end ? { lte: end } : {}) },
    },
    select: {
      viewCount: true,
      // Likes/comments feed the engagement-rate series (brand Trends band).
      likeCount: true,
      commentCount: true,
      platform: true,
      postedAt: true,
      connectedAccountId: true,
      manualEarningsOverride: true,
      excludeFromEarnings: true,
      markedIrrelevantAt: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  return (posts as unknown as RawPlatformPostRow[]).map(normalizeRow);
}

// ───────────────────────── visual 1 — views by platform ───────────────────

/**
 * Minimal PlatformPost row shape the pure views/cadence series builders read.
 * Both the leader `PlatformPostRow` and the money-free `MoneyFreePostRow` are
 * structural supersets, and so is any campaign-scoped money-free row — letting
 * the per-campaign analytics composer reuse these builders WITHOUT importing
 * (or being able to reach) any pay-bearing field.
 */
export interface TrendSeriesPostRow {
  viewCount: number | null;
  platform: DashboardPlatform;
  postedAt: Date | null;
}

/**
 * (1) Views over time stacked by platform. Buckets PlatformPost.viewCount by
 * UTC day + platform; zero-seeds every day in the window; `total` is the row
 * sum (tooltip convenience).
 */
export function buildViewsByPlatform(
  posts: readonly TrendSeriesPostRow[],
  dayKeys: readonly string[],
): ViewsByPlatformPoint[] {
  const byDay = new Map<string, ViewsByPlatformPoint>();
  for (const key of dayKeys) {
    byDay.set(key, {
      date: key,
      INSTAGRAM: 0,
      TIKTOK: 0,
      YOUTUBE: 0,
      FACEBOOK: 0,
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
export function buildCadence(
  posts: readonly TrendSeriesPostRow[],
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

// ──────────────────── engagement rate over time (brand) ───────────────────

/**
 * Engagement rate over time — per-UTC-day (likes + comments) ÷ views across
 * the posts POSTED that day (bucketed by `postedAt`, zero-seeded for every day
 * in the window). Null likes/comments/views coalesce to 0; a day with zero
 * views (no posts, or posts that haven't accrued views yet) has `rate: 0` —
 * never NaN/Infinity. Rendered by the BRAND Trends band only; the community
 * dashboard receives but ignores the series (its per-creator engagement visual
 * is unchanged).
 */
function buildEngagementRate(
  posts: readonly PlatformPostRow[],
  dayKeys: readonly string[],
): EngagementRatePoint[] {
  const byDay = new Map<string, { views: number; interactions: number }>();
  for (const key of dayKeys) byDay.set(key, { views: 0, interactions: 0 });
  for (const p of posts) {
    if (!p.postedAt) continue;
    const point = byDay.get(toDateKey(p.postedAt));
    if (!point) continue;
    point.views += p.viewCount ?? 0;
    point.interactions += (p.likeCount ?? 0) + (p.commentCount ?? 0);
  }
  return dayKeys.map((key) => {
    const { views, interactions } = byDay.get(key)!;
    return {
      date: key,
      views,
      interactions,
      rate: views > 0 ? interactions / views : 0,
    };
  });
}

// ───────────────────────── visual 3 — earnings over time ──────────────────

/**
 * Resolve a single post's pay LANES at the CURRENT campaign rate. A post on
 * an account with no paying campaign (config miss) has zero lanes and a
 * sentinel deal — it can only pay via an override. Overrides are handled by
 * the callers (override-first), never inside the lanes.
 */
function resolvePostLanes(
  p: PlatformPostRow,
  views: number,
  accountToCampaign: Map<string, CampaignConfig>,
  configIds: Map<CampaignConfig, number>,
): { lanes: PayLanes; dealKey: string; cpmMode: string } {
  const config = accountToCampaign.get(p.connectedAccountId);
  if (!config) {
    return {
      lanes: { baseBonus: 0, cpm: 0 },
      dealKey: `${p.connectedAccount.userId}::none`,
      cpmMode: "ADD",
    };
  }
  return {
    lanes: payLanesForVideo(views, config),
    dealKey: dealKeyFor(p.connectedAccount.userId, config, configIds),
    cpmMode: config.cpmMode ?? "ADD",
  };
}

/**
 * (3) Earnings over time — accrued current-rate earnings summed per UTC day by
 * `postedAt` (zero-seeded). Cross-platform posts (one UnifiedVideo) pay ONCE,
 * on the highest-view post in the group, attributed to that winning post's day
 * (mirrors aggregateMemberEarnings's de-dup, projected onto the timeline).
 * OVERRIDE-FIRST: a group with an overridden post pays the override on its
 * winning day. Leader-only.
 *
 * Lane composition happens per (deal × day) — the finest decomposition a
 * non-additive REPLACE max() allows on a time series. Exact for ADD deals and
 * for REPLACE deals whose winning lane is stable; a REPLACE deal whose lane
 * flips between days can read slightly above the whole-period canonical
 * composition (the series is a visualization; the reconciled totals come from
 * `periodTotals`, which composes globally).
 */
function buildEarnings(
  posts: readonly PlatformPostRow[],
  dayKeys: readonly string[],
  accountToCampaign: Map<string, CampaignConfig>,
): EarningsPoint[] {
  interface PayPoint {
    day: string;
    views: number;
    lanes: PayLanes;
    dealKey: string;
    cpmMode: string;
    override: number | null;
  }
  const configIds = new Map<CampaignConfig, number>();
  // Per member + unified video, keep only the best-performing post (pay once),
  // remembering which day to attribute the pay to. An override on ANY of the
  // group's rows sticks (override-first). Standalone posts pay each.
  const bestByGroup = new Map<string, PayPoint>(); // `${userId}::${uvId}`
  const standalone: PayPoint[] = [];

  for (const p of posts) {
    if (!p.postedAt) continue;
    if (isPayExcluded(p)) continue; // excluded / irrelevant videos earn $0 (match members table)
    const views = p.viewCount ?? 0;
    const resolved = resolvePostLanes(p, views, accountToCampaign, configIds);
    const day = toDateKey(p.postedAt);
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) {
      const key = `${p.connectedAccount.userId}::${uvId}`;
      const prev = bestByGroup.get(key);
      const override = p.manualEarningsOverride ?? prev?.override ?? null;
      if (!prev || views > prev.views) {
        // Best-views row drives the day + the lanes; an override seen on ANY
        // row wins and bypasses the lanes (override-first).
        bestByGroup.set(key, { day, views, ...resolved, override });
      } else if (override != null && prev.override == null) {
        // A non-winning row carried the only override → apply it to the group.
        bestByGroup.set(key, { ...prev, override });
      }
    } else {
      standalone.push({
        day,
        views,
        ...resolved,
        override: p.manualEarningsOverride,
      });
    }
  }

  const byDay = new Map<string, number>();
  for (const key of dayKeys) byDay.set(key, 0);
  // Overrides land on their day directly; lanes accumulate per (deal × day)
  // and compose once per cell.
  const dealsByDay = new Map<string, Map<string, DealLanes>>();
  const add = (point: PayPoint) => {
    if (!byDay.has(point.day)) return; // outside the seeded window
    if (point.override != null) {
      byDay.set(point.day, byDay.get(point.day)! + point.override);
      return;
    }
    const deals = dealsByDay.get(point.day) ?? new Map<string, DealLanes>();
    addToDeal(deals, point.dealKey, point.cpmMode, point.lanes, null);
    dealsByDay.set(point.day, deals);
  };
  for (const point of bestByGroup.values()) add(point);
  for (const point of standalone) add(point);
  for (const [day, deals] of dealsByDay) {
    let dayTotal = byDay.get(day) ?? 0;
    for (const deal of deals.values()) dayTotal += composeDeal(deal);
    byDay.set(day, dayTotal);
  }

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
  /**
   * Optional BRAND scope. When set, the views/cadence/earnings series count
   * ONLY posts on accounts attached to this brand's own campaigns
   * (`connectedAccount.campaign.brandId === scopeBrandId`) and pay at this
   * brand's campaign rates — a shared creator's cross-brand trends never leak.
   * New-members reads `BrandMembership(brandId = communityId)` regardless: that
   * is THIS org's own membership growth and is correct for both scopes. Omit
   * for the community dashboard (all the member's campaigns).
   */
  scopeBrandId?: string,
  /**
   * Extra `ConnectedAccount` predicate ANDed onto the posts query. The
   * CREATOR dashboard's analytics-bands route passes the View-as tenant
   * scope here (`connectedAccountScopeWhere` — accounts admitted only when
   * their CURRENT campaign is owned by the bound org), mirroring
   * `aggregateTopVideos`. Omitted everywhere else → byte-identical queries.
   * Only the POSTS query needs it: the campaign-config map is keyed by
   * `connectedAccountId`, so configs for out-of-scope accounts are simply
   * never looked up.
   */
  accountWhere?: Prisma.ConnectedAccountWhereInput,
  /**
   * Optional CUSTOM date range that overrides the `window`-derived trailing
   * bounds entirely — the CREATOR dashboard's page-level range selector
   * (1d/1w/2w/1m/custom start+end) doesn't fit the shared "30d"/"90d"
   * trailing-window vocabulary every other `aggregateTrends` caller uses.
   * When set, `start`/`dayKeys` come from these exact bounds instead of
   * `startOfWindow(windowDays(window))`; `window` is still echoed on the
   * response (informational only — unused for the actual query in this
   * path). Omitted everywhere else → byte-identical to before this param
   * existed.
   */
  dateRange?: { start: Date; end: Date },
): Promise<TrendsData> {
  const days = windowDays(window);
  const start = dateRange ? dateRange.start : startOfWindow(days);
  const dayKeys = dateRange
    ? dayKeysInRange(dateRange.start, dateRange.end)
    : dayKeysInWindow(start);

  const [posts, accountToCampaign, newMembers, lifetime] = await Promise.all([
    fetchWindowPosts(memberIds, start, scopeBrandId, accountWhere, dateRange?.end),
    buildAccountToCampaign(memberIds, scopeBrandId),
    buildNewMembers(communityId, start, dayKeys),
    fetchLifetimeContext(memberIds, scopeBrandId, accountWhere),
  ]);

  return {
    window,
    viewsByPlatform: buildViewsByPlatform(posts, dayKeys),
    cadence: buildCadence(posts, dayKeys),
    earnings: buildEarnings(posts, dayKeys, accountToCampaign),
    engagementRate: buildEngagementRate(posts, dayKeys),
    newMembers,
    lifetime,
  };
}

// ───────────────────────── visual 16 — hero KPIs ──────────────────────────

/**
 * Build a period-over-period delta from a current vs previous total. Exported
 * for the brand OVERVIEW aggregation (lib/brand/overview.ts), whose trailing
 * day/week/month deltas must use the SAME null-when-no-baseline semantics as
 * the hero KPIs.
 */
export function makeDelta(current: number, previous: number): KpiDelta {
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
export function utcDaysAgo(days: number): Date {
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
  accountToCampaign: Map<string, CampaignConfig>,
): PeriodTotals {
  // Video count + views span EVERY in-window post (an excluded-from-earnings
  // video is still a real video with reach). Earnings, however, skip excluded
  // posts so the hero/trend total reconciles with the members table.
  const videoGroups = new Set<string>(); // `${userId}::${uvId}` — dedup videos (all posts)
  let standaloneVideoCount = 0;
  const configIds = new Map<CampaignConfig, number>();
  const bestByGroup = new Map<
    string,
    { views: number; lanes: PayLanes; dealKey: string; cpmMode: string }
  >(); // group → best-views lanes (non-excluded)
  const overrideByGroup = new Map<string, number>(); // group → override (override-first)
  // Standalone videos' lanes accumulate per deal directly; overrides ride in
  // the deal's overrideSum (canonical computeAggregatePay shape).
  const deals = new Map<string, DealLanes>();
  let totalViews = 0; // TOTAL REACH — every in-window post counts.

  for (const p of posts) {
    if (!p.postedAt) continue;
    if (p.postedAt < start || p.postedAt >= end) continue;
    const views = p.viewCount ?? 0;
    totalViews += views;
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    // Count the video (every post, deduped per unified group).
    if (uvId) videoGroups.add(`${p.connectedAccount.userId}::${uvId}`);
    else standaloneVideoCount += 1;
    // Earnings skip pay-excluded posts — excludeFromEarnings OR a brand-side
    // "Mark Irrelevant" flag (match the members table).
    if (isPayExcluded(p)) continue;
    const resolved = resolvePostLanes(p, views, accountToCampaign, configIds);
    if (uvId) {
      const key = `${p.connectedAccount.userId}::${uvId}`;
      const prev = bestByGroup.get(key);
      if (!prev || views > prev.views) {
        bestByGroup.set(key, { views, ...resolved });
      }
      // An override on ANY of the group's rows wins (override-first).
      if (p.manualEarningsOverride != null && !overrideByGroup.has(key)) {
        overrideByGroup.set(key, p.manualEarningsOverride);
      }
    } else {
      addToDeal(
        deals,
        resolved.dealKey,
        resolved.cpmMode,
        resolved.lanes,
        p.manualEarningsOverride,
      );
    }
  }

  // Fold the de-duped unified groups into the deal sums (override-first),
  // then compose each deal's lanes ONCE — cpmMode REPLACE compares the lane
  // SUMS, never per video (Bugbot, PR #341) — so the hero/period totals
  // agree with the canonical computeAggregatePay member rollups.
  for (const [key, best] of bestByGroup) {
    const override = overrideByGroup.get(key);
    addToDeal(deals, best.dealKey, best.cpmMode, best.lanes, override ?? null);
  }
  const videos = standaloneVideoCount + videoGroups.size;
  let earnings = 0;
  for (const deal of deals.values()) earnings += composeDeal(deal);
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
  /**
   * Optional BRAND scope. When set, the videos/views/earnings totals + deltas
   * count ONLY posts on accounts attached to this brand's own campaigns
   * (`connectedAccount.campaign.brandId === scopeBrandId`) and pay at this
   * brand's rates. The members KPI stays sourced from THIS org's
   * `BrandMembership` (correct for both scopes). Omit for the community
   * dashboard (all the member's campaigns).
   */
  scopeBrandId?: string,
): Promise<HeroKpis> {
  const now = new Date();
  const start30 = utcDaysAgo(30);
  const start60 = utcDaysAgo(60);

  const [rawAllPosts, recentPosts, accountToCampaign, memberships] =
    await Promise.all([
      // All-time PlatformPost set for the totals.
      memberIds.length === 0
        ? Promise.resolve<RawPlatformPostRow[]>([])
        : (prisma.platformPost.findMany({
            where: {
              connectedAccount: {
                userId: { in: [...memberIds] },
                disconnectedAt: null,
                // BRAND scope: only accounts on this brand's own campaigns.
                ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
              },
              // BRAND lens only: marked-irrelevant posts drop out of the
              // brand hero KPIs entirely. Community keeps them for reach;
              // periodTotals skips their pay via markedIrrelevantAt.
              ...(scopeBrandId ? { markedIrrelevantAt: null } : {}),
            },
            select: {
              viewCount: true,
              platform: true,
              postedAt: true,
              connectedAccountId: true,
              manualEarningsOverride: true,
              excludeFromEarnings: true,
              markedIrrelevantAt: true,
              connectedAccount: { select: { userId: true } },
              unifiedVideoLink: { select: { unifiedVideoId: true } },
            },
          }) as unknown as Promise<RawPlatformPostRow[]>),
      // Trailing 60d window powers both the current and prior period deltas.
      fetchWindowPosts(memberIds, start60, scopeBrandId),
      buildAccountToCampaign(memberIds, scopeBrandId),
      prisma.brandMembership.findMany({
        where: { brandId: communityId },
        select: { joinedAt: true },
      }),
    ]);

  const allPosts = rawAllPosts.map(normalizeRow);

  // All-time totals (de-duped across the entire set).
  const allTime = periodTotals(
    allPosts,
    new Date(0),
    new Date(8.64e15),
    accountToCampaign,
  );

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
  const current = periodTotals(recentPosts, start30, now, accountToCampaign);
  const previous = periodTotals(recentPosts, start60, start30, accountToCampaign);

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

// ════════════════════════════════════════════════════════════════════════════
//  MONEY-FREE variants for the CREATOR-FACING member view.
//
//  These build the SAME views/cadence/new-members series + Members/Videos/Views
//  hero KPIs as the leader path, but NEVER compute or carry earnings. They are
//  the hard privacy boundary for the member view: they do NOT call
//  `buildAccountToCampaign`, `resolvePostPay`, `payForVideo`, or `buildEarnings`,
//  they SELECT NO pay column from PlatformPost (no `manualEarningsOverride`, no
//  `excludeFromEarnings` — both irrelevant without pay), and the returned shapes
//  (`MemberTrendsData` / `MemberHeroKpis`) carry no earnings field BY DESIGN.
//
//  They deliberately reuse the existing pure builders (`buildViewsByPlatform`,
//  `buildCadence`, `buildNewMembers`) + the date/delta helpers so the member
//  view's reach/growth numbers reconcile exactly with the leader dashboard.
// ════════════════════════════════════════════════════════════════════════════

/**
 * MONEY-FREE PlatformPost row for the member-view trends/hero. Carries ONLY the
 * view/platform/day fields the views + cadence series need (plus the unified
 * link for de-duped video counts). No pay column is ever selected.
 */
export interface MoneyFreePostRow {
  viewCount: number | null;
  platform: DashboardPlatform;
  postedAt: Date | null;
  connectedAccount: { userId: string };
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/**
 * Fetch in-window PlatformPosts across the members' connected accounts WITHOUT
 * any pay column. `since` bounds the window (omit for all-time). Mirrors the
 * leader fetch's account filter (`disconnectedAt: null`) so reach reconciles.
 *
 * Deliberately NO markedIrrelevantAt filter: "Mark Irrelevant" is a BRAND
 * lens, and the member view is the money-free coaching lens across ALL the
 * member's brands — a creator's own reach is not any one brand's to scrub.
 *
 * Exported for the per-CAMPAIGN analytics composer
 * (`lib/campaigns/creator-analytics/aggregate.ts`), which passes
 * `scopeCampaignId` — community callers omit it and stay byte-identical.
 */
export async function fetchMoneyFreePosts(
  memberIds: readonly string[],
  since?: Date,
  /**
   * Optional single-CAMPAIGN scope. When set, only posts on accounts CURRENTLY
   * attached to this exact campaign (`connectedAccount.campaignId ===
   * scopeCampaignId`) are fetched — the per-campaign creator analytics slice
   * (THIS campaign only, never the cohort's other campaigns). Omit for the
   * community member view (ALL the members' synced content).
   */
  scopeCampaignId?: string,
): Promise<MoneyFreePostRow[]> {
  if (memberIds.length === 0) return [];
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: { in: [...memberIds] },
        disconnectedAt: null,
        ...(scopeCampaignId ? { campaignId: scopeCampaignId } : {}),
      },
      ...(since ? { postedAt: { gte: since } } : {}),
    },
    select: {
      viewCount: true,
      platform: true,
      postedAt: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  return posts as unknown as MoneyFreePostRow[];
}

/**
 * MONEY-FREE per-period rollup: total-reach views + de-duped video count for
 * posts whose `postedAt` falls in [start, end). Mirrors the views/video half of
 * the leader `periodTotals` (a cross-posted UnifiedVideo counts once; standalone
 * posts count individually; views are total reach across every post) — but it
 * computes NO pay. Exported for the per-campaign analytics composer.
 */
export function moneyFreePeriodTotals(
  posts: readonly MoneyFreePostRow[],
  start: Date,
  end: Date,
): { videos: number; views: number } {
  const videoGroups = new Set<string>(); // `${userId}::${uvId}`
  let standaloneVideoCount = 0;
  let totalViews = 0;
  for (const p of posts) {
    if (!p.postedAt) continue;
    if (p.postedAt < start || p.postedAt >= end) continue;
    totalViews += p.viewCount ?? 0;
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) videoGroups.add(`${p.connectedAccount.userId}::${uvId}`);
    else standaloneVideoCount += 1;
  }
  return { videos: standaloneVideoCount + videoGroups.size, views: totalViews };
}

/**
 * MONEY-FREE ALL-TIME rollup: total-reach views + de-duped video count across
 * EVERY post — including posts with a null `postedAt`. This deliberately does
 * NOT filter on `postedAt`, so it counts the SAME set the leaderboard counts
 * (`aggregateMemberViewStats` + the per-member post scan both include
 * null-dated posts for all-time totals). The windowed
 * {@link moneyFreePeriodTotals} still requires `postedAt` because a null-dated
 * post cannot be placed in a time window — but the hero headline must match the
 * leaderboard sum, so the all-time totals include them here. Exported for the
 * per-campaign analytics composer.
 */
export function moneyFreeAllTimeTotals(
  posts: readonly MoneyFreePostRow[],
): { videos: number; views: number } {
  const videoGroups = new Set<string>(); // `${userId}::${uvId}`
  let standaloneVideoCount = 0;
  let totalViews = 0;
  for (const p of posts) {
    totalViews += p.viewCount ?? 0;
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) videoGroups.add(`${p.connectedAccount.userId}::${uvId}`);
    else standaloneVideoCount += 1;
  }
  return { videos: standaloneVideoCount + videoGroups.size, views: totalViews };
}

/**
 * MONEY-FREE trends (visuals 1, 2, 4) for the member view: views-by-platform,
 * posting cadence, and new-members over the window. The leader's earnings band
 * (visual 3) is OMITTED — no pay is read or computed. Reuses the leader's pure
 * series builders so the numbers reconcile.
 */
export async function aggregateMemberTrends(
  memberIds: readonly string[],
  window: DashboardWindow,
  communityId: string,
): Promise<MemberTrendsData> {
  const days = windowDays(window);
  const start = startOfWindow(days);
  const dayKeys = dayKeysInWindow(start);

  const [posts, newMembers] = await Promise.all([
    fetchMoneyFreePosts(memberIds, start),
    buildNewMembers(communityId, start, dayKeys),
  ]);

  return {
    window,
    viewsByPlatform: buildViewsByPlatform(
      posts as unknown as PlatformPostRow[],
      dayKeys,
    ),
    cadence: buildCadence(posts as unknown as PlatformPostRow[], dayKeys),
    newMembers,
  };
}

/**
 * MONEY-FREE hero KPIs (visual 16) for the member view: all-time Members /
 * Videos / Views totals + a trailing-30d-vs-prior-30d delta on each. The
 * leader's Earnings KPI is OMITTED — no pay column is selected, no pay is ever
 * computed. Reach + video counts reconcile with the leader hero (same de-dup,
 * same total-reach basis).
 *
 * The all-time Views/Videos headline counts EVERY post — including ones with a
 * null `postedAt` — so it equals the leaderboard sum for the same member
 * (`aggregateMemberLeaderboard` / `aggregateMemberViewStats` also count
 * null-dated posts for all-time totals). Only the trailing-30d deltas require a
 * `postedAt` (a null-dated post cannot be bucketed into a time window).
 */
export async function aggregateMemberHeroKpis(
  memberIds: readonly string[],
  communityId: string,
): Promise<MemberHeroKpis> {
  const now = new Date();
  const start30 = utcDaysAgo(30);
  const start60 = utcDaysAgo(60);

  const [allPosts, recentPosts, memberships] = await Promise.all([
    fetchMoneyFreePosts(memberIds),
    fetchMoneyFreePosts(memberIds, start60),
    prisma.brandMembership.findMany({
      where: { brandId: communityId },
      select: { joinedAt: true },
    }),
  ]);

  // All-time totals (de-duped across the entire set). Counts EVERY post,
  // including null-`postedAt` ones, so the hero Views/Videos headline equals
  // the leaderboard sum for the same member (the leaderboard's
  // `aggregateMemberViewStats` + per-member scan both count null-dated posts
  // for all-time totals).
  const allTime = moneyFreeAllTimeTotals(allPosts);

  // Members.
  const totalMembers = memberships.length;
  let membersCurrent = 0;
  let membersPrevious = 0;
  for (const m of memberships) {
    if (!m.joinedAt) continue;
    if (m.joinedAt >= start30 && m.joinedAt < now) membersCurrent += 1;
    else if (m.joinedAt >= start60 && m.joinedAt < start30) membersPrevious += 1;
  }

  // Videos / views deltas over current vs prior 30d.
  const current = moneyFreePeriodTotals(recentPosts, start30, now);
  const previous = moneyFreePeriodTotals(recentPosts, start60, start30);

  return {
    totalMembers,
    totalVideos: allTime.videos,
    totalViews: allTime.views,
    deltas: {
      members: makeDelta(membersCurrent, membersPrevious),
      videos: makeDelta(current.videos, previous.videos),
      views: makeDelta(current.views, previous.views),
    },
  };
}
