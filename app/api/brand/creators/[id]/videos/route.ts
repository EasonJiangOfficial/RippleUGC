/**
 * GET /api/brand/creators/[id]/videos — per-creator earnings-by-video breakdown
 *
 * MEMBER VISIBILITY RULE (owner-approved): for a creator who is a CURRENT
 * BrandMembership member, the brand creator detail page sees
 *  - posts on accounts attached to THIS brand's campaigns (payable — the
 *    canonical lens, unchanged), PLUS
 *  - posts on accounts attached to the member's PERSONAL campaigns
 *    (campaign.brandId IS NULL) and accounts with no campaign at all —
 *    DISPLAY-ONLY rows: $0 pay, onCampaign: false, never in any total.
 *  - EXCLUDED, hard privacy line (#244): accounts attached to ANOTHER brand's
 *    campaign (campaign.brandId set and not this brand) are NEVER visible.
 *
 * Every account lens below comes from lib/brand/member-visibility.ts — the
 * payable half, the display-only half, and their union, which is the SAME
 * `memberVisibleAccountWhere` the KPI/chart routes aggregate. That is load-
 * bearing, not tidiness: while #1155 narrowed the metrics lens but not this
 * one, a member's page showed "Total Views 0 / Videos 0" directly above a
 * ledger listing all 355 of their videos.
 *
 * PAY stays campaign-scoped. ALL of the math lives in the SHARED builder
 * (lib/video-earnings.ts buildVideoEarningsBreakdown — computeAggregatePay +
 * the canonical alignRevenueWithAggregate attribution), which also feeds the
 * creator's own lens of the SAME numbers (GET /api/campaigns/[id]/videos/
 * earnings). Composition (documented decision): the builder is fed ONLY the
 * campaign-scoped posts — pay math byte-identical to before — and the
 * personal-campaign posts are APPENDED afterwards as zero-pay display rows
 * (buildOffCampaignDisplayRows; no pay math runs on them, so they cannot
 * count toward totalEarnings, the bonus aggregate, or cycle math). A personal
 * post whose UnifiedVideo group already contains a brand-campaign post is
 * SKIPPED (the paid group row already represents that video; the same-
 * campaign invariant means such mixed groups should not exist anyway) — this
 * also keeps earningIds unique across the merged list.
 *
 * Rows from each post's pay-rate SNAPSHOT (locked at sync time; the
 * campaign's CURRENT rate is only the fallback for legacy posts with no
 * snapshot — see resolveRowRate), respecting manualEarningsOverride
 * (override wins), excludeFromEarnings (shown as $0 / excluded) and
 * markedIrrelevantAt ("Mark Irrelevant" — composes with excludeFromEarnings:
 * $0 + dropped from the bonus aggregate, but the row stays visible so the
 * brand can undo it). Those verbs apply to THIS-brand-campaign rows only.
 *
 * Auth: requireBrandSession + the creator must be a BrandMembership member of
 * the caller's brand. `disconnectedAt: null` on every account lens (a
 * disconnected account's old videos neither count nor display).
 *
 * Empty-state signals for the combined Videos card:
 *  - campaignAccountCount — connected accounts on THIS brand's campaigns;
 *  - visibleAccountCount — campaign accounts PLUS personal/no-campaign
 *    accounts (other brands' accounts deliberately NOT counted — the privacy
 *    guard would otherwise leak their existence).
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
import {
  buildVideoEarningsBreakdown,
  buildOffCampaignDisplayRows,
  type VideoEarningsCampaign,
} from "@/lib/video-earnings";
import { parsePostedWindow } from "@/lib/posted-window";
import {
  memberVisibleAccountWhere,
  memberPayableAccountWhere,
  memberDisplayOnlyAccountWhere,
} from "@/lib/brand/member-visibility";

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

  const campaignRateSelect = {
    id: true,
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
  } as const;

  // The THREE shared lenses (lib/brand/member-visibility.ts): the payable
  // half, the display-only half (the member's unattached + personal-campaign
  // accounts — neither can ever match an account on another brand's campaign),
  // and their union, which the KPI/chart routes aggregate verbatim.
  const payableAccountWhere = memberPayableAccountWhere(creatorId, brandId!);
  const displayOnlyAccountWhere = memberDisplayOnlyAccountWhere(
    creatorId,
    brandId!,
  );
  const visibleAccountWhere = memberVisibleAccountWhere(creatorId, brandId!);

  // Optional cycle window (gte start / lt end) — absent params leave the
  // full-history behavior byte-identical.
  const postedAtWindow = windowResult.window
    ? { postedAt: windowResult.window }
    : {};

  const [
    platformPosts,
    personalPosts,
    campaignGroupLinks,
    campaignAccountCount,
    visibleAccountCount,
  ] = await Promise.all([
      // PAYABLE lens: only posts on accounts that belong to THIS creator AND
      // THIS brand's campaigns — the no-IDOR scope. `disconnectedAt: null`
      // matches the canonical brand lens (lib/brand/overview.ts,
      // worker/creator-trend-alerts.ts).
      prisma.platformPost.findMany({
        where: {
          connectedAccount: payableAccountWhere,
          ...postedAtWindow,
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
          connectedAccount: {
            select: { campaign: { select: campaignRateSelect } },
          },
        },
        orderBy: { postedAt: "desc" },
      }),
      // DISPLAY-ONLY lens: the member's personal-campaign / no-campaign
      // posts. Narrow select — no pay columns, because no pay math may ever
      // run on these rows. Another brand's campaign accounts can never match
      // this scope (their campaign.brandId is non-null).
      prisma.platformPost.findMany({
        where: {
          connectedAccount: displayOnlyAccountWhere,
          ...postedAtWindow,
        },
        select: {
          id: true,
          platform: true,
          viewCount: true,
          mediaUrl: true,
          postedAt: true,
          unifiedVideoLink: { select: { unifiedVideoId: true } },
        },
        orderBy: { postedAt: "desc" },
      }),
      // UNWINDOWED group ids of every brand-campaign post by this creator —
      // the personal-copy dedupe-skip below must know campaign membership
      // across ALL cycles. Building the skip set from the WINDOWED payable
      // posts mislabels a campaign video's personal copy as "Not on your
      // campaign" whenever the payable copy was posted in a different cycle
      // (Bugbot, this PR). Lean select: group ids only, never pay data.
      prisma.platformPost.findMany({
        where: {
          connectedAccount: payableAccountWhere,
          unifiedVideoLink: { isNot: null },
        },
        select: { unifiedVideoLink: { select: { unifiedVideoId: true } } },
      }),
      // Empty-state discriminator: connected accounts on THIS campaign.
      prisma.connectedAccount.count({ where: payableAccountWhere }),
      // Empty-state discriminator: ALL accounts visible under the member
      // rule (this campaign + personal + no campaign). Other brands'
      // accounts are NOT counted — counting them would leak their existence.
      prisma.connectedAccount.count({ where: visibleAccountWhere }),
    ]);

  // Pay math sees ONLY this-brand-campaign posts. Snapshot-less legacy rows
  // fall back to the row's own campaign rate, not the brand master campaign.
  const breakdown = buildVideoEarningsBreakdown(campaign, platformPosts, {
    fallbackCampaignForPost: (post) =>
      (post.connectedAccount?.campaign as VideoEarningsCampaign | null) ??
      campaign,
  });

  // Append personal posts as zero-pay display rows. A personal post whose
  // unified group already holds a brand-campaign post is skipped — the paid
  // group row already represents that video (and earningIds stay unique).
  // The skip set comes from the UNWINDOWED group query, not the windowed
  // payable posts: campaign membership is a property of the video, not of
  // the cycle being viewed.
  const brandGroupIds = new Set(
    campaignGroupLinks
      .map((p) => p.unifiedVideoLink?.unifiedVideoId)
      .filter((id): id is string => id != null),
  );
  const offCampaignRows = buildOffCampaignDisplayRows(
    personalPosts.filter(
      (p) =>
        p.unifiedVideoLink == null ||
        !brandGroupIds.has(p.unifiedVideoLink.unifiedVideoId),
    ),
  );

  // Merged ledger, newest first (the same ordering contract as before).
  const videos = [...breakdown.videos, ...offCampaignRows].sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime(),
  );

  return NextResponse.json({
    ...breakdown,
    videos,
    campaignAccountCount,
    visibleAccountCount,
  });
}
