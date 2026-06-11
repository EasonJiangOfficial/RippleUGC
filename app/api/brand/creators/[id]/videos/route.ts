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
 * ALL of the math lives in the SHARED builder (lib/video-earnings.ts
 * buildVideoEarningsBreakdown — computeAggregatePay + the canonical
 * alignRevenueWithAggregate attribution), which also feeds the creator's own
 * lens of the SAME numbers (GET /api/campaigns/[id]/videos/earnings). This
 * route owns only the brand authz + the brand-lens Prisma scope.
 *
 * Auth: requireBrandSession + the creator must be a BrandMembership member of
 * the caller's brand. We further scope to PlatformPost rows on accounts in the
 * brand's single campaign with `disconnectedAt: null` (no cross-brand
 * leakage / IDOR; the canonical brand lens).
 *
 * Optional `?start=ISO&end=ISO` bounds the breakdown to one postedAt window
 * (inclusive start, EXCLUSIVE end — the pay-cycle boundary contract; see
 * lib/posted-window.ts). The aggregate view bonus and the per-video
 * attribution are then computed over the WINDOWED set only, exactly how
 * lib/pay-cycle-service.ts pays one cycle — this is what lets the payments
 * roster show cycle-scoped per-video money that agrees with the cycle math.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { buildVideoEarningsBreakdown } from "@/lib/video-earnings";
import { parsePostedWindow } from "@/lib/posted-window";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // Strict window parse BEFORE any data access — a bad date is a clean 400,
  // never a silently unwindowed (full-history) breakdown.
  const windowResult = parsePostedWindow(req.nextUrl.searchParams);
  if (!windowResult.ok) {
    return NextResponse.json({ error: windowResult.error }, { status: 400 });
  }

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

  // Only posts on accounts that belong to THIS creator AND THIS brand's
  // campaign — the no-IDOR scope. `disconnectedAt: null` matches the
  // canonical brand lens (lib/brand/overview.ts, worker/creator-trend-alerts
  // .ts): a disconnected account's old videos no longer count or pay.
  const [platformPosts, campaignAccountCount] = await Promise.all([
    prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: creatorId,
          campaignId: campaign.id,
          disconnectedAt: null,
        },
        // Optional cycle window (gte start / lt end) — absent params leave
        // the full-history behavior byte-identical.
        ...(windowResult.window ? { postedAt: windowResult.window } : {}),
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
    }),
    // Empty-state discriminator for the combined Videos card: how many of
    // the creator's currently-connected accounts are attached to THIS
    // brand's campaign. 0 → "has not connected any accounts to your
    // campaign"; >0 with zero posts → "history sync pending". Deliberately
    // the SAME scope as the post lens above (campaignId + disconnectedAt:
    // null) so accounts on the creator's personal or other-brand campaigns
    // never leak into the signal — the cross-brand privacy guard stands.
    prisma.connectedAccount.count({
      where: {
        userId: creatorId,
        campaignId: campaign.id,
        disconnectedAt: null,
      },
    }),
  ]);

  return NextResponse.json({
    ...buildVideoEarningsBreakdown(campaign, platformPosts),
    campaignAccountCount,
  });
}
