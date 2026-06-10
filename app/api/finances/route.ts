/**
 * GET /api/finances — earnings data for the authenticated user
 *
 * Calculates earnings from ALL synced PlatformPosts on connected accounts
 * linked to campaigns with payment settings. Videos matched across platforms
 * (via UnifiedVideo) are grouped and paid ONCE on the best (most-viewed)
 * platform.
 *
 * Pay rates are read from the per-PlatformPost SNAPSHOT fields (locked in at
 * sync time) so changes to a campaign's payment settings only affect newly-
 * synced posts. Manual overrides on any post short-circuit the calculation.
 *
 * Totals use the CANONICAL aggregate pay model (lib/pay-aggregate.ts) — the
 * same math the pay cycle pays out: per-video gated base pay + per-video CPM,
 * plus ONE aggregate view bonus per campaign matched on the summed
 * non-excluded best-platform views. The bonus is NEVER applied per video
 * (Codex MEDIUM, PR #280); it is exposed as its own per-campaign line in
 * `campaignEarnings`.
 *
 * Dates: a cross-platform group has ONE canonical date — `best.postedAt`,
 * the posting time of its best (most-viewed) platform row. That row already
 * drives the rate snapshot, the campaign attribution and the bonus tier-table
 * choice (and is exactly what lib/pay-cycle-service.ts feeds
 * computeAggregatePay), so month membership and the row's reported `postedAt`
 * use the SAME field. Keying membership off a different row's date could
 * aggregate a month-straddling group under one date but bucket it under
 * another (Bugbot MEDIUM, PR #280).
 *
 * summary.thisMonth anchors to the EFFECTIVE END of the requested window:
 * with no `end` bound (All Time / rolling windows) it is the current calendar
 * month, as before; with a historical `end` it is the most recent calendar
 * month OF THE WINDOW — otherwise a historical range always reads "$0 This
 * Month" beside a non-zero Total Earned (Bugbot LOW, PR #280). The client
 * relabels the card "Latest Month" for historical windows.
 *
 * Returns:
 *   - summary: totalEarned, thisMonth, avgPerVideo, totalVideos
 *   - earnings: per-video breakdown with campaign, views, base pay, CPM,
 *               isManualOverride (per-row `bonus` is always 0 — aggregate)
 *   - campaignEarnings: per-campaign aggregate lines (base, CPM, the ONE
 *               aggregate bonus + mode + reconciling bonusDelta, total) for
 *               the requested window
 *   - campaigns: list of campaigns with payment info (for filters)
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import { hasCpmComponent, sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
import {
  resolveRowRate,
  computeAggregatePay,
  cpmPayForRate,
  type AggregateVideoInput,
  type FallbackRate,
  type ViewBonus,
} from "@/lib/pay-aggregate";
import { resolveEffectivePayFields } from "@/lib/pay-overrides";
import {
  TRAILING_PERIOD_COUNT,
  computeAttainment,
  maxPostsForPeriod,
  projectedEarnings,
  realisticEarnings,
  trailingPeriods,
  type PeriodWindow,
  type ProjectionGranularity,
} from "@/lib/finances/projection";
import { utcStartOfDay, utcEndOfDay } from "@/lib/date-utc";
import { startOfMonth } from "date-fns";

interface EarningRow {
  id: string;
  description: string;
  postedAt: string;
  campaignId: string | null;
  campaignName: string;
  videoFilename: string;
  totalViews: number;
  basePay: number;
  /**
   * Always 0 — the view bonus is a per-campaign AGGREGATE line (see
   * `campaignEarnings`), never per-video. Kept for response-shape back-compat.
   */
  bonus: number;
  /** Per-video CPM earnings (lib/pay-cpm.ts) — 0 when no CPM component. */
  cpm: number;
  totalEarned: number;
  /** Campaign-computed pay, ignoring any override or ignore flag. */
  computedAmount: number;
  excluded: boolean;
  tier: string | null;
  isManualOverride: boolean;
  /** Raw override dollar amount, or null when none is set. */
  paymentOverride: number | null;
  scheduledPostId: string | null;
  targets: {
    platform: string;
    username: string;
    viewCount: number | null;
    platformPostId: string | null;
  }[];
}

