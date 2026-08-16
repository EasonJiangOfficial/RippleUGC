/**
 * POST /api/community/creators/[id]/roadmap/steps/[stepId]/check
 *
 * Community leader checks/unchecks a roadmap step for one member.
 * THIN lens wrapper: this file owns ONLY `requireCommunityLeader`. The
 * scoped write lives in lib/community/roadmap-leader-check.ts, shared with
 * the brand sibling.
 */
import { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { handleLeaderToggleRoadmapStep } from "@/lib/community/roadmap-leader-check";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; stepId: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, stepId } = await params;
  return handleLeaderToggleRoadmapStep(
    req,
    { orgKind: "community", orgId: communityId!, memberId: id },
    stepId,
  );
}

export const POST = withJsonErrorBoundary(
  "community/creators/[id]/roadmap/steps/[stepId]/check POST",
  postHandler,
);
