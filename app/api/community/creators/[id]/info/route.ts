/**
 * Community leader — per-member PERSONAL INFO (phone, weekly meeting, portfolio).
 *  - GET   /api/community/creators/[id]/info → stored info + member email +
 *          a suggested portfolio URL auto-resolved from their Ripple portfolio
 *  - PATCH /api/community/creators/[id]/info → leader updates the fields
 *
 * THIN lens wrapper: this file owns ONLY the community auth guard
 * (`requireCommunityLeader`). Validation + the org-scoped read/write live in
 * lib/org/member-ops-http.ts, shared verbatim with the brand sibling.
 *
 * IDOR-safe: requireCommunityLeader resolves the acting community SERVER-SIDE
 * (never a request value) and the shared handler verifies [id] is a current
 * member of THAT org before reading/writing (404 otherwise — no existence leak).
 */
import { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  handleGetMemberInfo,
  handlePatchMemberInfo,
} from "@/lib/org/member-ops-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  return handleGetMemberInfo({
    orgKind: "community",
    orgId: communityId!,
    memberId: id,
  });
}

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  return handlePatchMemberInfo(req, {
    orgKind: "community",
    orgId: communityId!,
    memberId: id,
  });
}

export const PATCH = withJsonErrorBoundary("community/creators/[id]/info PATCH", patchHandler);
