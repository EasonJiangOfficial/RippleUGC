/**
 * Projected income for ONE creator — DISPLAY ONLY (never feeds payouts).
 *
 * `buildProjection` used to live inside app/api/finances/route.ts, where only
 * the creator's own finances page could reach it. It is here so the finances
 * page and the daily Discord rundown run the SAME function over the SAME
 * inputs (one exception: the digest reads live deals only, so a deal archived
 * this month counts on the page and not in the digest): a second copy of this math would eventually disagree with the number
 * the creator reads on their earnings page, and a projection that disagrees
 * with itself is worse than no projection.
 *
 * The formulas themselves stay in lib/finances/projection.ts (maxPosts × base
 * pay, per campaign: a flat 30 days for a MONTH, otherwise the days the
 * campaign existed inside the window). This module only
 * loads data and applies the single roundCents at the boundary.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { toNum, roundCents } from "@/lib/money";
import { resolveEffectivePayFields } from "@/lib/pay-overrides";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import {
  maxPostsForMonth,
  maxPostsForPeriod,
  projectedEarnings,
  spreadMonthTotal,
  projectedPerBucket,
  tileBucketWindows,
  type BucketProjectionLine,
  type PeriodWindow,
} from "@/lib/finances/projection";
import { utcStartOfDay, utcEndOfDay } from "@/lib/date-utc";

//
// Additive payload computed only when the client sends `projGranularity`
// (+ `projStart`/`projEnd` for bounded granularities). All formulas live in
// lib/finances/projection.ts — see its docstring for the maxPosts source
// decision (Campaign.dailyVideos × days the campaign existed in the period)
// and the per-bucket chart series. This route only loads data and applies the
// single roundCents at the boundary, matching the rest of the payload.

/** Accepted `projGranularity` values ("all" = per-campaign lifetime). */
export const PROJ_GRANULARITIES = [
  "day",
  "week",
  "month",
  "year",
  "custom",
  "all",
] as const;
export type ProjGranularity = (typeof PROJ_GRANULARITIES)[number];

export interface ProjectionCampaignLine {
  campaignId: string;
  campaignName: string;
  /** Override-resolved base pay per post for THIS creator (null = no base pay). */
  basePayPerPost: number | null;
  /** Campaign.dailyVideos — the documented maxPosts/day source. */
  maxPostsPerDay: number;
  /** dailyVideos × 30 for a month; else × days the campaign existed in the period. */
  maxPosts: number;
  /** Canonical CURRENT earnings for the window (same number as campaignEarnings). */
  current: number;
  /** maxPosts × base pay (bonuses/CPM deliberately excluded — see lib docs). */
  projected: number;
}

/** One chart bucket of the projected series (lib tileBucketWindows tiling). */
export interface ProjectionBucket {
  /** ISO instant the bucket starts at (inclusive). */
  start: string;
  /** ISO last instant of the bucket (end-of-period convention). */
  end: string;
  /** Σ campaigns' dailyVideos × basePay × active days in this bucket. */
  projected: number;
}

export interface ProjectionPayload {
  granularity: ProjGranularity;
  byCampaign: ProjectionCampaignLine[];
  /**
   * The chart's projected series: weekly windows tiling the requested period
   * (projectedPerBucket). Empty for granularity "all" — an unbounded period
   * has no buckets, and the client omits the projected line.
   */
  buckets: ProjectionBucket[];
  totals: {
    projected: number;
    maxPosts: number;
  };
}

/** The extra campaign fields the projection needs (additive select below). */
export interface ProjectionCampaignSource {
  id: string;
  name: string;
  brandId: string | null;
  /** Replica → master link; `resolveOverride` hops through it before the
   *  brand+name fallback, so every caller must select it. */
  masterCampaignId?: string | null;
  /** A master is a template, never a deal: a MONTH never projects it. */
  isMaster?: boolean;
  createdAt: Date;
  dailyVideos: number;
  archivedAt: Date | null;
  paymentPerVideo: Prisma.Decimal | null;
  basePayMinViews: number;
  viewBonuses: Prisma.JsonValue | null;
  viewBonusMode: string;
  cpmRate: Prisma.Decimal | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: Prisma.JsonValue | null;
  cpmMode: string;
  cpmMinViews: number | null;
  tierEvaluationMode: string;
}

