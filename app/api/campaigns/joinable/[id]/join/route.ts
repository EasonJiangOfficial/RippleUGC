/**
 * POST /api/campaigns/joinable/[id]/join — creator joins an OPEN campaign
 * (campaign overhaul Phase 2). No invite code: the master must be flagged
 * `isJoinable` by the admin. All join semantics live in the shared
 * lib/campaign/join-campaign.ts (replica link-or-create, full pay copy,
 * membership, inspiration sync, niche inheritance) — identical to the
 * invite-code and admin link paths.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { joinBrandCampaign } from "@/lib/campaign/join-campaign";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  // OPEN-join gate: only an admin-flagged joinable master accepts codeless
  // joins — a private brand campaign must keep requiring its invite code.
  const master = await prisma.campaign.findFirst({
    where: {
      id,
      isJoinable: true,
      archivedAt: null,
      OR: [{ brandId: { not: null } }, { isMaster: true }],
    },
    select: {
      id: true,
      name: true,
      userId: true,
      brandId: true,
      isMaster: true,
      brand: { select: { brandName: true, name: true } },
    },
  });
  // Strict master check — a replica must never be open-joinable even if its
  // isJoinable bit was somehow set (Codex #1 hardening). Standalone masters
  // qualify via isMaster.
  if (!master || !(master.isMaster || master.userId === master.brandId)) {
    return NextResponse.json(
      { error: "This campaign is not open for joining." },
      { status: 404 },
    );
  }

  const result = await joinBrandCampaign({
    creatorId: userId!,
    masterCampaignId: master.id,
  });

  if (!result.ok) {
    const status =
      result.code === "NAME_CONFLICT"
        ? 409
        : result.code === "PLAN_CAP" || result.code === "NOT_CREATOR"
          ? 403
          : 404;
    return NextResponse.json(
      {
        error: result.message,
        ...(result.code === "PLAN_CAP" ? { upgradeRequired: true } : {}),
      },
      { status },
    );
  }

  const brandLabel = master.brand?.brandName || master.brand?.name || "Ripple";
  return NextResponse.json(
    {
      message: `Joined "${master.name}" by ${brandLabel}`,
      campaignId: result.campaign.id,
    },
    { status: result.status === "created" ? 201 : 200 },
  );
}

export const POST = withJsonErrorBoundary("campaigns/joinable/[id]/join POST", postHandler);
