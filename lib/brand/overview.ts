/**
 * BRAND OVERVIEW aggregation — the range-filterable hero metrics behind
 * `GET /api/brand/overview` (Videos · Views · Audience · Payouts, each with a
 * per-platform IG/TT/YT split; the CPM tile derives client-side from the
 * ranged paid ÷ views).
 *
 * Server-only: imports `prisma` — never pull this into a client bundle. The
 * client imports the types from `lib/brand/overview-types.ts` instead.
 *
 * Conventions (shared with the dashboard aggregations):
 *  - BRAND scope (#244 leak guard): every PlatformPost/ConnectedAccount read
 *    is pinned to accounts on THIS brand's own campaigns
 *    (`connectedAccount.campaign.brandId === brandId`), so a creator shared
 *    with another brand never leaks that brand's reach here.
 *  - Windowing is on `postedAt` (UTC). All-time applies no filter, so it
 *    includes legacy null-`postedAt` posts — matching the content donut /
 *    leaderboard all-time totals. Windowed ranges naturally exclude them (a
 *    null-dated post can't be placed in a window).
 *  - Videos de-dupe per UnifiedVideo; views are TOTAL REACH (each platform
 *    copy counts) — both reuse the content.ts rollups so the numbers
 *    reconcile with the rest of the brand dashboard by construction.
 *  - Payouts sum the brand's Payment rows IN DECIMAL (never float math on
 *    money) and serialize via `toNum` at the boundary. Settled = SENT or
 *    CONFIRMED; pending = PENDING or APPROVED; FAILED is excluded.
 *  - Trailing day/week/month ranges also report a current-vs-prior-window
 *    delta (same `makeDelta` semantics as the hero KPIs). All-time, custom
 *    and cycle ranges return `deltas: null` — they have no meaningful prior
 *    period.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import {
  buildPlatformViews,
  buildPlatformVideos,
} from "@/lib/community/dashboard/content";
import { makeDelta } from "@/lib/community/dashboard/trends";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import {
  countQualifiedVideos,
  type QualifiedVideoCampaignConfig,
} from "@/lib/brand/qualified-videos";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";
import type {
  BrandOverviewData,
  BrandOverviewRange,
  OverviewCycleOption,
  OverviewDeltas,
  OverviewMetric,
  OverviewPayouts,
  OverviewPlatformSplit,
  QualifiedVideosMetric,
} from "@/lib/brand/overview-types";

/** Max pay cycles returned for the Cycle ▾ dropdown (payload cap). */
export const OVERVIEW_MAX_CYCLES = 24;

/** A resolved `[gte, lte]` `postedAt` window; both sides optional. */
export interface OverviewWindow {
  gte?: Date;
  lte?: Date;
}

/** Inputs for {@link aggregateBrandOverview}. */
export interface BrandOverviewQuery {
  brandId: string;
  memberIds: readonly string[];
  range: BrandOverviewRange;
  /** Already-resolved window (route owns range→window resolution, including
   *  cycle bounds), applied to `postedAt` / `Payment.createdAt`. */
  window: OverviewWindow;
  /** Set when `range === "cycle"` — payouts then scope to the cycle's own
   *  Payment rows (`payCycleId`) rather than a `createdAt` window, because
   *  a cycle's payouts are created at close time, AFTER its period ends. */
  cycleId?: string | null;
  /** Injectable clock for deterministic trailing-window tests. */
  now?: Date;
}

/** Minimal PlatformPost row the overview rollups need. */
interface OverviewPostRow {
  id: string;
  platform: DashboardPlatform;
  viewCount: number;
  postedAt: Date | null;
  unifiedVideoId: string | null;
  /** Non-null = marked irrelevant. Only the qualifiedVideos rollup (brand
   *  lens, opt-in via the `campaign` param) reads this — Videos/Views keep
   *  counting a marked-irrelevant post exactly as before. */
  markedIrrelevantAt: Date | null;
}

/** Zeroed per-platform split (every key present so chips render 0, not gaps). */
function emptySplit(): OverviewPlatformSplit {
  return { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 };
}

/** Zeroed metric for the no-members / empty-range paths. */
function emptyMetric(): OverviewMetric {
  return { total: 0, byPlatform: emptySplit() };
}

/**
 * Roll a row set up into the videos + views metrics via the SHARED content.ts
 * builders (de-duped videos per UnifiedVideo; views = total reach). The views
 * total sums EVERY row, matching the dashboard's total-reach convention; the
 * per-platform chips now carry all four split platforms (IG/TT/YT/FB), so the
 * headline equals the sum of its chips.
 */
