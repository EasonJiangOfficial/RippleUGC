/**
 * POST /api/invites/[token]/accept — creator accepts a brand invite
 * Creates a BrandMembership + replicates the brand's campaign into the creator's
 * campaign list (matches the existing /api/campaigns/connect flow).
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign } from "@/lib/plan";
import { autoAddBrandCreatorsAsInspirationSources } from "@/lib/brand-inspiration";
import { createNotification } from "@/lib/notification-service";

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { userId, session, error } = await requireSession();
  if (error) return error;

  const { token } = await ctx.params;

  const invite = await prisma.brandInvite.findUnique({
    where: { token },
    include: {
      campaign: true,
      brand: {
        select: { id: true, brandName: true, name: true },
      },
    },
  });

  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  // A soft-archived (retired) campaign must not accept new joins — otherwise
  // an old invite link resurrects an active creator replica of a campaign the
  // admin already shut down.
  if (invite.campaign?.archivedAt) {
    return NextResponse.json(
      { error: "This campaign is no longer active." },
      { status: 410 },
    );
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

  // Verify the logged-in user isn't a brand
  const user = session?.user as { id?: string; role?: string; email?: string };
  if (user?.role === "BRAND") {
    return NextResponse.json(
      { error: "Brand accounts can't accept creator invites" },
      { status: 403 },
    );
  }

  // Email must match (case-insensitive) so one creator can't claim another's invite
  const userEmail = (user?.email ?? "").toLowerCase();
  const inviteEmail = invite.email.toLowerCase();
  if (userEmail && userEmail !== inviteEmail) {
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

  const campaign = invite.campaign;
  if (!campaign) {
    return NextResponse.json(
      { error: "Campaign not found for this invite" },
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
    // Creating a brand-linked campaign adds a NEW active campaign to the
    // creator's list, which counts toward their plan cap exactly like
    // POST /api/campaigns (canCreateCampaign counts every non-archived
    // campaign, brand-linked or not). Without this gate, a creator who already
    // has a SOFT-ARCHIVED same-name campaign falls through the active-only name
    // lookup above and creates an UNGATED active campaign, pushing their active
    // count past the cap. Enforce the same cap POST /api/campaigns uses.
    const planCheck = await canCreateCampaign(creatorId);
    if (!planCheck.allowed) {
      return NextResponse.json(
        { error: planCheck.reason, upgradeRequired: true },
        { status: 403 },
      );
    }

    // Same full payment field set as the update branch above — see comment.
    const newCampaign = await prisma.campaign.create({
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
        defaultHashtags: campaign.defaultHashtags,
        dailyVideos: campaign.dailyVideos,
      },
    });
    creatorCampaignId = newCampaign.id;
    void autoAddBrandCreatorsAsInspirationSources(newCampaign.id, creatorId);
  }

  await prisma.brandMembership.upsert({
    where: { brandId_creatorId: { brandId, creatorId } },
    create: { brandId, creatorId },
    update: {},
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

  if (claim.count === 0) {
    // Another concurrent request already accepted this invite. The
    // BrandMembership upsert above is idempotent so the user is correctly
    // a member; they just don't get a duplicate brand-side notification.
    return NextResponse.json({
      success: true,
      redirectTo: `/campaigns/${creatorCampaignId}`,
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
    redirectTo: `/campaigns/${creatorCampaignId}`,
    campaign: {
      id: creatorCampaignId,
      name: campaign.name,
    },
  });
}
