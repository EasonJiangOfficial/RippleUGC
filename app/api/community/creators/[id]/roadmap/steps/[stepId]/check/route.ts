/**
 * POST /api/community/creators/[id]/roadmap/steps/[stepId]/check
 *
 * The COMMUNITY leader's "check off for a member" mutation — the leader twin
 * of the member's own POST /api/community/roadmap/steps/[id]/check.
 *
 * THIN lens wrapper: this file owns ONLY the community leader auth guard
 * (`requireCommunityLeader` — never `requireCommunityMember`, which resolves
 * the SESSION user's own membership and would be exactly the wrong check for
 * a leader acting on someone else). The scoped read/write + every refusal
 * (cross-org, lesson-gated, unanswered required fields) live in
 * lib/community/roadmap-leader-check.ts, shared verbatim with the brand
 * sibling at app/api/brand/creators/[id]/roadmap/steps/[stepId]/check.
 */
import { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { handleLeaderCompleteRoadmapStep } from "@/lib/community/roadmap-leader-check";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; stepId: string }> },
) {
  const { communityId, userId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, stepId } = await params;
  return handleLeaderCompleteRoadmapStep(
    { orgKind: "community", orgId: communityId!, memberId: id },
    stepId,
    userId!,
  );
}

export const POST = withJsonErrorBoundary(
  "community/creators/[id]/roadmap/steps/[stepId]/check POST",
  postHandler,
);