function rollupPosts(rows: readonly OverviewPostRow[]): {
  videos: OverviewMetric;
  views: OverviewMetric;
} {
  const { platformVideos, totalVideosDeduped } = buildPlatformVideos(rows);
  const videosSplit = emptySplit();
  for (const slice of platformVideos) videosSplit[slice.platform] = slice.videos;

  const viewsSplit = emptySplit();
  for (const slice of buildPlatformViews(rows)) {
    viewsSplit[slice.platform] = slice.views;
  }
  const totalViews = rows.reduce((sum, r) => sum + r.viewCount, 0);

  return {
    videos: { total: totalVideosDeduped, byPlatform: videosSplit },
    views: { total: totalViews, byPlatform: viewsSplit },
  };
}

/**
 * Fetch the org-scoped PlatformPost rows for `[since?, lte?]`. `since` may
 * predate the visible window (trailing ranges fetch the prior window too, for
 * the delta) — the caller partitions. `scopeBrandId` pins the read to one
 * brand's campaign accounts (#244); omit it for the community lens (every
 * member account counts, across all their campaigns).
 */
async function fetchOverviewPosts(
  memberIds: readonly string[],
  since: Date | undefined,
  lte: Date | undefined,
  scopeBrandId?: string,
): Promise<OverviewPostRow[]> {
  if (memberIds.length === 0) return [];
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: { in: [...memberIds] },
        disconnectedAt: null,
        // BRAND scope (#244): only accounts on this brand's own campaigns.
        ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
      },
      ...(since || lte
        ? {
            postedAt: {
              ...(since ? { gte: since } : {}),
              ...(lte ? { lte } : {}),
            },
          }
        : {}),
    },
    select: {
      id: true,
      platform: true,
      viewCount: true,
      postedAt: true,
      markedIrrelevantAt: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  return posts.map((p) => ({
    id: p.id,
    platform: p.platform as DashboardPlatform,
    viewCount: p.viewCount ?? 0,
    postedAt: p.postedAt,
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    markedIrrelevantAt: p.markedIrrelevantAt,
  }));
}

/**
 * Sum CURRENT follower counts across the org's live connected accounts —
 * a point-in-time snapshot (follower history isn't stored), so it does NOT
 * vary with the selected range. Null `followersCount` coalesces to 0; only
 * the four split platforms count toward the total so the headline always
 * equals the sum of its chips. `scopeBrandId` pins the read to one brand's
 * campaign accounts (#244); omit for the community lens.
 */
async function aggregateAudience(
  memberIds: readonly string[],
  scopeBrandId?: string,
): Promise<OverviewMetric> {
  if (memberIds.length === 0) return emptyMetric();
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: { in: [...memberIds] },
      disconnectedAt: null,
      // BRAND scope (#244): only accounts on this brand's own campaigns.
      ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
    },
    select: { platform: true, followersCount: true },
  });

  const split = emptySplit();
  for (const acc of accounts) {
    const platform = acc.platform as DashboardPlatform;
    if (platform in split) {
      split[platform] += acc.followersCount ?? 0;
    }
  }
  return {
    total: split.INSTAGRAM + split.TIKTOK + split.YOUTUBE + split.FACEBOOK,
    byPlatform: split,
  };
}

/**
 * Sum the brand's Payment rows for the range into paid/pending — IN DECIMAL
 * (money is never float-summed), serialized via `toNum` at the return
 * boundary.
 *
 * Scoping: a cycle range filters on `payCycleId` (a cycle's payouts are
 * created at close time, after its period — a `createdAt` window would miss
 * them); every other range windows on `createdAt`.
 */
async function aggregatePayouts(
  brandId: string,
  window: OverviewWindow,
  cycleId: string | null,
): Promise<OverviewPayouts> {
  const payments = await prisma.payment.findMany({
    where: {
      brandId,
      ...(cycleId
        ? { payCycleId: cycleId }
        : window.gte || window.lte
          ? {
              createdAt: {
                ...(window.gte ? { gte: window.gte } : {}),
                ...(window.lte ? { lte: window.lte } : {}),
              },
            }
          : {}),
    },
    select: { amount: true, status: true },
  });

  let paid = new Prisma.Decimal(0);
  let pending = new Prisma.Decimal(0);
  for (const p of payments) {
    if (p.status === "SENT" || p.status === "CONFIRMED") {
      paid = paid.add(p.amount);
    } else if (p.status === "PENDING" || p.status === "APPROVED") {
      pending = pending.add(p.amount);
    }
    // FAILED: counted in neither (the money never moved and isn't committed).
  }
  return {
    total: toNum(paid.add(pending)),
    paid: toNum(paid),
    pending: toNum(pending),
  };
}

