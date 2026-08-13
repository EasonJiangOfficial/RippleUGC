/**
 * POST /api/brand/creators/[id]/roadmap/steps/[stepId]/check
 *
 * The BRAND leader's "check off for a member" mutation — the exact mirror of
 * .../community/creators/[id]/roadmap/steps/[stepId]/check, with the guard
 * swapped (the same pattern the sibling roadmap-progress GET route and the
 * to-dos/weekly-goals leader routes already use).
 *
 * THIN lens wrapper: this file owns ONLY the brand leader auth guard
 * (`requireBrandSession`). The scoped read/write + every refusal live in
 * lib/community/roadmap-leader-check.ts, shared verbatim with the community
 * sibling.
 */
import { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { handleLeaderCompleteRoadmapStep } from "@/lib/community/roadmap-leader-check";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; stepId: string }> },
) {
  const { brandId, userId, error } = await requireBrandSession();
  if (error) return error;
  const { id, stepId } = await params;
  return handleLeaderCompleteRoadmapStep(
    { orgKind: "brand", orgId: brandId!, memberId: id },
    stepId,
    userId!,
  );
}

export const POST = withJsonErrorBoundary(
  "brand/creators/[id]/roadmap/steps/[stepId]/check POST",
  postHandler,
);
