/**
 * GET /api/campaigns/[id]/videos/earnings — the creator's OWN per-video payout
 * breakdown for one campaign.
 *
 * The creator-lens twin of GET /api/brand/creators/[id]/videos: the SAME
 * canonical numbers the brand sees for this creator (one row per
 * cross-platform video group with its attributed display money, plus the
 * creator total), produced by the SAME shared builder
 * (lib/video-earnings.ts buildVideoEarningsBreakdown — computeAggregatePay +
 * alignRevenueWithAggregate; pay math is never duplicated). Feeds the payout
 * chips + total in the shared video matching panel on the creator's
 * campaign page.
 *
 * This is the creator's own money, so it belongs on their lens (the creator
 * post detail page already shows aligned revenue through the same helper).
 * Marked-irrelevant videos come back flagged with $0 — the creator sees the
 * brand's call reflected (dimmed row) but has NO toggle anywhere; the
 * irrelevant verb stays brand-only (POST/DELETE /api/brand/posts/[id]/
 * irrelevant rejects creator sessions).
 *
 * Auth: the campaign must belong to the acting user (impersonation-aware via
 * resolveActingUserId, exactly like the sibling GET /api/campaigns/[id]/videos
 * — a read-only "View as" session can look, the middleware blocks non-GET).
 * Scope: every PlatformPost on the creator's currently-connected accounts
 * attached to THIS campaign (`disconnectedAt: null`), mirroring the brand
 * lens so both sides reconcile.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { buildVideoEarningsBreakdown } from "@/lib/video-earnings";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  // The campaign must be the acting user's own (their brand-linked copy or a
  // personal campaign). 404 — never reveal whether a foreign id exists.
  // `userId`/`brandId`/`masterCampaignId` are also selected to reconcile the
  // campaign's tenant against the impersonation org under "View as" (guard
  // below): standalone-master replicas carry brandId null + a masterCampaignId.
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: {
      userId: true,
      brandId: true,
      masterCampaignId: true,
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
      // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
      viewAggregationMode: true,
    },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" a member M may not
  // read per-video earnings for a campaign owned by ANOTHER brand M happens to
  // belong to. Admit the campaign iff its owning org === the org the "View as"
  // session is bound to (`scopeOrgId`) — brand tenant, or a standalone-master
  // replica whose master belongs to that org. 404 (not 403) so a foreign
  // campaign M owns is indistinguishable from a missing one — the guard must not
  // become an existence oracle (P1-GATE2 F6); matches the ownership miss above.
  // No-op when not impersonating, so normal creator self-access is byte-identical.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Same select + lens shape as the brand route: all posts on the creator's
  // currently-connected accounts attached to THIS campaign. `userId` is
  // defensive (the owned-campaign check above already pins ownership).
  const platformPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: userId!,
        campaignId: id,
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
      cpmModeSnapshot: true,
      cpmMinViewsSnapshot: true,
      tierEvaluationModeSnapshot: true,
      manualEarningsOverride: true,
      overrideSource: true,
      overrideOriginalCents: true,
      overrideReason: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
    orderBy: { postedAt: "desc" },
  });

  return NextResponse.json(buildVideoEarningsBreakdown(campaign, platformPosts));
}
