/**
 * POST /api/community/alerts/[id]/read — mark one creator trend alert read
 * (community mirror of the brand route).
 *
 * `assertNotImpersonatingMutation` runs FIRST (defense-in-depth alongside the
 * middleware block): a leader in "View as" gets 403 "Read-only session…".
 * Then `requireCommunityLeader()` + the same idempotent mark-read keyed on
 * the leader's org id (foreign/missing ids → 404, no existence leak).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { markOrgTrendAlertRead } from "@/lib/alerts/org-trend-feed";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const blocked = assertNotImpersonatingMutation(req);
  if (blocked) return blocked;

  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const { id } = await params;
  const result = await markOrgTrendAlertRead(leader.communityId, id);
  if (result === "not-found") {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}

export const POST = withJsonErrorBoundary("community/alerts/[id]/read POST", postHandler);
