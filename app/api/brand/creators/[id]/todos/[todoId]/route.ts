/**
 * Personal per-creator to-dos — BRAND leader edit/delete.
 *  - PATCH  /api/brand/creators/[id]/todos/[todoId]  → edit
 *  - DELETE /api/brand/creators/[id]/todos/[todoId]  → remove
 *
 * THIN lens wrapper: this file owns ONLY the brand auth guard
 * (`requireBrandSession`). Validation + the org-scoped write live in
 * lib/org/member-ops-http.ts, shared verbatim with the community sibling.
 * Every write there is scoped to (brandId = acting org, creatorId = [id]) so a
 * leader can only touch to-dos assigned in their own org — another org's row
 * 404s exactly like a row that does not exist.
 */
import { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  handleUpdateMemberTodo,
  handleDeleteMemberTodo,
} from "@/lib/org/member-ops-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; todoId: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id, todoId } = await params;
  return handleUpdateMemberTodo(req, {
    orgKind: "brand",
    orgId: brandId!,
    memberId: id,
    todoId,
  });
}

export const PATCH = withJsonErrorBoundary(
  "brand/creators/[id]/todos/[todoId] PATCH",
  patchHandler,
);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; todoId: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id, todoId } = await params;
  return handleDeleteMemberTodo({
    orgKind: "brand",
    orgId: brandId!,
    memberId: id,
    todoId,
  });
}

export const DELETE = withJsonErrorBoundary(
  "brand/creators/[id]/todos/[todoId] DELETE",
  deleteHandler,
);
