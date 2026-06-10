/**
 * GET /api/brand/creators/[id]/videos — per-creator earnings-by-video breakdown
 *
 * Returns one row per VIDEO GROUP for a creator in THIS brand's campaign,
 * with the computed pay from each post's pay-rate SNAPSHOT (locked at sync
 * time; the campaign's CURRENT rate is only the fallback for legacy posts
 * with no snapshot — see resolveRowRate), respecting manualEarningsOverride
 * (override wins), excludeFromEarnings (shown as $0 / excluded) and
 * markedIrrelevantAt ("Mark Irrelevant" — composes with excludeFromEarnings:
 * $0 + dropped from the bonus aggregate, but the row stays visible so the
 * brand can undo it).
 *
 * Video grouping mirrors lib/pay-cycle-service.ts: PlatformPost rows that the
 * cross-platform matcher linked under a single unifiedVideoId collapse into
 * ONE video, paid on its best (most-viewed) platform. Unmatched posts stand
 * alone. This keeps the brand-facing breakdown consistent with what the
 * pay-cycle calc will actually pay.
 *
 * Each row also carries the canonical per-video DISPLAY money
 * (attributedBonus / attributedTotal): the ONE aggregate view bonus split
 * across videos by best-platform view share via alignRevenueWithAggregate
 * (app/api/posts/[id]/route.ts — the shared attribution helper), so the
 * ledger's per-video amounts reconcile with totalEarnings.
 *
 * Auth: requireBrandSession + the creator must be a BrandMembership member of
 * the caller's brand. We further scope to PlatformPost rows on accounts in the
 * brand's single campaign with `disconnectedAt: null` (no cross-brand
 * leakage / IDOR; the canonical brand lens).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import {
  resolveRowRate,
  computeAggregatePay,
  cpmPayForRate,
  type ViewBonus,
  type FallbackRate,
  type AggregateVideoInput,
} from "@/lib/pay-aggregate";
import { sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
// The canonical per-post attribution helper — distributes the ONE aggregate
// view bonus across videos by best-platform view share so per-video display
// amounts reconcile with the canonical total (same cross-route import
// precedent as paypal/oauth/callback ← start). NEVER re-implement this math.
import { alignRevenueWithAggregate } from "@/app/api/posts/[id]/route";

interface VideoBreakdownRow {
  // For a cross-platform group this is the UnifiedVideo id; for a standalone
  // post it is the PlatformPost id. This is what the UI passes back to the
  // exclude / unmatch endpoints.
  earningId: string;
  unifiedVideoId: string | null;
  // The platform posts that make up this video (best-first by views).
  platforms: Array<{
    postId: string;
    platform: string;
    views: number;
    postedAt: string;
    thumbnail: string | null;
  }>;
  // Best (most-viewed) platform — drives the pay structure.
  bestPlatform: string;
  views: number; // best platform's views
  postedAt: string; // best platform's postedAt
  excluded: boolean;
  // "Mark Irrelevant" (brand-side lens): the video is disowned — $0 pay AND
  // dropped from every brand statistic. The row STAYS in this breakdown
  // (visibly muted, with an Undo affordance) so the brand can reverse it;
  // it composes with `excluded` for the pay math below.
  markedIrrelevant: boolean;
  hasOverride: boolean;
  // Per-video base pay (the gated per-video rate, or the override amount when
  // this video has a manual override). The view bonus is NOT per-video — it is
  // a single aggregate line on the response (`bonus`), matching how
  // lib/pay-cycle-service.ts actually pays. `bonusPay` here is therefore always
  // 0 and is kept only for response-shape back-compat.
  basePay: number;
  bonusPay: number;
  // Per-video CPM earnings (this video's best-platform views through its
  // snapshotted CPM schedule). 0 when the deal has no CPM component or the
  // video is excluded / manually overridden.
  cpmPay: number;
  // This video's own contribution: the override amount, or gated base pay +
  // CPM. Does NOT include the shared aggregate bonus.
  totalPay: number;
  // This video's share of the ONE aggregate view bonus, attributed
  // proportionally by best-platform view share via the CANONICAL helper
  // (alignRevenueWithAggregate, app/api/posts/[id]/route.ts). 0 for
  // excluded / irrelevant / overridden videos.
  attributedBonus: number;
  // The canonical per-video DISPLAY amount: totalPay + attributedBonus
  // (override amount for overridden videos; $0 for excluded / irrelevant).
  // Per-video rows sum to totalEarnings up to cent rounding on the shares.
  attributedTotal: number;
}

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId } = await params;

  // Creator must be a member of the caller's brand program.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your brand" },
      { status: 403 },
    );
  }

  const campaign = await getOrCreateBrandCampaign(brandId!);

  // Fallback rate config (current campaign rate) — used when a row carries no
  // pay-rate snapshot (legacy posts) or for bonus tiers. Per-creator
  // overrides apply at SNAPSHOT time (lib/sync/campaign-pay-snapshot.ts), so
  // rows synced after an override change already carry the resolved values.
  const fallbackRate: FallbackRate = {
    paymentPerVideo: toNum(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? [],
    viewBonusMode: campaign.viewBonusMode,
    cpmRatePerUnit: toNumOrNull(campaign.cpmRate ?? null),
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
  };

  // Only posts on accounts that belong to THIS creator AND THIS brand's
  // campaign — the no-IDOR scope. `disconnectedAt: null` matches the
  // canonical brand lens (lib/brand/overview.ts, worker/creator-trend-alerts
  // .ts): a disconnected account's old videos no longer count or pay.
  const platformPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: creatorId,
        campaignId: campaign.id,
        disconnectedAt: null,
      },
    },
    select: {
      id: true,
      platform: true,
      viewCount: true,
      mediaUrl: true,
      postedAt: true,
      excludeFromEarnings: true,
      markedIrrelevantAt: true,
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
    orderBy: { postedAt: "desc" },
  });

  type Row = (typeof platformPosts)[number];

  // Inputs for the CANONICAL per-video attribution helper. Marked-irrelevant
  // rows are mapped to excluded (new objects — rows are never mutated): the
  // helper predates the irrelevant flag, and for pay both flags mean the same
  // thing — $0 and out of the bonus aggregate.
  const attributionRows = platformPosts.map((r) => ({
    id: r.id,
    viewCount: r.viewCount,
    postedAt: r.postedAt,
    excludeFromEarnings: r.excludeFromEarnings || r.markedIrrelevantAt != null,
    manualEarningsOverride: r.manualEarningsOverride,
    paymentPerVideoSnapshot: r.paymentPerVideoSnapshot,
    basePayMinViewsSnapshot: r.basePayMinViewsSnapshot,
    viewBonusesSnapshot: r.viewBonusesSnapshot,
    viewBonusModeSnapshot: r.viewBonusModeSnapshot,
    cpmRateSnapshot: r.cpmRateSnapshot,
    cpmViewUnitSnapshot: r.cpmViewUnitSnapshot,
    cpmCapViewsSnapshot: r.cpmCapViewsSnapshot,
    cpmTiersSnapshot: r.cpmTiersSnapshot,
    unifiedVideoLink: r.unifiedVideoLink,
  }));

  // The campaign's current rate in the helper's fallback shape (Decimal
  // columns stay Decimal; the helper converts at its own boundary).
  const attributionFallback = {
    paymentPerVideo: campaign.paymentPerVideo,
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: campaign.viewBonuses,
    viewBonusMode: campaign.viewBonusMode,
    cpmRate: campaign.cpmRate ?? null,
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: campaign.cpmTiers ?? null,
  };

  // Group rows by unifiedVideoId (cross-platform), falling back to the post id
  // for unmatched rows — exactly like the pay-cycle grouping.
  const groups = new Map<string, Row[]>();
  for (const row of platformPosts) {
    const uvid = row.unifiedVideoLink?.unifiedVideoId ?? null;
    const key = uvid ? `u:${uvid}` : `s:${row.id}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  // Build the per-video breakdown rows AND the parallel AggregateVideoInput[]
  // that feeds the SHARED canonical pay helper. The breakdown shows each
  // video's OWN contribution (gated base pay, or the override amount); the
  // view bonus is a SINGLE aggregate line (computeAggregatePay), exactly how
  // lib/pay-cycle-service.ts actually pays. Previously this route applied a
  // bonus tier PER VIDEO then summed, so the breakdown disagreed with the
  // payout (Codex #221).
  const videos: VideoBreakdownRow[] = [];
  const aggregateInputs: AggregateVideoInput[] = [];

  for (const [, rows] of groups) {
    // Best (most-viewed) platform row drives the pay structure.
    const best = rows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const rate = resolveRowRate(best, fallbackRate);
    const excluded = rows.some((r) => r.excludeFromEarnings);
    // "Mark Irrelevant" composes with excludeFromEarnings: either flag pays
    // the video $0 and drops its views from the bonus aggregate. Kept separate
    // in the response so the UI can render the two states distinctly.
    const markedIrrelevant = rows.some((r) => r.markedIrrelevantAt != null);
    const payExcluded = excluded || markedIrrelevant;
    const override =
      rows.find((r) => r.manualEarningsOverride !== null)
        ?.manualEarningsOverride ?? null;

    aggregateInputs.push({
      bestViews: best.viewCount,
      rate,
      override,
      excluded: payExcluded,
      postedAt: best.postedAt,
    });

    // This video's OWN contribution (no aggregate bonus): the override amount,
    // or gated per-video base pay + per-video CPM. Excluded / irrelevant →
    // $0. Matches computeAggregatePay exactly (override wins → no base/CPM;
    // CPM is not gated by min-views).
    let basePay = new Prisma.Decimal(0);
    let cpmPay = new Prisma.Decimal(0);
    let videoTotal = new Prisma.Decimal(0);
    if (!payExcluded) {
      if (override !== null) {
        videoTotal = override;
      } else {
        if (best.viewCount >= rate.basePayMinViews) {
          basePay = new Prisma.Decimal(rate.paymentPerVideo);
        }
        cpmPay = cpmPayForRate(best.viewCount, rate);
        videoTotal = basePay.plus(cpmPay);
      }
    }

    // Canonical per-video DISPLAY amount: this video's own contribution plus
    // its proportional share of the ONE aggregate view bonus, via the SHARED
    // helper (never re-implemented here). Excluded / irrelevant videos are
    // short-circuited to $0 BEFORE the helper: its manual-override early
    // return runs ahead of its excluded check, so an overridden-but-disowned
    // video would otherwise leak its override amount back into the display.
    const attributed =
      payExcluded
        ? { base: 0, bonus: 0, cpm: 0, total: 0, isManualOverride: false }
        : alignRevenueWithAggregate(
            attributionRows,
            new Set(rows.map((r) => r.id)),
            attributionFallback,
            {
              base: roundCents(toNum(basePay)),
              bonus: 0,
              cpm: roundCents(toNum(cpmPay)),
              total: roundCents(toNum(videoTotal)),
              isManualOverride: override !== null,
            },
          );

    const uvid = best.unifiedVideoLink?.unifiedVideoId ?? null;
    const sortedRows = [...rows].sort((a, b) => b.viewCount - a.viewCount);

    videos.push({
      earningId: uvid ?? best.id,
      unifiedVideoId: uvid,
      platforms: sortedRows.map((r) => ({
        postId: r.id,
        platform: r.platform,
        views: r.viewCount,
        postedAt: r.postedAt.toISOString(),
        thumbnail: r.mediaUrl ?? null,
      })),
      bestPlatform: best.platform,
      views: best.viewCount,
      postedAt: best.postedAt.toISOString(),
      excluded,
      markedIrrelevant,
      hasOverride: override !== null,
      basePay: roundCents(toNum(basePay)),
      // The view bonus is aggregate, never per-video — see `bonus` below.
      bonusPay: 0,
      cpmPay: roundCents(toNum(cpmPay)),
      totalPay: roundCents(toNum(videoTotal)),
      attributedBonus: attributed.bonus,
      attributedTotal: attributed.total,
    });
  }

  // Newest video first.
  videos.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime(),
  );

  // The canonical creator-level total — the SAME number the pay cycle pays.
  const agg = computeAggregatePay(aggregateInputs);

  return NextResponse.json({
    videos,
    totalEarnings: roundCents(toNum(agg.totalPay)),
    // The ONE aggregate view bonus for this period (matched on the creator's
    // summed non-excluded best-platform views), shown as its own line so the
    // breakdown reconciles to totalEarnings under both REPLACE and STACK.
    bonus: {
      amount: roundCents(toNum(agg.bonusPay)),
      mode: agg.bonusMode,
      // Sum of per-video base pay (+ overrides) the bonus is compared against.
      basePay: roundCents(toNum(agg.basePay)),
      totalViews: agg.totalViews,
    },
    // The creator-level CPM total (sum of per-video CPM lines) so the UI can
    // reconcile: Σ video.totalPay + bonus = totalEarnings in both modes.
    cpm: { amount: roundCents(toNum(agg.cpmPay)) },
    rate: {
      paymentPerVideo: toNum(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonusMode: campaign.viewBonusMode,
      cpmRate: toNumOrNull(campaign.cpmRate ?? null),
      cpmViewUnit: campaign.cpmViewUnit ?? 1000,
      cpmCapViews: campaign.cpmCapViews ?? null,
      cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
      currency: "USD",
    },
  });
}
