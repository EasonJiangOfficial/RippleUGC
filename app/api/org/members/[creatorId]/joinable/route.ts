/**
 * GET /api/org/members/[creatorId]/joinable?orgKind=community
 *   200 { deals: JoinableDeal[] } (lib/org/coach-joinable-types.ts).
 *
 * The open UGC deals a STUDENT can join, for a community coach's "Join a UGC
 * deal" tab: the creator's own joinable list computed for the student (open
 * masters minus ones the student holds, never a community), plus whether the
 * brand sets the terms and the master's hashtags and posts per day.
 * Rules: lib/campaign/joinable-list.ts, lib/org/member-deal-join.ts.
 *
 * Gate as every coach route: requireOrgMemberGate (400 orgKind, 401, 403 staff
 * seat / wrong org kind / the student themself / not a member), then community
 * only (403). A read: not admin-act-as guarded, like the coach's other GETs.
 * Serves the SESSION org's view, never resolveActingUserId.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { coachJoinableDeals } from "@/lib/org/member-deal-join";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string }> },
) {
  const { creatorId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return NextResponse.json({ deals: await coachJoinableDeals(gate, creatorId) });
}
