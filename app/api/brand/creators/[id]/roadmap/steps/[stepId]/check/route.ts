/**
 * POST /api/brand/creators/[id]/roadmap/steps/[stepId]/check
 *
 * Brand leader checks/unchecks a roadmap step for one member — the exact
 * mirror of the community sibling, with `requireBrandSession`.
 */
import { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { handleLeaderToggleRoadmapStep } from "@/lib/community/roadmap-leader-check";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; stepId: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id, stepId } = await params;
  return handleLeaderToggleRoadmapStep(
    req,
    { orgKind: "brand", orgId: brandId!, memberId: id },
    stepId,
  );
}

export const POST = withJsonErrorBoundary(
  "brand/creators/[id]/roadmap/steps/[stepId]/check POST",
  postHandler,
);
