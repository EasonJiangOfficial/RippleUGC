/**
 * GET /api/brand/creators/[id]/videos — per-creator earnings-by-video breakdown
 *
 * Returns one row per VIDEO GROUP for a creator in THIS brand's campaign,
 * with the computed pay at the campaign's CURRENT rate (or the per-post
 * snapshot when present), respecting manualEarningsOverride (override wins),
 * excludeFromEarnings (shown as $0 / excluded) and markedIrrelevantAt ("Mark
 * Irrelevant" — composes with excludeFromEarnings: $0 + dropped from the
 * bonus aggregate, but the row stays visible so the brand can undo it).
 *
 * Video grouping mirrors lib/pay-cycle-service.ts: PlatformPost rows that the
 * cross-platform matcher linked under a single unifiedVideoId collapse into
 * ONE video, paid on its best (most-viewed) platform. Unmatched posts stand
 * alone. This keeps the brand-facing breakdown consistent with what the
 * pay-cycle calc will actually pay.
 *
 * Auth: requireBrandSession + the creator must be a BrandMembership member of
 * the caller's brand. We further scope to PlatformPost rows on accounts in the
 * brand's single campaign (no cross-brand leakage / IDOR).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum, roundCents } from "@/lib/money";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import {
  resolveRowRate,
  computeAggregatePay,
  type ViewBonus,
  type FallbackRate,
  type AggregateVideoInput,
} from "@/lib/pay-aggregate";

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
  // This video's own contribution: the override amount, or the gated base pay.
  // Does NOT include the shared aggregate bonus.
  totalPay: number;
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
  // pay-rate snapshot (legacy posts) or for bonus tiers.
  const fallbackRate: FallbackRate = {
    paymentPerVideo: toNum(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? [],
    viewBonusMode: campaign.viewBonusMode,
  };

  // Only posts on accounts that belong to THIS creator AND THIS brand's
  // campaign — the no-IDOR scope.
  const platformPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: creatorId,
        campaignId: campaign.id,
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
      manualEarningsOverride: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
    orderBy: { postedAt: "desc" },
  });

  type Row = (typeof platformPosts)[number];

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
    // or the gated per-video base pay. Excluded / irrelevant → $0.
    let basePay = new Prisma.Decimal(0);
    let videoTotal = new Prisma.Decimal(0);
    if (!payExcluded) {
      if (override !== null) {
        videoTotal = override;
      } else if (best.viewCount >= rate.basePayMinViews) {
        basePay = new Prisma.Decimal(rate.paymentPerVideo);
        videoTotal = basePay;
      }
    }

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
      totalPay: roundCents(toNum(videoTotal)),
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
    rate: {
      paymentPerVideo: toNum(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonusMode: campaign.viewBonusMode,
      currency: "USD",
    },
  });
}