/**
 * Build the display-only projection payload. Pure math lives in
 * lib/finances/projection.ts; this helper resolves per-creator overrides and
 * applies the single roundCents at the boundary.
 */
export async function buildProjection(opts: {
  userId: string;
  campaigns: ProjectionCampaignSource[];
  granularity: ProjGranularity;
  projStart: Date | null;
  projEnd: Date | null;
  /** campaignId → canonical CURRENT total for the window (already rounded). */
  currentByCampaign: Map<string, number>;
  now: Date;
}): Promise<ProjectionPayload> {
  const { userId, granularity, projStart, projEnd, currentByCampaign, now } =
    opts;

  // Archived campaigns can't accept posts after their archive instant. A
  // BOUNDED window (a month, a week, a custom range; past or still open)
  // counts every deal live in it, up to that instant, so the window never
  // reads earned > projected for a deal archived inside it: its earnings
  // count in the CURRENT view, and now its days before archiving count in
  // the projection too. "all" (lifetime) keeps skipping archived deals. The
  // Discord digest queries live deals only, so it is unchanged, and in a
  // month with an archived deal it reads LOWER than /finances. Every bounded
  // caller changes with this: the campaign page's outlook (month), and the
  // /finances Projected lens on any bounded period. A MONTH counts such a
  // deal for the flat 30 days (owner, 2026-10-21); other windows count its
  // days up to the archive, rounded to whole days (countPeriodDays).
  const boundedWindow =
    granularity !== "all" && projStart !== null && projEnd !== null;
  // A MONTH also drops master templates (#1828), on every month surface, so
  // /finances This Month, the calendar and the Discord digest share one scope.
  const campaigns = opts.campaigns.filter(
    (c) =>
      !(granularity === "month" && c.isMaster) &&
      (c.archivedAt === null ||
        (boundedWindow && c.archivedAt.getTime() > projStart!.getTime())),
  );

  // Per-creator payment overrides — keyed brand-wide exactly like the
  // snapshot path (lib/sync/campaign-pay-snapshot.ts): each brand has ONE
  // master campaign row and the override hangs off it; orderBy keeps the
  // pick deterministic if data ever drifts.
  const brandIds = [
    ...new Set(
      campaigns.map((c) => c.brandId).filter((b): b is string => b !== null),
    ),
  ];
  const overrides =
    brandIds.length > 0
      ? await prisma.creatorPaymentOverride.findMany({
          where: {
            creatorId: userId,
            campaign: { brandId: { in: brandIds } },
          },
          orderBy: { createdAt: "asc" },
          include: {
            campaign: { select: { id: true, brandId: true, name: true } },
          },
        })
      : [];
  // Keyed by the override's OWN campaign id (its master row) plus a
  // brand+name fallback — brands can now own several masters, so a plain
  // brand-wide pick could price one master's campaigns with another's
  // override (verification-sweep HIGH; mirrors campaign-pay-snapshot).
  const overrideByCampaignId = new Map<string, (typeof overrides)[number]>();
  const overrideByBrandName = new Map<string, (typeof overrides)[number]>();
  const overridesByBrand = new Map<string, (typeof overrides)[number][]>();
  for (const o of overrides) {
    if (!overrideByCampaignId.has(o.campaignId)) {
      overrideByCampaignId.set(o.campaignId, o);
    }
    const b = o.campaign.brandId;
    if (b) {
      const nameKey = `${b}::${o.campaign.name}`;
      if (!overrideByBrandName.has(nameKey)) overrideByBrandName.set(nameKey, o);
      const list = overridesByBrand.get(b) ?? [];
      list.push(o);
      overridesByBrand.set(b, list);
    }
  }
  const resolveOverride = (c: {
    id: string;
    brandId: string | null;
    masterCampaignId?: string | null;
    name: string;
  }) => {
    if (!c.brandId) return null;
    return (
      overrideByCampaignId.get(c.id) ??
      (c.masterCampaignId
        ? overrideByCampaignId.get(c.masterCampaignId)
        : null) ??
      overrideByBrandName.get(`${c.brandId}::${c.name}`) ??
      // Brand-wide only when unambiguous (single override for the brand).
      ((overridesByBrand.get(c.brandId)?.length ?? 0) === 1
        ? overridesByBrand.get(c.brandId)![0]
        : null)
    );
  };

  const byCampaign: ProjectionCampaignLine[] = [];
  // Per-campaign inputs for the chart's per-bucket projected series — filled
  // by the same loop that computes the headline lines so both use the SAME
  // override-resolved base pay.
  const bucketLines: BucketProjectionLine[] = [];
  // A MONTH spreads each deal's own flat-30 total (spreadMonthTotal).
  const monthLines: Parameters<typeof spreadMonthTotal>[1][number][] = [];
  let totalProjected = new Prisma.Decimal(0);
  let totalMaxPosts = 0;

  for (const c of campaigns) {
    const effective = resolveEffectivePayFields(
      {
        paymentPerVideo: c.paymentPerVideo,
        basePayMinViews: c.basePayMinViews,
        viewBonuses: c.viewBonuses ?? null,
        viewBonusMode: c.viewBonusMode,
        cpmRate: c.cpmRate ?? null,
        cpmViewUnit: c.cpmViewUnit ?? 1000,
        cpmCapViews: c.cpmCapViews ?? null,
        cpmTiers: c.cpmTiers ?? null,
        cpmMode: c.cpmMode ?? "ADD",
        cpmMinViews: c.cpmMinViews ?? null,
        tierEvaluationMode: c.tierEvaluationMode ?? "PER_VIDEO",
      },
      resolveOverride(c),
    );
    const basePay = effective.paymentPerVideo;

    // "all" projects each campaign over its own lifetime (whole UTC days so a
    // campaign created today still counts as 1 day, never 0).
    const period: PeriodWindow =
      granularity === "all"
        ? { start: utcStartOfDay(c.createdAt), end: utcEndOfDay(now) }
        : { start: projStart!, end: projEnd! };
    // A MONTH is base pay × daily target × a flat 30 days (projection.ts).
    const maxPosts = (granularity === "month" ? maxPostsForMonth : maxPostsForPeriod)({
      dailyVideos: c.dailyVideos,
      period,
      campaignCreatedAt: c.createdAt,
      campaignArchivedAt: c.archivedAt,
    });
    const projectedDec = projectedEarnings(basePay, maxPosts);

    totalProjected = totalProjected.plus(projectedDec);
    totalMaxPosts += maxPosts;

    bucketLines.push({
      dailyVideos: c.dailyVideos,
      basePayPerPost: basePay,
      campaignCreatedAt: c.createdAt,
      campaignArchivedAt: c.archivedAt,
    });
    monthLines.push({
      projected: projectedDec,
      campaignCreatedAt: c.createdAt,
      campaignArchivedAt: c.archivedAt,
    });
    byCampaign.push({
      campaignId: c.id,
      campaignName: c.name,
      basePayPerPost:
        basePay === null ? null : roundCents(toNum(basePay)),
      maxPostsPerDay: c.dailyVideos,
      maxPosts,
      current: currentByCampaign.get(c.id) ?? 0,
      projected: roundCents(toNum(projectedDec)),
    });
  }
  byCampaign.sort((a, b) => b.projected - a.projected);

  // The chart's projected series: weekly windows tiling the bounded period,
  // each carrying the SAME formula prorated to its window. A MONTH spreads
  // each deal's flat-30 total over the weeks that deal existed in, so the
  // bars sum to the headline and never precede a deal's creation. "all"
  // has no period bound — no buckets, and the client omits the projected line.
  const bucketWindows =
    granularity === "all"
      ? []
      : tileBucketWindows({ start: projStart!, end: projEnd! });
  const bucketValues =
    granularity === "month"
      ? spreadMonthTotal(bucketWindows, monthLines)
      : projectedPerBucket(bucketWindows, bucketLines);
  const buckets: ProjectionBucket[] = bucketValues.map((dec, i) => ({
    start: bucketWindows[i].start.toISOString(),
    end: bucketWindows[i].end.toISOString(),
    projected: roundCents(toNum(dec)),
  }));

  return {
    granularity,
    byCampaign,
    buckets,
    totals: {
      projected: roundCents(toNum(totalProjected)),
      maxPosts: totalMaxPosts,
    },
  };
}

