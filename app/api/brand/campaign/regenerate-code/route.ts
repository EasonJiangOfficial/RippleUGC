/**
 * POST /api/brand/campaign/regenerate-code
 * Generates a new invite code for the brand's single UGC-program campaign.
 * Old code becomes invalid immediately.
 */
import { NextRequest, NextResponse } from "next/server";
import { createId } from "@paralleldrive/cuid2";
import { requireBrandManager } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(_req: NextRequest) {
  // TEAM-LEVEL (OWNER *or* MANAGER) — `requireBrandManager`.
  //
  // This route used to be OWNER-ONLY (`requireBrandOwner`) on the reasoning
  // that "rotating the invite code instantly invalidates the live invite link
  // every prospective creator holds — a brand-level security control, not a
  // day-to-day program operation, so team MANAGERS are excluded". That
  // reasoning is recorded here rather than deleted, because it is no longer
  // the rule: the product owner decided (2026-08) that "only the team can
  // generate an invite link, not the student… community and brand should
  // match", and the community sibling
  // (/api/community/invites/regenerate-code) has always admitted OWNER *or*
  // MANAGER via requireCommunityLeader. The brand side was the odd one out, so
  // it is widened to match rather than the community side narrowed.
  //
  // This is a deliberate WIDENING of a brand permission, and it stops exactly
  // where the team does. `requireBrandManager` = `requireBrandSession` PLUS an
  // independent, database-authoritative assertion that the acting user is a
  // true OWNER/MANAGER of the resolved org — the same guard the money routes
  // use. A creator/student, an EDITOR/HEAD_EDITOR/VA staff seat, and a
  // previewing owner whose effective role is capped all still 403.
  const brand = await requireBrandManager();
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
