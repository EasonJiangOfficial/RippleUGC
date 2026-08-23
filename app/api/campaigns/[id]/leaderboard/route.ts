/**
 * GET /api/campaigns/[id]/leaderboard
 *
 * CREATOR-FACING per-campaign leaderboard. Returns the ranked board of the
 * creators participating in THIS brand-sponsored campaign — each creator's total
 * views, de-duped video count, avg views, engagement rate, platforms, and a
 * per-video drill-down — with the VIEWER's own row flagged (`isViewer`) and their
 * rank surfaced, so a creator can benchmark THEIR performance against their peers
 * on this one campaign.
 *
 * ELIGIBILITY (no board otherwise — `eligible: false`, empty leaderboard, 200):
 *  - the campaign must be BRAND-SPONSORED (`isBrandSponsoredCampaign`: brandId set
 *    AND brand.orgType !== COMMUNITY). Own / creator-only / community campaigns
 *    have no peer board.
 *  - it must have ≥2 DISTINCT creators (distinct connected-account userIds). A
 *    solo campaign has no one to compare to.
 *
 * AUTHZ (security-critical — no IDOR, scoped to THIS campaign only):
 *  - caller identity comes from the SESSION (`requireSession().userId`), then the
 *    impersonation-aware acting user (read-only "View as"); never a client value.
 *  - the caller must be a legitimate PARTICIPANT: they own a ConnectedAccount on
 *    THIS campaign, OR they are the campaign-row owner, OR they are the brand
 *    itself. A creator who is not in this campaign is rejected (403) — they can
 *    never pull a campaign's board they aren't part of.
 *
 * MONEY (security-critical): NO money is computed or returned for ANY creator —
 * not the viewer, not their peers. This route does not read a single money column
 * and does not import any earnings aggregator. The viewer may see their OWN
 * earnings elsewhere on the campaign page, but never another creator's money here.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  getCampaignCreatorIds,
  aggregateCampaignCreatorLeaderboard,
} from "@/lib/campaigns/creator-leaderboard/aggregate";
import type { CampaignLeaderboardResponse } from "@/lib/campaigns/creator-leaderboard/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** The not-eligible response: no peer board to show. Always 200 (additive UI). */
function notEligible(): NextResponse {
  const empty: CampaignLeaderboardResponse = {
    eligible: false,
    totalCreators: 0,
    totalVideos: 0,
    totalViews: 0,
    viewerRank: null,
    leaderboard: [],
  };
  return NextResponse.json(empty);
}

export async function GET(
  _req: Request,
  { params }: RouteContext,
): Promise<NextResponse> {
  // 1. Authenticate — caller identity comes from the SESSION, never the client.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A brand/community leader "viewing as" a creator must see the board THAT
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
  // creator may only read boards for campaigns the org the "View as" session is
  // BOUND to (`scopeOrgId`) controls — never another brand's campaign the shared
  // creator happens to also be on, and never every org the impersonator manages.
  // The canonical session-scope guard (brand tenant, else standalone-master
  // owner) fails closed. If this ran AFTER the 403 participant check, a
  // NON-participant foreign campaign would 403 while a nonexistent id 404s — an
  // existence oracle (P1-GATE2 F6 / codex F1). No-op when not impersonating →
  // self-access is byte-identical.
  if (
    acting.impersonating &&
    !(await sessionControlsCampaign(acting.scopeOrgId!, campaign))
  ) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // 3. AUTHZ — the caller must be a legitimate participant in THIS campaign.
  //    Participant = owns a ConnectedAccount on this campaign, OR is the
  //    campaign-row owner, OR is the brand itself. Checked server-side from the
  //    (acting) userId — a non-participant can never read this board (no IDOR).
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

  // 4. ELIGIBILITY — only brand-sponsored campaigns get a peer board. Own /
  //    creator-only / community campaigns return not-eligible (no leak).
  if (!isBrandSponsoredCampaign(campaign)) {
    return notEligible();
  }

  // 5. Distinct creators on THIS campaign. A board needs ≥2 to compare to.
  const creatorIds = await getCampaignCreatorIds(campaignId);
  if (creatorIds.length < 2) {
    return notEligible();
  }

  // 6. Build the money-free, campaign-scoped, ranked leaderboard.
  const leaderboard = await aggregateCampaignCreatorLeaderboard(
    campaignId,
    creatorIds,
    userId,
  );

  const totalVideos = leaderboard.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = leaderboard.reduce((sum, r) => sum + r.totalViews, 0);
  const viewerRank = leaderboard.find((r) => r.isViewer)?.rank ?? null;

  const response: CampaignLeaderboardResponse = {
    eligible: true,
    totalCreators: creatorIds.length,
    totalVideos,
    totalViews,
    viewerRank,
    leaderboard,
  };

  return NextResponse.json(response);
}