// ─── One creator's projection, for surfaces outside the finances route ───────

/** The campaign columns `buildProjection` reads. Exported so every caller
 *  selects the SAME shape instead of hand-listing fields that drift. */
export const PROJECTION_CAMPAIGN_SELECT = {
  id: true,
  name: true,
  brandId: true,
  masterCampaignId: true,
  isMaster: true,
  createdAt: true,
  dailyVideos: true,
  archivedAt: true,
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
  tierEvaluationMode: true,
} as const;

export interface CreatorIncomeProjection {
  /** Projected income for the whole current UTC calendar month, in dollars. */
  readonly monthly: number;
  /** Projected income for today (its own single-day window, NOT monthly/30). */
  readonly daily: number;
}

/**
 * Projected income for ONE creator, month and day, via the SAME
 * `buildProjection` the creator's finances page calls.
 *
 * NOT a forecast. It is the theoretical ceiling the finances page already
 * shows: `dailyVideos × base pay per video × 30` for the month (a flat 30
 * days, owner 2026-10-21), and over today's own window for the day. Bonuses
 * and CPM are excluded (they
 * would need a view forecast we do not have). Callers must label it honestly.
 *
 * Returns null when the number is UNDERIVABLE — no creator campaigns at all,
 * or not one of them has a base pay rate. Callers omit the line in that case;
 * they must never print $0, which would read as "you will earn nothing".
 * A campaign that HAS a rate but no posting cadence is a real $0 and is kept.
 *
 * `daily` is computed over today's own UTC window rather than monthly/30, so a
 * campaign created today counts the day it actually exists.
 *
 * `scopeBrandId` restricts the projection to ONE brand's deals, the same way
 * the brand digest scopes views and videos-due (see
 * `getVideosDueTodayByBrand`). A brand surface must never print another
 * brand's rates. Omit it for the community/global number.
 */
