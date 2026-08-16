/**
 * POST /api/community/impersonate/[creatorId] — start a read-only "View as"
 * impersonation session.
 *
 * Authorization:
 *  1. Caller must be a COMMUNITY leader (`requireCommunityLeader`).
 *  2. The target creator must be a member of this community — enforced inside
 *     `startImpersonation`, which checks for a live BrandMembership(brandId=
 *     communityId, creatorId) and returns 404 if absent.
 *
 * The session is keyed on `communityId` (the brand/community entity that owns
 * the BrandMembership rows), NOT the session user id, so "View as" works for
 * team managers, not just the owner login (where userId === communityId).
 *
 * On success: an ImpersonationSession audit row is created, a signed
 * httpOnly cookie is set, and the client is sent to
 * `/community-view/{communityId}` — that member's student community UI.
 * Never `/dashboard` (individual-creator Analytics chrome). The hard
 * read-only boundary (blocking every non-GET while the cookie is present)
 * lives in middleware.ts.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireCommunityLeader, startImpersonation } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ creatorId: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  // GUARDRAIL (no nesting): while an admin is logged in as a community leader
  // (admin act-as), starting a read-only "View as" on top is blocked — the
  // admin guard validates the ADMIN claim against the REAL session, which the
  // act-as swap below would otherwise mask.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const { creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // A leader may never "view as" their own community entity (the community is
  // not a member of itself; keyed on communityId so a team manager can't target
  // the community org either).
  if (creatorId === leader.communityId || creatorId === leader.userId) {
    return NextResponse.json(
      { error: "Cannot view as yourself" },
      { status: 400 },
    );
  }

  const result = await startImpersonation(leader.communityId, creatorId);
  if (result.error) return result.error;

  // Land on THAT member's student community surface — not /dashboard, which
  // is the individual-creator Analytics chrome (Auto Poster / Inspiration /
  // Analytics / Finances). community-view reads via resolveActingUserId, so
  // the impersonated creator's membership, todos, and progress render.
  const res = NextResponse.json({
    ok: true,
    redirect: `/community-view/${leader.communityId}`,
  });
  res.cookies.set(result.cookie);
  return res;
}

export const POST = withJsonErrorBoundary("community/impersonate/[creatorId] POST", postHandler);
