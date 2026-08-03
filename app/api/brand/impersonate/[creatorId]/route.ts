/**
 * POST /api/brand/impersonate/[creatorId] — start a read-only "View as"
 * impersonation session for a BRAND owner or team manager.
 *
 * This is the brand-side mirror of POST /api/community/impersonate/[creatorId].
 * It reuses the SAME generalized impersonation engine (`startImpersonation`) and
 * the SAME signed `rc_impersonate` cookie, exit/status routes, middleware
 * read-only block, and `resolveActingUserId` read swap — the only difference is
 * the authorization gate.
 *
 * Authorization (org-type agnostic, NO COMMUNITY requirement):
 *  1. Caller must be an authorized member of a brand org — `requireBrandManager`
 *     resolves the OWNER (role=BRAND, brandId===userId) OR a BrandTeamMember
 *     whose TRUE role is OWNER/MANAGER, and returns the `brandId` they control.
 *     A non-brand user → 403; a staff-only EDITOR/HEAD_EDITOR/VA seat → 403
 *     (C1: "view as" hands the actor the creator's whole app, so it must never
 *     be reachable from a collapsed `teamRole`).
 *  2. The target creator MUST be a CURRENT member of THAT brand — enforced
 *     inside `startImpersonation`, which checks BrandMembership(brandId=brandId,
 *     creatorId) and 404s if absent. Because the brandId comes from the session's
 *     own authorization (never from the request), an actor can only ever target
 *     members of their OWN org — never a non-member or another brand's creator.
 *
 * The session is keyed on the resolved `brandId` (the org that owns the
 * BrandMembership rows), NOT the session user id, so "View as" works for team
 * managers, not just the owner login (where userId === brandId).
 *
 * On success: an ImpersonationSession audit row is created and a signed,
 * httpOnly cookie is set on the response. The hard read-only boundary (blocking
 * every non-GET while the cookie is present) lives in middleware.ts.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireBrandManager } from "@/lib/brand-auth";
import { startImpersonation } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ creatorId: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  // GUARDRAIL (no nesting): while an admin is logged in as a brand (admin
  // act-as), starting a read-only "View as" on top is blocked.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const brand = await requireBrandManager();
  if (brand.error) return brand.error;

  // Brand-ONLY: requireBrandManager admits any role=BRAND user — but a COMMUNITY
  // org is ALSO role=BRAND (orgType="COMMUNITY"). A community must use its own
  // /api/community/impersonate route (guarded by requireCommunityLeader), never
  // this brand path. Assert the resolved org is a real BRAND (Codex).
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId! },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community view-as for community organizations" },
      { status: 403 },
    );
  }

  const { creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // A brand may never "view as" their own org entity or their own session user
  // (the org is not a member of itself; keyed on brandId so a team manager can't
  // target the org entity either).
  if (creatorId === brand.brandId || creatorId === brand.userId) {
    return NextResponse.json(
      { error: "Cannot view as yourself" },
      { status: 400 },
    );
  }

  // Keyed on the session-resolved brandId (never a request value), so the actor
  // can only impersonate a CURRENT member of THEIR OWN org. startImpersonation
  // 404s when the target has no BrandMembership to this brand.
  const result = await startImpersonation(brand.brandId, creatorId);
  if (result.error) return result.error;

  const res = NextResponse.json({
    ok: true,
    redirect: "/dashboard",
  });
  res.cookies.set(result.cookie);
  return res;
}

export const POST = withJsonErrorBoundary("brand/impersonate/[creatorId] POST", postHandler);