/** One per-campaign aggregate line — mirrors lib/pay-aggregate semantics. */
interface CampaignEarningsLine {
  campaignId: string;
  campaignName: string;
  /** Count of non-excluded videos feeding this campaign's aggregate. */
  videoCount: number;
  /** Summed non-excluded best-platform views (what the bonus matched on). */
  totalViews: number;
  /** Per-video base pay sum + manual overrides. */
  basePay: number;
  /** Sum of per-video CPM earnings. */
  cpm: number;
  /** The ONE aggregate view bonus matched on totalViews. */
  bonus: number;
  bonusMode: string;
  /**
   * The amount the aggregate bonus adds ON TOP of this campaign's per-video
   * rows (sum of row `totalEarned`): STACK → the full bonus; REPLACE →
   * max(0, bonus − base-pay sum), since REPLACE only pays the bonus where it
   * exceeds the base sum. The client's trend chart and CSV export add this
   * per-campaign delta to the per-row sums so their totals reconcile exactly
   * with summary.totalEarned for any window (Bugbot MEDIUM, PR #280).
   */
  bonusDelta: number;
  /** The canonical campaign total — the same number a pay cycle would pay. */
  totalEarned: number;
}

// ─── Projected / Realistic income (DISPLAY ONLY — never feeds payouts) ───────
//
// Additive payload computed only when the client sends `projGranularity`
// (+ `projStart`/`projEnd` for bounded granularities). All formulas live in
// lib/finances/projection.ts — see its docstring for the maxPosts source
// decision (Campaign.dailyVideos × days the campaign existed in the period)
// and the attainment definition. This route only loads data and applies the
// single roundCents at the boundary, matching the rest of the payload.

/** Accepted `projGranularity` values ("all" = per-campaign lifetime). */
const PROJ_GRANULARITIES = [
  "day",
  "week",
  "month",
  "year",
  "custom",
  "all",
] as const;
type ProjGranularity = (typeof PROJ_GRANULARITIES)[number];

interface ProjectionCampaignLine {
  campaignId: string;
  campaignName: string;
  /** Override-resolved base pay per post for THIS creator (null = no base pay). */
  basePayPerPost: number | null;
  /** Campaign.dailyVideos — the documented maxPosts/day source. */
  maxPostsPerDay: number;
  /** dailyVideos × days the campaign existed within the period. */
  maxPosts: number;
  /** Canonical CURRENT earnings for the window (same number as campaignEarnings). */
  current: number;
  /** maxPosts × base pay (bonuses/CPM deliberately excluded — see lib docs). */
  projected: number;
  /** Historical attainment ratio in [0, 1], or null = not enough history. */
  attainment: number | null;
  /** Trailing periods that carried a usable baseline (max TRAILING_PERIOD_COUNT). */
  attainmentPeriods: number;
  /** projected × attainment, or null when attainment is null (never faked). */
  realistic: number | null;
}

interface ProjectionPayload {
  granularity: ProjGranularity;
  trailingPeriodCount: number;
  byCampaign: ProjectionCampaignLine[];
  totals: {
    projected: number;
    maxPosts: number;
    /** null when NO campaign has attainment history. */
    realistic: number | null;
    /** Σ projected over campaigns WITH history — denominator for the overall %. */
    projectedWithHistory: number;
  };
}

/** The extra campaign fields the projection needs (additive select below). */
interface ProjectionCampaignSource {
  id: string;
  name: string;
  brandId: string | null;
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
}

