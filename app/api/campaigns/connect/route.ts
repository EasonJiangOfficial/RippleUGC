/**
 * POST /api/campaigns/connect — Creator connects to a brand campaign via
 * invite code.
 *
 * The join semantics live in the shared lib/campaign/join-campaign.ts
 * (Phase 1b extraction) — the SAME helper the admin link-creators route and
 * the browse-and-join flow use, so every attach path stays consistent:
 * link-or-create the replica with the FULL pay copy, awaited BrandMembership,
 * inspiration auto-add, and campaign-niche stamping. This route only owns the
 * invite-code lookup and the response wire shape.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { joinBrandCampaign } from "@/lib/campaign/join-campaign";
import { isCreatorCapable } from "@/lib/creator/capability";
import { toNumOrNull } from "@/lib/money";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

const schema = z.object({
  inviteCode: z.string().min(1),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid invite code" },
      { status: 400 }
    );
  }

  // Only creator-capable accounts can join a brand campaign — checked BEFORE the
  // invite lookup so a non-creator can't distinguish valid codes (403) from
  // invalid ones (404), matching the pre-refactor response semantics.
  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). A dedicated VA
  // account and a non-enabled BRAND stay 403. Read DB-authoritative (fresh role +
  // isCreatorEnabled), never a cached JWT claim.
  const me = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!isCreatorCapable(me)) {
    return NextResponse.json(
      { error: "Only creator accounts can join a brand UGC deal." },
      { status: 403 }
    );
  }

  // Find the brand campaign by invite code.
  const campaign = await prisma.campaign.findUnique({
    where: { inviteCode: parsed.data.inviteCode },
    select: {
      id: true,
      name: true,
      brandId: true,
      brand: { select: { id: true, brandName: true, orgType: true } },
    },
  });
  if (!campaign || !campaign.brandId) {
    return NextResponse.json(
      { error: "Invalid or expired invite code" },
      { status: 404 }
    );
  }

  const result = await joinBrandCampaign({
    creatorId: userId!,
    masterCampaignId: campaign.id,
  });

  if (!result.ok) {
    switch (result.code) {
      case "NOT_CREATOR":
        return NextResponse.json({ error: result.message }, { status: 403 });
      case "NAME_CONFLICT":
        return NextResponse.json({ error: result.message }, { status: 409 });
      case "PLAN_CAP":
        return NextResponse.json(
          { error: result.message, upgradeRequired: true },
          { status: 403 }
        );
      case "MASTER_NOT_FOUND":
      default:
        // Covers archived/retired campaigns too — the invite is dead.
        return NextResponse.json(
          { error: "Invalid or expired invite code" },
          { status: 404 }
        );
    }
  }

  // Joining an org via invite code completes the fresh creator's Ripple
  // onboarding — same rationale as the magic-link accept route: don't force the
  // org member through the wizard that hides the org roadmap. Idempotent.
  await prisma.user.updateMany({
    where: { id: userId!, onboardingCompleted: false },
    data: { onboardingCompleted: true },
  });

  const brandName = campaign.brand?.brandName ?? "brand";
  const serialized = {
    ...result.campaign,
    // Serialize the Decimal money columns to plain numbers (audit P1-8).
    paymentPerVideo: toNumOrNull(result.campaign.paymentPerVideo),
    cpmRate: toNumOrNull(result.campaign.cpmRate),
  };

  // A COMMUNITY-org join lands the creator on the community's own
  // CREATOR-FACING member view (leaderboard/courses/roadmap — no
  // money/posting), not the generic campaign detail: that's the surface the
  // invite link/code actually pointed them at. A regular UGC-program brand
  // keeps the existing /campaigns/{id} destination.
  const redirectTo =
    campaign.brand?.orgType === COMMUNITY_ORG_TYPE
      ? `/community-view/${campaign.brandId}`
      : `/campaigns/${result.campaign.id}`;

  if (result.status === "linked") {
    return NextResponse.json({
      message: `UGC Deal "${campaign.name}" linked to ${brandName}`,
      campaign: serialized,
      redirectTo,
    });
  }
  return NextResponse.json(
    {
      message: `Joined "${campaign.name}" by ${brandName}`,
      campaign: serialized,
      redirectTo,
    },
    { status: 201 }
  );
}
