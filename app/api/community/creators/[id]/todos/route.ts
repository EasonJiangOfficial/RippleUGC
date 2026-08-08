/**
 * Personal per-creator to-dos — COMMUNITY leader routes.
 *  - GET  /api/community/creators/[id]/todos   → that member's to-dos
 *  - POST /api/community/creators/[id]/todos   → assign a new to-do
 *
 * THIN lens wrapper: this file owns ONLY the community auth guard
 * (`requireCommunityLeader`). Validation + the org-scoped read/write live in
 * lib/org/member-ops-http.ts, shared verbatim with the brand sibling.
 *
 * IDOR-safe: requireCommunityLeader resolves the acting community server-side,
 * and the shared handler verifies [id] is a current member of it before
 * reading/writing.
 */
import { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  handleListMemberTodos,
  handleCreateMemberTodo,
} from "@/lib/org/member-ops-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  return handleListMemberTodos({
    orgKind: "community",
    orgId: communityId!,
    memberId: id,
  });
}

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  return handleCreateMemberTodo(req, {
    orgKind: "community",
    orgId: communityId!,
    memberId: id,
  });
}

export const POST = withJsonErrorBoundary("community/creators/[id]/todos POST", postHandler);