/**
 * Community LEADER-only payouts rollup: total $ paid to ALL community members.
 * Members earn from brands (the community org never pays), so this sums Payment
 * by `creatorId IN memberIds` — NOT by a brandId. Same paid/pending split as the
 * brand rollup; windowed on `createdAt` (community has no pay cycles). This is
 * the one money figure the community lens surfaces, and only to the leader.
 */
export async function aggregateCommunityPayouts(
  memberIds: readonly string[],
  window: OverviewWindow,
): Promise<OverviewPayouts> {
  if (memberIds.length === 0) return { total: 0, paid: 0, pending: 0 };
  const payments = await prisma.payment.findMany({
    where: {
      creatorId: { in: [...memberIds] },
      ...(window.gte || window.lte
        ? {
            createdAt: {
              ...(window.gte ? { gte: window.gte } : {}),
              ...(window.lte ? { lte: window.lte } : {}),
            },
          }
        : {}),
    },
    select: { amount: true, status: true },
  });

  let paid = new Prisma.Decimal(0);
  let pending = new Prisma.Decimal(0);
  for (const p of payments) {
    if (p.status === "SENT" || p.status === "CONFIRMED") {
      paid = paid.add(p.amount);
    } else if (p.status === "PENDING" || p.status === "APPROVED") {
      pending = pending.add(p.amount);
    }
  }
  return {
    total: toNum(paid.add(pending)),
    paid: toNum(paid),
    pending: toNum(pending),
  };
}

/**
 * List the brand's pay cycles for the "Cycle ▾" dropdown: current (OPEN)
 * cycles first, then past ones, each group newest-first by `periodEnd`.
 * Capped at {@link OVERVIEW_MAX_CYCLES}.
 */
export async function listBrandPayCycleOptions(
  brandId: string,
): Promise<OverviewCycleOption[]> {
  const cycles = await prisma.payCycle.findMany({
    where: { brandId },
    orderBy: { periodEnd: "desc" },
    take: OVERVIEW_MAX_CYCLES,
    select: {
      id: true,
      periodStart: true,
      periodEnd: true,
      status: true,
      campaign: { select: { name: true } },
    },
  });

  const serialize = (c: (typeof cycles)[number]): OverviewCycleOption => ({
    id: c.id,
    campaignName: c.campaign?.name ?? null,
    periodStart: c.periodStart.toISOString(),
    periodEnd: c.periodEnd.toISOString(),
    status: c.status as OverviewCycleOption["status"],
  });

  // OPEN ("current") first, then the rest — each keeps periodEnd-desc order.
  return [
    ...cycles.filter((c) => c.status === "OPEN").map(serialize),
    ...cycles.filter((c) => c.status !== "OPEN").map(serialize),
  ];
}

/** Inputs for {@link aggregateOverviewCore} — the money-free metric lanes. */
export interface OverviewCoreQuery {
  memberIds: readonly string[];
  range: BrandOverviewRange;
  /** Already-resolved `postedAt` window (the route owns range→window). */
  window: OverviewWindow;
  /** BRAND scope (#244) — omit for the community lens (all member accounts). */
  scopeBrandId?: string;
  /**
   * BRAND-ONLY: the campaign to gate the `qualifiedVideos` rollup on. Omit
   * for the community lens — there is no single campaign to gate on, so no
   * `qualifiedVideos` field is computed or returned (see the overload below).
   */
  campaign?: QualifiedVideoCampaignConfig;
  /** Injectable clock for deterministic trailing-window tests. */
  now?: Date;
}

/** The money-free overview metric bundle shared by both org lenses. */
export interface OverviewCoreResult {
  start: string | null;
  end: string | null;
  videos: OverviewMetric;
  views: OverviewMetric;
  audience: OverviewMetric;
  deltas: OverviewDeltas | null;
}

