/**
 * POST /api/brand/campaign/regenerate-code
 * Generates a new invite code for the brand's single UGC-program campaign.
 * Old code becomes invalid immediately.
 */
import { NextRequest, NextResponse } from "next/server";
import { createId } from "@paralleldrive/cuid2";
import { requireBrandOwner } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(_req: NextRequest) {
  // OWNER-ONLY: rotating the invite code instantly invalidates the live
  // invite link every prospective creator holds — a brand-level security
  // control, not a day-to-day program operation, so team MANAGERS are
  // excluded (requireBrandOwner → 403).
  const brand = await requireBrandOwner();
  if (brand.error) return brand.error;

  const campaign = await getOrCreateBrandCampaign(brand.brandId);
  const inviteCode = createId().slice(0, 8).toUpperCase();

  const updated = await prisma.campaign.update({
    where: { id: campaign.id },
    data: { inviteCode },
    select: { id: true, inviteCode: true },
  });

  return NextResponse.json(updated);
}

export const POST = withJsonErrorBoundary("brand/campaign/regenerate-code POST", postHandler);
