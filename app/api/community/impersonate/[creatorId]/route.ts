/**
 * POST /api/community/impersonate/[creatorId] — start a read-only "View as"
 * impersonation session.
 *
 * Authorization:
 *  1. Caller must be a COMMUNITY leader (`requireCommunityLeader`).
 *  2. The target creator must be a member of this community — enforced inside
 *     `startImpersonation`, which checks for a live BrandMembership(brandId=
 *     leaderId, creatorId) and returns 404 if absent.
 *
 * On success: an ImpersonationSession audit row is created and a signed,
 * httpOnly cookie is set on the response. The hard read-only boundary
 * (blocking every non-GET while the cookie is present) lives in middleware.ts.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireCommunityLeader, startImpersonation } from "@/lib/community";

type Params = { params: Promise<{ creatorId: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const { creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // A leader may never "view as" themselves.
  if (creatorId === leader.userId) {
    return NextResponse.json(
      { error: "Cannot view as yourself" },
      { status: 400 },
    );
  }

  const result = await startImpersonation(leader.userId, creatorId);
  if (result.error) return result.error;

  const res = NextResponse.json({
    ok: true,
    redirect: `/community/view/${creatorId}`,
  });
  res.cookies.set(result.cookie);
  return res;
}
