/**
 * POST /api/community/alerts/[id]/ping-discord — community mirror of the brand
 * ping route. Manually posts one creator trend alert to a chosen Discord
 * channel on the community's connection (Phase 1 fallback for the Alerts page).
 *
 * Body: { channelId: string }.
 *
 * `assertNotImpersonatingMutation` runs FIRST (a leader in "View as" gets 403),
 * then `requireCommunityLeader()` resolves the org id server-side. Scoped to
 * the leader's communityId, so a leader can only ping its OWN alerts through
 * its OWN connection.
 *
 * MONEY-FREE: the embed carries alert content only (see lib/alerts/discord-ping).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { pingAlertToDiscord } from "@/lib/alerts/discord-ping";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export const runtime = "nodejs";

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const blocked = assertNotImpersonatingMutation(req);
  if (blocked) return blocked;

  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const channelId = typeof body?.channelId === "string" ? body.channelId : "";

  const result = await pingAlertToDiscord(leader.communityId, id, channelId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ success: true });
}

export const POST = withJsonErrorBoundary("community/alerts/[id]/ping-discord POST", postHandler);