/** Lookback post row shape (subset of the main query's select). */
interface LookbackPost {
  viewCount: number;
  postedAt: Date;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  connectedAccountId: string;
  paymentPerVideoSnapshot: Prisma.Decimal | null;
  basePayMinViewsSnapshot: number;
  viewBonusesSnapshot: Prisma.JsonValue | null;
  viewBonusModeSnapshot: string;
  cpmRateSnapshot: Prisma.Decimal | null;
  cpmViewUnitSnapshot: number;
  cpmCapViewsSnapshot: number | null;
  cpmTiersSnapshot: Prisma.JsonValue | null;
  manualEarningsOverride: Prisma.Decimal | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/**
 * Build the display-only projection payload. Pure math lives in
 * lib/finances/projection.ts; this helper resolves per-creator overrides,
 * loads the trailing-window posts, and runs the canonical aggregate pay over
 * each trailing window to get honest "actual" numbers (snapshot rates, the
 * same computeAggregatePay the pay cycle uses).
 */
async function buildProjection(opts: {
  userId: string;
  campaigns: ProjectionCampaignSource[];
  accountToCampaign: Map<string, { id: string; name: string; fallback: FallbackRate }>;
  accountIds: string[];
  granularity: ProjGranularity;
  projStart: Date | null;
  projEnd: Date | null;
  /** campaignId → canonical CURRENT total for the window (already rounded). */
  currentByCampaign: Map<string, number>;
  now: Date;
}): Promise<ProjectionPayload> {
  const {
    userId,
    accountToCampaign,
    accountIds,
    granularity,
    projStart,
    projEnd,
    currentByCampaign,
    now,
  } = opts;

  // Archived campaigns can't accept posts — projecting them would mislead.
  // They keep contributing to the CURRENT view exactly as before.
  const campaigns = opts.campaigns.filter((c) => c.archivedAt === null);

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
          include: { campaign: { select: { brandId: true } } },
        })
      : [];
  const overrideByBrand = new Map<string, (typeof overrides)[number]>();
  for (const o of overrides) {
    const b = o.campaign.brandId;
    if (b && !overrideByBrand.has(b)) overrideByBrand.set(b, o);
  }

  // Trailing windows for attainment. "all" has no period of its own — use
  // trailing full calendar months (the dominant pay-cycle granularity) in
  // UTC, anchored at the current month. Bounded granularities anchor on the
  // client-provided period (computed in the USER's timezone).
  const anchor: PeriodWindow =
    granularity === "all"
      ? {
          start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
          end: utcEndOfDay(now),
        }
      : { start: projStart!, end: projEnd! };
  const trailingGranularity: ProjectionGranularity =
    granularity === "all" ? "month" : granularity;
  const windows = trailingPeriods(trailingGranularity, anchor);

  // Honest "actual earned" per (campaign, trailing window): the canonical
  // aggregate pay over that window's posts, at their SNAPSHOT rates.
  const windowInputs = new Map<string, AggregateVideoInput[]>(); // `${campaignId}:${idx}`
  if (windows.length > 0 && accountIds.length > 0) {
    const lookbackStart = windows[windows.length - 1].start;
    const lookbackPosts = (await prisma.platformPost.findMany({
      where: {
        connectedAccountId: { in: accountIds },
        mediaType: { in: ["VIDEO", "REELS", "REEL"] },
        postedAt: { gte: lookbackStart, lt: anchor.start },
      },
      select: {
        viewCount: true,
        postedAt: true,
        excludeFromEarnings: true,
        markedIrrelevantAt: true,
        connectedAccountId: true,
        paymentPerVideoSnapshot: true,
        basePayMinViewsSnapshot: true,
        viewBonusesSnapshot: true,
        viewBonusModeSnapshot: true,
        cpmRateSnapshot: true,
        cpmViewUnitSnapshot: true,
        cpmCapViewsSnapshot: true,
        cpmTiersSnapshot: true,
        manualEarningsOverride: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    })) as LookbackPost[];

    // Same grouping rules as the main earnings path: cross-platform groups
    // collapse to their best (most-viewed) row, which drives rate, campaign
    // attribution and the canonical date.
    const groups = new Map<string, LookbackPost[]>();
    let standaloneKey = 0;
    for (const post of lookbackPosts) {
      const key =
        post.unifiedVideoLink?.unifiedVideoId ?? `solo-${standaloneKey++}`;
      const group = groups.get(key) ?? [];
      group.push(post);
      groups.set(key, group);
    }
    for (const posts of groups.values()) {
      const best = posts.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
      const campaign = accountToCampaign.get(best.connectedAccountId);
      if (!campaign) continue;
      const idx = windows.findIndex(
        (w) => best.postedAt >= w.start && best.postedAt <= w.end,
      );
      if (idx === -1) continue;
      const overrideRaw =
        posts.find((p) => p.manualEarningsOverride !== null)
          ?.manualEarningsOverride ?? null;
      const input: AggregateVideoInput = {
        bestViews: best.viewCount,
        rate: resolveRowRate(best, campaign.fallback),
        override: overrideRaw,
        excluded: posts.some(
          (p) => p.excludeFromEarnings || p.markedIrrelevantAt != null,
        ),
        postedAt: best.postedAt,
      };
      const key = `${campaign.id}:${idx}`;
      const inputs = windowInputs.get(key) ?? [];
      inputs.push(input);
      windowInputs.set(key, inputs);
    }
  }

  const byCampaign: ProjectionCampaignLine[] = [];
  let totalProjected = new Prisma.Decimal(0);
  let totalRealistic = new Prisma.Decimal(0);
  let totalProjectedWithHistory = new Prisma.Decimal(0);
  let totalMaxPosts = 0;
  let anyHistory = false;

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
      },
      c.brandId ? overrideByBrand.get(c.brandId) : null,
    );
    const basePay = effective.paymentPerVideo;

    // "all" projects each campaign over its own lifetime (whole UTC days so a
    // campaign created today still counts as 1 day, never 0).
    const period: PeriodWindow =
      granularity === "all"
        ? { start: utcStartOfDay(c.createdAt), end: utcEndOfDay(now) }
        : { start: projStart!, end: projEnd! };
    const maxPosts = maxPostsForPeriod({
      dailyVideos: c.dailyVideos,
      period,
      campaignCreatedAt: c.createdAt,
    });
    const projectedDec = projectedEarnings(basePay, maxPosts);

    const { attainment, periodsUsed } = computeAttainment(
      windows.map((w, idx) => ({
        projected: projectedEarnings(
          basePay,
          maxPostsForPeriod({
            dailyVideos: c.dailyVideos,
            period: w,
            campaignCreatedAt: c.createdAt,
          }),
        ),
        actual: computeAggregatePay(windowInputs.get(`${c.id}:${idx}`) ?? [])
          .totalPay,
      })),
    );
    const realisticDec = realisticEarnings(projectedDec, attainment);

    totalProjected = totalProjected.plus(projectedDec);
    totalMaxPosts += maxPosts;
    if (attainment !== null && realisticDec !== null) {
      anyHistory = true;
      totalRealistic = totalRealistic.plus(realisticDec);
      totalProjectedWithHistory = totalProjectedWithHistory.plus(projectedDec);
    }

    byCampaign.push({
      campaignId: c.id,
      campaignName: c.name,
      basePayPerPost:
        basePay === null ? null : roundCents(toNum(basePay)),
      maxPostsPerDay: c.dailyVideos,
      maxPosts,
      current: currentByCampaign.get(c.id) ?? 0,
      projected: roundCents(toNum(projectedDec)),
      attainment,
      attainmentPeriods: periodsUsed,
      realistic:
        realisticDec === null ? null : roundCents(toNum(realisticDec)),
    });
  }
  byCampaign.sort((a, b) => b.projected - a.projected);

  return {
    granularity,
    trailingPeriodCount: TRAILING_PERIOD_COUNT,
    byCampaign,
    totals: {
      projected: roundCents(toNum(totalProjected)),
      maxPosts: totalMaxPosts,
      realistic: anyHistory ? roundCents(toNum(totalRealistic)) : null,
      projectedWithHistory: roundCents(toNum(totalProjectedWithHistory)),
    },
  };
}

