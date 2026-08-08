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
  // true OWNER/MANAGER of the resolved org — the SAME authority
  // /api/brand/team/invite-link enforces (its `canManageTeamInvites` and this
  // guard's `hasOrgAuthority` are the same raw-role re-read), not a role check
  // hand-rolled here. A creator/student and an EDITOR/HEAD_EDITOR/VA staff seat
  // still 403.
  //
  // WHAT THE WIDENING ALSO CHANGES, named rather than glossed: a brand owner
  // running "Preview as a role" used to be 403'd here, because
  // `applyPreviewRoleCap` caps their effective `teamRole` OWNER→MANAGER and
  // `requireBrandOwner` reads that capped role. `requireBrandManager` admits a
  // MANAGER, and the org ACCOUNT short-circuits `hasOrgAuthority`, so the guard
  // now lets them through — EXACTLY as `requireCommunityLeader` always has on
  // the community side, which is the point of the parity. No write escapes: the
  // Edge read-only wall (lib/community/mutation-guard.ts) 403s every non-GET
  // /api/* request while a preview/view-as cookie is present, so the rotation
  // still cannot run inside a preview.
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
