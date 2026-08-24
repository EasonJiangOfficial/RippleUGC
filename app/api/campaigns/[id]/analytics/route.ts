/**
 * GET /api/campaigns/[id]/analytics
 *
 * CREATOR-FACING per-campaign ANALYTICS. Returns the community-member-view-style
 * dashboard bundle for THIS brand-sponsored campaign's cohort — hero KPIs
 * (creators / videos / views + the VIEWER's OWN earnings), reach/cadence trends,
 * roster health, and top content — so a creator who clicks into a brand-sponsored
 * campaign sees the same rich analytics they get on a community page, scoped to
 * this one campaign. Rendered ALONGSIDE the normal campaign surfaces (posting,
 * matching, settings) — additive, never replacing them.
 *
 * ELIGIBILITY (no analytics otherwise — `eligible: false`, null bundle, 200):
 *  - the campaign must be BRAND-SPONSORED (`isBrandSponsoredCampaign`: brandId set
 *    AND brand.orgType !== COMMUNITY). Own / creator-only / community campaigns
 *    have no campaign-cohort analytics (community members get the community-view
 *    page instead).
 *  - SOLO COHORT: unlike the peer leaderboard (≥2 creators), analytics render at
 *    ANY cohort size — a solo creator still sees their own reach/cadence/content
 *    on this campaign; the peer surfaces just contain only them.
 *
 * AUTHZ (security-critical — same matrix as the leaderboard route, no IDOR):
 *  - caller identity comes from the SESSION (`requireSession().userId`), then the
 *    impersonation-aware acting user (read-only "View as"); never a client value.
 *  - the caller must be a legitimate PARTICIPANT: they own a ConnectedAccount on
 *    THIS campaign, OR they are the campaign-row owner, OR they are the brand
 *    itself. A creator who is not in this campaign is rejected (403).
 *  - IMPERSONATION SCOPE: a leader "viewing as" a creator may only read campaigns
 *    THEIR OWN org controls — never another brand's campaign the shared creator
 *    also happens to be on (403).
 *
 * MONEY (security-critical): the ONLY money in the response is
 * `analytics.hero.viewerEarnings` — the ACTING viewer's OWN earnings on THIS
 * campaign, computed from THEIR posts only. No peer money is read or returned
 * anywhere; the cohort sections come from the money-free aggregators. No peer
 * EMAIL appears either — `creatorEmail` is stripped from the content rows.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import { getCampaignCreatorIds } from "@/lib/campaigns/creator-leaderboard/aggregate";
import {
  buildCampaignAnalytics,
  getCampaignCreatorIdentities,
} from "@/lib/campaigns/creator-analytics/aggregate";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import type { CampaignAnalyticsResponse } from "@/lib/campaigns/creator-analytics/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Trend-series window for the analytics bundle. Widens the trend charts only
 * (hero deltas stay fixed at 30d-vs-prior-30d). Unknown → 30d.
 */
const windowSchema = z.enum(["30d", "90d"]).catch("30d");

/** The not-eligible response: no campaign analytics to show. Always 200. */
function notEligible(): NextResponse {
  const empty: CampaignAnalyticsResponse = {
    eligible: false,
    totalCreators: 0,
    analytics: null,
  };
  return NextResponse.json(empty);
}

export async function GET(
  req: NextRequest,
  { params }: RouteContext,
): Promise<NextResponse> {
  // 1. Authenticate — caller identity comes from the SESSION, never the client.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A brand/community leader "viewing as" a creator must see the analytics THAT
  // creator sees — GET reads act as the validated impersonated creator (mutations
  // are blocked by middleware); otherwise this is just the session user.
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  const { id: campaignId } = await params;

  // 2. Load the campaign + its brand orgType (needed for the brand-sponsored
  //    predicate, which fails CLOSED if the brand relation isn't selected).
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      id: true,
      userId: true,
      brandId: true,
      // masterCampaignId feeds the canonical session-scope guard (standalone-
      // master replica handling under impersonation).
      masterCampaignId: true,
      brand: { select: { orgType: true } },
    },
  });

  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND) — evaluated IMMEDIATELY after existence
  // validation and BEFORE the participant check, so a foreign existing campaign
  // is indistinguishable from a missing one: BOTH 404, regardless of whether the
  // impersonated creator participates. A brand/community admin "viewing as" a
  // creator may only read campaigns the org the "View as" session is BOUND to
  // (`scopeOrgId`) controls — never another brand's campaign the shared creator
  // happens to also be on, and never every org the impersonator manages. The
  // canonical session-scope guard (brand tenant, else standalone-master owner)
  // fails closed. If this ran AFTER the 403 participant check, a NON-participant
  // foreign campaign would 403 while a nonexistent id 404s — an existence oracle
  // (P1-GATE2 F6 / codex F1). No-op when not impersonating → self-access is
  // byte-identical.
  if (
    acting.impersonating &&
    !(await sessionControlsCampaign(acting.scopeOrgId!, campaign))
  ) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // 3. AUTHZ — the caller must be a legitimate participant in THIS campaign.
  //    Participant = owns a ConnectedAccount on this campaign, OR is the
  //    campaign-row owner, OR is the brand itself. Checked server-side from the
  //    (acting) userId — a non-participant can never read these analytics.
  const isOwner = campaign.userId === userId;
  const isBrand = campaign.brandId != null && campaign.brandId === userId;
  let isParticipant = isOwner || isBrand;
  if (!isParticipant) {
    const account = await prisma.connectedAccount.findFirst({
      where: { campaignId, userId, disconnectedAt: null },
      select: { id: true },
    });
    isParticipant = account != null;
  }
  if (!isParticipant) {
    return NextResponse.json(
      { error: "You are not a participant in this UGC deal" },
      { status: 403 },
    );
  }

  // 4. ELIGIBILITY — only brand-sponsored campaigns get campaign analytics.
  //    Own / creator-only / community campaigns return not-eligible (no leak).
  if (!isBrandSponsoredCampaign(campaign)) {
    return notEligible();
  }

  const window: DashboardWindow = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "30d",
  );

  // 5. Cohort = distinct creators currently on THIS campaign. NO ≥2 minimum
  //    (that precedent applies to the PEER leaderboard) — self analytics render
  //    at any size, fully zero-shaped when the cohort is empty.
  const creatorIds = await getCampaignCreatorIds(campaignId);
  const identities = await getCampaignCreatorIdentities(creatorIds);

  // 6. Build the campaign-scoped, money-free-for-peers bundle (the viewer's own
  //    earnings is the single money field, computed from THEIR posts only).
  const analytics = await buildCampaignAnalytics(
    campaignId,
    creatorIds,
    identities,
    userId,
    window,
  );

  const response: CampaignAnalyticsResponse = {
    eligible: true,
    totalCreators: creatorIds.length,
    analytics,
  };

  return NextResponse.json(response);
}