export async function projectCreatorIncome(
  creatorId: string,
  now: Date = new Date(),
  scopeBrandId?: string,
): Promise<CreatorIncomeProjection | null> {
  const rows = await prisma.campaign.findMany({
    where: {
      userId: creatorId,
      archivedAt: null,
      ...(scopeBrandId ? { brandId: scopeBrandId } : {}),
    },
    select: PROJECTION_CAMPAIGN_SELECT,
    orderBy: { name: "asc" },
  });
  // Same creator scope as the calendar: the org ROOT program row is the
  // brand's own campaign, and a master is a template (#1828). Neither is a
  // deal the creator posts to, so neither is projected, month or day.
  const campaigns = rows.filter(
    (c) =>
      !c.isMaster &&
      !isOrgRootBrandCampaign({ userId: creatorId, brandId: c.brandId }),
  );
  if (campaigns.length === 0) return null;

  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const monthEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 1,
  );
  const empty = new Map<string, number>();
  const [month, day] = await Promise.all([
    buildProjection({
      userId: creatorId,
      campaigns,
      granularity: "month",
      projStart: monthStart,
      projEnd: monthEnd,
      currentByCampaign: empty,
      now,
    }),
    buildProjection({
      userId: creatorId,
      campaigns,
      granularity: "day",
      projStart: utcStartOfDay(now),
      projEnd: utcEndOfDay(now),
      currentByCampaign: empty,
      now,
    }),
  ]);

  // No base pay rate anywhere → underivable, not zero.
  if (month.byCampaign.every((line) => line.basePayPerPost === null)) {
    return null;
  }
  return { monthly: month.totals.projected, daily: day.totals.projected };
}
