/**
 * Personal per-creator to-dos — COMMUNITY leader edit/delete.
 *  - PATCH  /api/community/creators/[id]/todos/[todoId]  → edit
 *  - DELETE /api/community/creators/[id]/todos/[todoId]  → remove
 *
 * THIN lens wrapper: this file owns ONLY the community auth guard
 * (`requireCommunityLeader`). Validation + the org-scoped write live in
 * lib/org/member-ops-http.ts, shared verbatim with the brand sibling. Every
 * write there is scoped to (brandId = acting community, creatorId = [id]) so a
 * leader can only touch to-dos assigned in their own community — another org's
 * row 404s exactly like a row that does not exist.
 */
import { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  handleUpdateMemberTodo,
  handleDeleteMemberTodo,
} from "@/lib/org/member-ops-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; todoId: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, todoId } = await params;
  return handleUpdateMemberTodo(req, {
    orgKind: "community",
    orgId: communityId!,
    memberId: id,
    todoId,
  });
}

export const PATCH = withJsonErrorBoundary(
  "community/creators/[id]/todos/[todoId] PATCH",
  patchHandler,
);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; todoId: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, todoId } = await params;
  return handleDeleteMemberTodo({
    orgKind: "community",
    orgId: communityId!,
    memberId: id,
    todoId,
  });
}

export const DELETE = withJsonErrorBoundary(
  "community/creators/[id]/todos/[todoId] DELETE",
  deleteHandler,
);
