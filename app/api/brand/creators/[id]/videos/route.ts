/**
 * GET /api/brand/creators/[id]/videos — per-creator earnings-by-video breakdown
 *
 * Returns one row per VIDEO GROUP for a creator in THIS brand's campaign,
 * with the computed pay at the campaign's CURRENT rate (or the per-post
 * snapshot when present), respecting manualEarningsOverride (override wins)
 * and excludeFromEarnings (shown as $0 / excluded).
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

interface ViewBonus {
  views: number;
  bonus: number;
}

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
  hasOverride: boolean;
  basePay: number;
  bonusPay: number;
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
  const fallbackPaymentPerVideo = toNum(campaign.paymentPerVideo);
  const fallbackBasePayMinViews = campaign.basePayMinViews;
  const fallbackViewBonuses =
    (campaign.viewBonuses as ViewBonus[] | null) ?? [];
  const fallbackViewBonusMode = campaign.viewBonusMode;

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

  function resolveRowRate(row: Row): {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonuses: ViewBonus[];
    viewBonusMode: string;
  } {
    const bonuses = (row.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
    const hasSnapshot =
      row.paymentPerVideoSnapshot !== null ||
      (bonuses !== null && bonuses.length > 0);
    if (hasSnapshot) {
      return {
        paymentPerVideo: toNum(row.paymentPerVideoSnapshot),
        basePayMinViews: row.basePayMinViewsSnapshot,
        viewBonuses: bonuses ?? [],
        viewBonusMode: row.viewBonusModeSnapshot,
      };
    }
    return {
      paymentPerVideo: fallbackPaymentPerVideo,
      basePayMinViews: fallbackBasePayMinViews,
      viewBonuses: fallbackViewBonuses,
      viewBonusMode: fallbackViewBonusMode,
    };
  }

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

  const videos: VideoBreakdownRow[] = [];
  for (const [, rows] of groups) {
    // Best (most-viewed) platform row drives the pay structure.
    const best = rows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const rate = resolveRowRate(best);
    const excluded = rows.some((r) => r.excludeFromEarnings);
    const override = rows.find((r) => r.manualEarningsOverride !== null)
      ?.manualEarningsOverride ?? null;

    let basePay = new Prisma.Decimal(0);
    let bonusPay = new Prisma.Decimal(0);
    let totalPay = new Prisma.Decimal(0);

    if (!excluded) {
      if (override !== null) {
        // Override wins — bypasses base/bonus entirely.
        totalPay = override;
      } else {
        if (best.viewCount >= rate.basePayMinViews) {
          basePay = new Prisma.Decimal(rate.paymentPerVideo);
        }
        const sortedBonuses = [...rate.viewBonuses].sort(
          (a, b) => b.views - a.views,
        );
        for (const tier of sortedBonuses) {
          if (best.viewCount >= tier.views) {
            bonusPay = new Prisma.Decimal(tier.bonus);
            break;
          }
        }
        totalPay =
          rate.viewBonusMode === "REPLACE"
            ? Prisma.Decimal.max(basePay, bonusPay)
            : basePay.plus(bonusPay);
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
      hasOverride: override !== null,
      basePay: roundCents(toNum(basePay)),
      bonusPay: roundCents(toNum(bonusPay)),
      totalPay: roundCents(toNum(totalPay)),
    });
  }

  // Newest video first.
  videos.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime(),
  );

  const totalEarnings = roundCents(
    videos.reduce((sum, v) => sum + v.totalPay, 0),
  );

  return NextResponse.json({
    videos,
    totalEarnings,
    rate: {
      paymentPerVideo: toNum(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonusMode: campaign.viewBonusMode,
      currency: "USD",
    },
  });
}