export async function GET(req: NextRequest) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignFilter = searchParams.get("campaignId");
  const startDate = searchParams.get("start");
  const endDate = searchParams.get("end");

  if (startDate && isNaN(new Date(startDate).getTime())) {
    return NextResponse.json({ error: "Invalid start date" }, { status: 400 });
  }
  if (endDate && isNaN(new Date(endDate).getTime())) {
    return NextResponse.json({ error: "Invalid end date" }, { status: 400 });
  }

  // ── Projection params (additive — absent = byte-identical behavior) ──────
  const projGranularityRaw = searchParams.get("projGranularity");
  let projGranularity: ProjGranularity | null = null;
  let projStart: Date | null = null;
  let projEnd: Date | null = null;
  if (projGranularityRaw !== null) {
    if (!(PROJ_GRANULARITIES as readonly string[]).includes(projGranularityRaw)) {
      return NextResponse.json(
        { error: "Invalid projGranularity" },
        { status: 400 },
      );
    }
    projGranularity = projGranularityRaw as ProjGranularity;
    if (projGranularity !== "all") {
      const rawStart = searchParams.get("projStart");
      const rawEnd = searchParams.get("projEnd");
      projStart = rawStart ? new Date(rawStart) : null;
      projEnd = rawEnd ? new Date(rawEnd) : null;
      if (
        !projStart ||
        !projEnd ||
        isNaN(projStart.getTime()) ||
        isNaN(projEnd.getTime()) ||
        projEnd.getTime() <= projStart.getTime()
      ) {
        return NextResponse.json(
          { error: "Invalid projection period" },
          { status: 400 },
        );
      }
    }
  }

  // Get all campaigns with payment settings for this user. The campaign data
  // is now used ONLY for the campaigns list (filter dropdown) and as a
  // fallback for legacy posts that have no snapshot recorded — earnings calc
  // pulls rates from the PlatformPost snapshot fields.
  const campaigns = await prisma.campaign.findMany({
    where: {
      userId: userId!,
      ...(campaignFilter ? { id: campaignFilter } : {}),
    },
    select: {
      id: true,
      name: true,
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmTiers: true,
      // Projection-only fields (additive — unused by the earnings calc).
      brandId: true,
      createdAt: true,
      dailyVideos: true,
      archivedAt: true,
      connectedAccounts: { select: { id: true } },
    },
    orderBy: { name: "asc" },
  });

  // Build a map of connectedAccountId → campaign identity + fallback rate.
  // The fallback is used ONLY when a PlatformPost has no snapshot (legacy
  // data) — primary source is the snapshot on each post (resolveRowRate).
  const accountToCampaign = new Map<
    string,
    { id: string; name: string; fallback: FallbackRate }
  >();
  for (const c of campaigns) {
    const fallback: FallbackRate = {
      // paymentPerVideo / cpmRate are Decimal money columns — collapse at
      // the boundary.
      paymentPerVideo: toNum(c.paymentPerVideo),
      basePayMinViews: c.basePayMinViews,
      viewBonuses: (c.viewBonuses as ViewBonus[] | null) ?? [],
      viewBonusMode: c.viewBonusMode,
      cpmRatePerUnit: toNumOrNull(c.cpmRate),
      cpmViewUnit: c.cpmViewUnit ?? 1000,
      cpmCapViews: c.cpmCapViews ?? null,
      cpmTiers: sanitizeCpmTiers((c.cpmTiers as CpmTier[] | null) ?? null),
    };
    for (const acc of c.connectedAccounts) {
      accountToCampaign.set(acc.id, { id: c.id, name: c.name, fallback });
    }
  }

  const accountIds = [...accountToCampaign.keys()];
  if (accountIds.length === 0) {
    // A campaign with no connected accounts still has a meaningful PROJECTED
    // number (max posts × base pay) — include the projection when requested.
    const projection = projGranularity
      ? await buildProjection({
          userId: userId!,
          campaigns,
          accountToCampaign,
          accountIds,
          granularity: projGranularity,
          projStart,
          projEnd,
          currentByCampaign: new Map(),
          now: new Date(),
        })
      : null;
    return NextResponse.json({
      summary: { totalEarned: 0, thisMonth: 0, avgPerVideo: 0, totalVideos: 0 },
      earnings: [],
      campaignEarnings: [],
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
      ...(projection ? { projection } : {}),
    });
  }

  // Get ALL synced PlatformPosts for those accounts (these are the real posted videos)
  const allPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      // Only count video types (not images/carousels)
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      ...(startDate || endDate
        ? {
            postedAt: {
              ...(startDate ? { gte: new Date(startDate) } : {}),
              ...(endDate ? { lte: new Date(endDate) } : {}),
            },
          }
        : {}),
    },
    orderBy: { postedAt: "desc" },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      excludeFromEarnings: true,
      // CREATOR-SIDE SPLIT for "Mark Irrelevant" (brand-side lens): the row
      // STAYS in the creator's earnings list (their video lists keep the
      // post), but it pays $0 — creator earnings derive from the same posts
      // the brand pays for, and the brand will never pay an irrelevant one.
      // Composed into `excluded` below, exactly like excludeFromEarnings.
      markedIrrelevantAt: true,
      connectedAccountId: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      manualEarningsOverride: true,
      connectedAccount: {
        select: { platform: true, username: true },
      },
      unifiedVideoLink: {
        select: { unifiedVideoId: true },
      },
    },
  });

  // Group posts by UnifiedVideo (matched cross-platform) or standalone
  const groupedByUnified = new Map<string, typeof allPosts>();
  const standalonePosts: typeof allPosts = [];

  for (const post of allPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId) {
      const group = groupedByUnified.get(uvId) ?? [];
      group.push(post);
      groupedByUnified.set(uvId, group);
    } else {
      standalonePosts.push(post);
    }
  }

  type Post = (typeof allPosts)[number];

  /**
   * Pick the override amount to use for a group of posts. If multiple posts
   * carry an override (e.g. one was set on each platform of a unified group)
   * we use the FIRST non-null override in stable order — matches how the
   * override API writes the same value to every linked post anyway.
   */
  function pickGroupOverride(posts: Post[]): number | null {
    for (const p of posts) {
      if (p.manualEarningsOverride !== null && p.manualEarningsOverride !== undefined) {
        // manualEarningsOverride is a Decimal money column (audit P1-8).
        return toNumOrNull(p.manualEarningsOverride);
      }
    }
    return null;
  }

  // Build earnings rows — one per video (or unified group) — and, in
  // parallel, the per-campaign AggregateVideoInput lists that feed the
  // canonical pay helper. EVERY group feeds its campaign's aggregate (its
  // views count toward the bonus aggregate, exactly like the pay cycle) even
  // when the group has no payable component and is hidden from the rows.
  const earnings: EarningRow[] = [];
  const aggregateInputs = new Map<string, AggregateVideoInput[]>();
  const monthInputs = new Map<string, AggregateVideoInput[]>();
  // summary.thisMonth anchors to the EFFECTIVE END of the requested window
  // (Bugbot LOW, PR #280): no `end` bound or an end in the future → the
  // current calendar month, exactly as before; a HISTORICAL `end` → the most
  // recent calendar month OF THE WINDOW, so a custom past range never shows
  // "$0 This Month" beside a non-zero Total Earned. The upper bound needs no
  // re-check here — the DB query already filtered rows past `end`.
  const now = new Date();
  const windowEnd = endDate ? new Date(endDate) : null;
  const monthStart = startOfMonth(
    windowEnd && windowEnd < now ? windowEnd : now,
  );

  /** Process one video group (cross-platform or standalone) into a row + aggregate input. */
  function processGroup(posts: Post[], earningId: string): void {
    if (posts.length === 0) return; // empty group safety
    // Best (most-viewed) platform row drives the pay structure AND the
    // campaign attribution — a video is paid ONCE, on its best platform.
    const best = posts.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const campaign = accountToCampaign.get(best.connectedAccountId);
    if (!campaign) return;

    const rate = resolveRowRate(best, campaign.fallback);
    const override = pickGroupOverride(posts);
    // A brand-side "Mark Irrelevant" flag composes with excludeFromEarnings:
    // either one zeroes the group's pay AND drops its views from the bonus
    // aggregate (the row stays listed so the creator sees the $0/excluded
    // state mirroring the brand lens).
    const excluded = posts.some(
      (p) => p.excludeFromEarnings || p.markedIrrelevantAt != null,
    );
    const firstPost = posts[0];

    const input: AggregateVideoInput = {
      bestViews: best.viewCount,
      rate,
      override: override === null ? null : new Prisma.Decimal(override),
      excluded,
      postedAt: best.postedAt,
    };
    const inputs = aggregateInputs.get(campaign.id) ?? [];
    inputs.push(input);
    aggregateInputs.set(campaign.id, inputs);
    // CANONICAL group date = best.postedAt — the same field the aggregate
    // input above (and lib/pay-cycle-service.ts) uses, and the date the row
    // reports below. Month membership MUST key off the same date or a
    // cross-platform group straddling a month boundary gets aggregated under
    // one date but counted under another (Bugbot MEDIUM, PR #280).
    if (best.postedAt >= monthStart) {
      const month = monthInputs.get(campaign.id) ?? [];
      month.push(input);
      monthInputs.set(campaign.id, month);
    }

    // Hide rows that have no payment AND no override AND no bonuses AND no
    // CPM component configured (their views still fed the aggregate above).
    if (
      override === null &&
      rate.paymentPerVideo === 0 &&
      rate.viewBonuses.length === 0 &&
      !hasCpmComponent({ ratePerUnit: rate.cpmRatePerUnit, tiers: rate.cpmTiers })
    ) {
      return;
    }

    // This video's OWN contribution (no aggregate bonus): gated base pay +
    // per-video CPM. Matches computeAggregatePay exactly (override wins →
    // no base/CPM; CPM is not gated by min-views). Decimal money math.
    const base =
      best.viewCount >= rate.basePayMinViews
        ? new Prisma.Decimal(rate.paymentPerVideo)
        : new Prisma.Decimal(0);
    const cpmDec = cpmPayForRate(best.viewCount, rate);
    // Campaign-default earning, regardless of override / ignore flag — the
    // UI shows what the post would pay if the override were cleared.
    const computedAmount = roundCents(toNum(base.plus(cpmDec)));

    const isManualOverride = override !== null;
    const basePay = isManualOverride ? override! : roundCents(toNum(base));
    const cpm = isManualOverride ? 0 : roundCents(toNum(cpmDec));
    const totalEarned = excluded
      ? 0
      : isManualOverride
        ? override!
        : computedAmount;

    earnings.push({
      id: earningId,
      description: firstPost.caption ?? "Untitled video",
      // Canonical group date (see month-membership comment above): the best
      // row's postedAt, NOT the first row's — keeps the date the client
      // charts/exports consistent with the date the aggregates used.
      postedAt: best.postedAt.toISOString(),
      campaignId: campaign.id,
      campaignName: campaign.name,
      videoFilename: "",
      totalViews: best.viewCount,
      basePay,
      bonus: 0,
      cpm,
      totalEarned,
      computedAmount,
      excluded,
      tier: isManualOverride ? "Manual" : null,
      isManualOverride,
      paymentOverride: override,
      scheduledPostId: null,
      targets: posts.map((p) => ({
        platform: p.connectedAccount.platform,
        username: p.connectedAccount.username,
        viewCount: p.viewCount,
        platformPostId: p.platformPostId,
      })),
    });
  }

  for (const [uvId, posts] of groupedByUnified) processGroup(posts, uvId);
  for (const post of standalonePosts) processGroup([post], post.id);

  // Look up scheduledPostId for each earning via PostTarget
  const postTargets = await prisma.postTarget.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      platformPostId: { not: null },
    },
    select: {
      connectedAccountId: true,
      platformPostId: true,
      scheduledPostId: true,
    },
  });

  // Build lookup: "connectedAccountId:platformPostId" → scheduledPostId
  const targetToScheduledPost = new Map<string, string>();
  for (const t of postTargets) {
    if (t.platformPostId) {
      targetToScheduledPost.set(`${t.connectedAccountId}:${t.platformPostId}`, t.scheduledPostId);
    }
  }

  // Attach scheduledPostId to each earning row
  for (const earning of earnings) {
    for (const target of earning.targets) {
      const matchingPost = allPosts.find(
        (p) => p.platformPostId === target.platformPostId && p.connectedAccount.platform === target.platform
      );
      if (matchingPost) {
        const key = `${matchingPost.connectedAccountId}:${matchingPost.platformPostId}`;
        const spId = targetToScheduledPost.get(key);
        if (spId) {
          earning.scheduledPostId = spId;
          break;
        }
      }
    }
  }

  // Sort by postedAt desc
  earnings.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
  );

  // Per-campaign aggregates — the canonical creator totals. Money stays in
  // Decimal until the final per-line roundCents at this API boundary.
  const campaignNameById = new Map(campaigns.map((c) => [c.id, c.name]));
  const campaignEarnings: CampaignEarningsLine[] = [];
  let totalEarnedDec = new Prisma.Decimal(0);
  for (const [campaignId, inputs] of aggregateInputs) {
    const agg = computeAggregatePay(inputs);
    totalEarnedDec = totalEarnedDec.plus(agg.totalPay);
    // What the per-video rows for this campaign sum to (gated base + CPM +
    // overrides, all Decimal) — the bonusDelta is whatever the canonical
    // aggregate total pays ABOVE that, i.e. the bonus component the rows
    // cannot carry (STACK: the full bonus; REPLACE: max(0, bonus − baseSum)).
    const rowSum = agg.basePaySum.plus(agg.overrideSum).plus(agg.cpmPay);
    campaignEarnings.push({
      campaignId,
      campaignName: campaignNameById.get(campaignId) ?? "",
      videoCount: agg.videoCount,
      totalViews: agg.totalViews,
      basePay: roundCents(toNum(agg.basePay)),
      cpm: roundCents(toNum(agg.cpmPay)),
      bonus: roundCents(toNum(agg.bonusPay)),
      bonusMode: agg.bonusMode,
      bonusDelta: roundCents(toNum(agg.totalPay.minus(rowSum))),
      totalEarned: roundCents(toNum(agg.totalPay)),
    });
  }
  campaignEarnings.sort((a, b) => b.totalEarned - a.totalEarned);

  // This-month total: the same aggregate formula over this month's groups
  // only (the bonus re-matches on the month's summed views).
  let thisMonthDec = new Prisma.Decimal(0);
  for (const [, inputs] of monthInputs) {
    thisMonthDec = thisMonthDec.plus(computeAggregatePay(inputs).totalPay);
  }

  const totalEarned = roundCents(toNum(totalEarnedDec));
  const thisMonth = roundCents(toNum(thisMonthDec));
  // Video tally / average count VISIBLE, non-excluded rows (matches the UI).
  const totalVideos = earnings.filter((e) => !e.excluded).length;
  const avgPerVideo = totalVideos > 0 ? roundCents(totalEarned / totalVideos) : 0;

  // Display-only Projected/Realistic block — computed only when requested so
  // the default (Current) request stays byte-identical to today.
  const projection = projGranularity
    ? await buildProjection({
        userId: userId!,
        campaigns,
        accountToCampaign,
        accountIds,
        granularity: projGranularity,
        projStart,
        projEnd,
        currentByCampaign: new Map(
          campaignEarnings.map((l) => [l.campaignId, l.totalEarned]),
        ),
        now,
      })
    : null;

  return NextResponse.json({
    summary: { totalEarned, thisMonth, avgPerVideo, totalVideos },
    earnings,
    campaignEarnings,
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
    ...(projection ? { projection } : {}),
  });
}