/**
 * Build the MONEY-FREE ranged overview metrics (videos · views · audience ·
 * deltas) shared by the brand AND community Overview bands. Trailing ranges
 * (`day`/`week`/`month`: a `gte` with no `lte`) fetch ONE post set spanning
 * the prior window too, then partition in memory — so the delta costs no
 * second query. Payouts/cycles (brand-only money lanes) are layered on by
 * {@link aggregateBrandOverview}; they never enter this core.
 *
 * Passing `query.campaign` (brand-only) additionally computes
 * `qualifiedVideos` off the SAME already-fetched current-window rows (no
 * second query, no per-row fan-out) — the overload below types that result
 * with the extra field ONLY when a campaign was passed, so the community
 * caller (which never passes one) keeps a `qualifiedVideos`-free result type.
 */
export async function aggregateOverviewCore(
  query: OverviewCoreQuery & { campaign: QualifiedVideoCampaignConfig },
): Promise<OverviewCoreResult & { qualifiedVideos: QualifiedVideosMetric }>;
export async function aggregateOverviewCore(
  query: OverviewCoreQuery,
): Promise<OverviewCoreResult>;
export async function aggregateOverviewCore(
  query: OverviewCoreQuery,
): Promise<OverviewCoreResult & { qualifiedVideos?: QualifiedVideosMetric }> {
  const { memberIds, range, window, scopeBrandId, campaign } = query;
  const now = query.now ?? new Date();

  // Trailing ranges have an open-ended `gte` window; widen the fetch to cover
  // the equal-length prior window for the delta partition.
  const deltaEligible =
    (range === "day" || range === "week" || range === "month") &&
    window.gte !== undefined;
  const fetchSince =
    deltaEligible && window.gte
      ? new Date(window.gte.getTime() - (now.getTime() - window.gte.getTime()))
      : window.gte;

  const [rows, audience] = await Promise.all([
    fetchOverviewPosts(memberIds, fetchSince, window.lte, scopeBrandId),
    aggregateAudience(memberIds, scopeBrandId),
  ]);

  // Partition into the visible window vs the prior window (trailing ranges
  // only — for every other range the fetch IS the visible window).
  const currentRows =
    deltaEligible && window.gte
      ? rows.filter((r) => r.postedAt !== null && r.postedAt >= window.gte!)
      : rows;

  const { videos, views } = rollupPosts(currentRows);

  let deltas: OverviewDeltas | null = null;
  if (deltaEligible && window.gte) {
    const priorRows = rows.filter(
      (r) => r.postedAt !== null && r.postedAt < window.gte!,
    );
    const prior = rollupPosts(priorRows);
    deltas = {
      videos: makeDelta(videos.total, prior.videos.total),
      views: makeDelta(views.total, prior.views.total),
    };
  }

  const result: OverviewCoreResult & { qualifiedVideos?: QualifiedVideosMetric } = {
    start: window.gte ? window.gte.toISOString() : null,
    end: window.lte ? window.lte.toISOString() : null,
    videos,
    views,
    audience,
    deltas,
  };

  if (campaign) {
    result.qualifiedVideos = {
      total: countQualifiedVideos(currentRows, campaign),
      viewMinimum: campaign.basePayMinViews,
    };
  }

  return result;
}

/**
 * Build the ranged overview metrics (everything except the `cycles` list,
 * which the route fetches in parallel via {@link listBrandPayCycleOptions}).
 *
 * The money-free lanes run through the shared {@link aggregateOverviewCore}
 * (brand-scoped); payouts layer on top. A memberless brand short-circuits the
 * post + audience reads (zeroed metrics) but still reports payouts: Payment
 * rows are brand-keyed and survive a creator leaving.
 *
 * `qualifiedVideos` is gated on THIS brand's one campaign
 * (getOrCreateBrandCampaign — "Each brand has exactly one ongoing campaign",
 * the same source every other brand route resolves its campaign through).
 * That lookup runs in parallel with payouts, then feeds `aggregateOverviewCore`
 * — one extra O(1) indexed query, not a per-row fan-out.
 */
export async function aggregateBrandOverview(
  query: BrandOverviewQuery,
): Promise<Omit<BrandOverviewData, "cycles">> {
  const { brandId, memberIds, range, window } = query;
  const cycleId = query.cycleId ?? null;

  const [campaign, payouts] = await Promise.all([
    getOrCreateBrandCampaign(brandId),
    aggregatePayouts(brandId, window, cycleId),
  ]);

  const core = await aggregateOverviewCore({
    memberIds,
    range,
    window,
    scopeBrandId: brandId,
    now: query.now,
    campaign: {
      basePayMinViews: campaign.basePayMinViews,
      viewAggregationMode: campaign.viewAggregationMode,
    },
  });

  return {
    range,
    cycleId,
    payouts,
    ...core,
  };
}
