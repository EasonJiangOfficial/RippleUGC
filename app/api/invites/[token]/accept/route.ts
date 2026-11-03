/**
 * POST /api/invites/[token]/accept — creator accepts a brand invite
 * Creates a BrandMembership + replicates the brand's campaign into the creator's
 * campaign list (matches the existing /api/campaigns/connect flow).
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign } from "@/lib/plan";
import { isCreatorCapable } from "@/lib/creator/capability";
import { autoAddBrandCreatorsAsInspirationSources } from "@/lib/brand-inspiration";
import { createNotification } from "@/lib/notification-service";
import { routeHandler } from "@/lib/api/json-boundary";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { acquireDealCapLock, countsTowardDealCap } from "@/lib/campaign/deal-cap-scope";

async function postHandler(
  _req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Accepting copies the brand campaign's full pay config onto the
  // creator's own campaign row — a plan/pay-rate write.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { token } = await ctx.params;

  const invite = await prisma.brandInvite.findUnique({
    where: { token },
    include: {
      campaign: true,
      brand: {
        select: { id: true, brandName: true, name: true, orgType: true },
      },
    },
  });

  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  if (invite.status !== "PENDING") {
    return NextResponse.json(
      { error: `Invite is ${invite.status.toLowerCase()}` },
      { status: 410 },
    );
  }

  if (invite.expiresAt < new Date()) {
    // Mark it expired for bookkeeping
    await prisma.brandInvite.update({
      where: { id: invite.id },
      data: { status: "EXPIRED" },
    });
    return NextResponse.json({ error: "Invite has expired" }, { status: 410 });
  }

  // Re-read role + email from the DB, NOT the cached JWT session: a stale token
  // can still claim CREATOR after a role change, and the JWT email can lag an
  // email change. Mirrors /api/campaigns/connect's DB role check so both join
  // paths gate identically (Codex HIGH).
  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled) — kept in lockstep
  // with connect so both join paths accept a dual-account creator identically. The
  // email-match check below still binds the invite to its intended recipient.
  const me = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, email: true, isCreatorEnabled: true },
  });
  if (!me || !isCreatorCapable(me)) {
    return NextResponse.json(
      { error: "Only creator accounts can accept creator invites" },
      { status: 403 },
    );
  }

  // Email must match (case-insensitive) so one creator can't claim another's invite.
  if (me.email.toLowerCase() !== invite.email.toLowerCase()) {
    return NextResponse.json(
      {
        error:
          "This invite was sent to a different email. Log in with the invited email to accept.",
      },
      { status: 403 },
    );
  }

  const brandId = invite.brandId;
  const creatorId = userId!;
  // A COMMUNITY-org invite lands the creator on the community's own
  // CREATOR-FACING member view (leaderboard/courses/roadmap — no
  // money/posting) instead of a generic campaign detail — that's the surface
  // the invite link actually pointed them at. A regular UGC-program brand
  // invite keeps the existing /campaigns/{id} destination (resolved below
  // once creatorCampaignId is known).
  const isCommunityInvite = invite.brand?.orgType === COMMUNITY_ORG_TYPE;

  const campaign = invite.campaign;
  if (!campaign) {
    return NextResponse.json(
      { error: "UGC Deal not found for this invite" },
      { status: 404 },
    );
  }

  // Replicate the brand's campaign into the creator's list (matches /api/campaigns/connect).
  // Match only an ACTIVE same-name campaign — an archived one is hidden/excluded
  // from the cap, so we create a fresh active campaign rather than resurrect it.
  const existingCreatorCampaign = await prisma.campaign.findFirst({
    where: { userId: creatorId, name: campaign.name, archivedAt: null },
    select: { id: true },
  });

  let creatorCampaignId: string;
  if (existingCreatorCampaign) {
    // Copy the FULL payment field set — base pay + min-views gate + bonus
    // tiers/mode + every CPM field. The creator copy is what
    // lib/sync/campaign-pay-snapshot.ts snapshots from, so a missing field
    // here makes new joiners snapshot creator-copy defaults instead of the
    // brand's actual deal (Codex HIGH, PR #280).
    await prisma.campaign.update({
      where: { id: existingCreatorCampaign.id },
      data: {
        brandId,
        paymentPerVideo: campaign.paymentPerVideo,
        basePayMinViews: campaign.basePayMinViews,
        viewBonuses: campaign.viewBonuses ?? Prisma.JsonNull,
        viewBonusMode: campaign.viewBonusMode,
        cpmRate: campaign.cpmRate,
        cpmViewUnit: campaign.cpmViewUnit,
        cpmCapViews: campaign.cpmCapViews,
        cpmTiers: campaign.cpmTiers ?? Prisma.JsonNull,
        cpmMode: campaign.cpmMode,
        cpmMinViews: campaign.cpmMinViews,
        tierEvaluationMode: campaign.tierEvaluationMode,
        defaultHashtags: campaign.defaultHashtags,
        dailyVideos: campaign.dailyVideos,
      },
    });
    creatorCampaignId = existingCreatorCampaign.id;
    void autoAddBrandCreatorsAsInspirationSources(
      existingCreatorCampaign.id,
      creatorId,
    );
  } else {
    // The cap refuses only a row the cap counts (lib/campaign/deal-cap-scope.ts).
    // Unlike a join replica, the row this route writes carries NO
    // masterCampaignId, so a BRAND-org invite row IS counted and stays capped:
    // a creator with a SOFT-ARCHIVED same-name campaign falls through the
    // active-only name lookup above and must not get an ungated active row
    // past the cap. A COMMUNITY invite row is never counted (owner, 2026-10-23:
    // a community join is not a UGC deal), so the cap never runs for it.
    const counted = countsTowardDealCap(creatorId, {
      masterCampaignId: null,
      brandId,
      brandOrgType: invite.brand?.orgType,
    });

    // Same full payment field set as the update branch above — see comment.
    const createRow = (db: Pick<typeof prisma, "campaign">) =>
      db.campaign.create({
      data: {
        userId: creatorId,
        name: campaign.name,
        description: campaign.description,
        color: campaign.color,
        brandId,
        paymentPerVideo: campaign.paymentPerVideo,
        basePayMinViews: campaign.basePayMinViews,
        viewBonuses: campaign.viewBonuses ?? Prisma.JsonNull,
        viewBonusMode: campaign.viewBonusMode,
        cpmRate: campaign.cpmRate,
        cpmViewUnit: campaign.cpmViewUnit,
        cpmCapViews: campaign.cpmCapViews,
        cpmTiers: campaign.cpmTiers ?? Prisma.JsonNull,
        cpmMode: campaign.cpmMode,
        cpmMinViews: campaign.cpmMinViews,
        tierEvaluationMode: campaign.tierEvaluationMode,
        defaultHashtags: campaign.defaultHashtags,
        dailyVideos: campaign.dailyVideos,
      },
    });

    // A counted row: the cap check and the create run in ONE transaction under
    // the creator's deal-cap lock, the lock a coach create or restore takes, so
    // the two cannot both take the last slot.
    const created = counted
      ? await prisma.$transaction(async (tx) => {
          await acquireDealCapLock(tx, creatorId);
          const planCheck = await canCreateCampaign(creatorId, tx);
          if (!planCheck.allowed) return { refused: planCheck.reason } as const;
          return { campaign: await createRow(tx) } as const;
        })
      : { campaign: await createRow(prisma) };
    if ("refused" in created) {
      return NextResponse.json(
        { error: created.refused, upgradeRequired: true },
        { status: 403 },
      );
    }
    const newCampaign = created.campaign;
    creatorCampaignId = newCampaign.id;
    void autoAddBrandCreatorsAsInspirationSources(newCampaign.id, creatorId);
  }

  await prisma.brandMembership.upsert({
    where: { brandId_creatorId: { brandId, creatorId } },
    create: { brandId, creatorId },
    update: {},
  });

  // Joining an org via invite COMPLETES the creator's Ripple onboarding. The
  // org invite IS their onboarding path — the brand campaign is pre-configured
  // and the dashboard "Getting started" card still guides account-connect — so
  // we don't force them through the full-screen first-campaign wizard, which
  // would otherwise HIDE the org's own roadmap until they finish it. Skipping it
  // lets the Ripple "Getting started" roadmap and the org roadmap co-render on
  // the dashboard (owner: both should appear together). Idempotent: the
  // `onboardingCompleted: false` predicate no-ops for an already-onboarded user.
  await prisma.user.updateMany({
    where: { id: creatorId, onboardingCompleted: false },
    data: { onboardingCompleted: true },
  });

  // Atomic claim: only flip PENDING → ACCEPTED. Concurrent accept attempts
  // (rare double-click + retry race) all see PENDING in their findUnique
  // above, so without this guard each would re-mark + re-notify. updateMany
  // returns count=1 for the winner and count=0 for losers.
  const claim = await prisma.brandInvite.updateMany({
    where: { id: invite.id, status: "PENDING" },
    data: {
      status: "ACCEPTED",
      acceptedAt: new Date(),
      acceptedBy: creatorId,
    },
  });

  const redirectTo = isCommunityInvite
    ? `/community-view/${brandId}`
    : `/campaigns/${creatorCampaignId}`;

  if (claim.count === 0) {
    // Another concurrent request already accepted this invite. The
    // BrandMembership upsert above is idempotent so the user is correctly
    // a member; they just don't get a duplicate brand-side notification.
    return NextResponse.json({
      success: true,
      redirectTo,
      campaign: { id: creatorCampaignId },
    });
  }

  // Notify the brand owner
  const creator = await prisma.user.findUnique({
    where: { id: creatorId },
    select: { name: true, email: true },
  });
  const creatorLabel = creator?.name ?? creator?.email ?? "A creator";
  const brandLabel =
    invite.brand?.brandName ?? invite.brand?.name ?? "your brand";

  await createNotification({
    userId: brandId,
    type: "BRAND_INVITE_ACCEPTED",
    title: `${creatorLabel} joined ${brandLabel}`,
    body: `${creatorLabel} accepted your UGC program invite.`,
    linkUrl: "/brand/dashboard",
  });

  return NextResponse.json({
    success: true,
    redirectTo,
    campaign: {
      id: creatorCampaignId,
      name: campaign.name,
    },
  });
}

export const POST = routeHandler("invites/[token]/accept POST", postHandler);
