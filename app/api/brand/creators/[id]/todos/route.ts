/**
 * Personal per-creator to-dos — BRAND leader routes.
 *  - GET  /api/brand/creators/[id]/todos   → that member's to-dos
 *  - POST /api/brand/creators/[id]/todos   → assign a new to-do
 *
 * THIN lens wrapper: this file owns ONLY the brand auth guard
 * (`requireBrandSession`). Validation + the org-scoped read/write live in
 * lib/org/member-ops-http.ts, shared verbatim with the community sibling.
 * CreatorTodo rows are keyed by `brandId` — the ORG id — so both org kinds
 * read and write the same model, each scoped to their own org.
 *
 * IDOR-safe: requireBrandSession resolves the acting brand server-side, and the
 * shared handler verifies [id] is a current member of it before reading/writing.
 */
import { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  handleListMemberTodos,
  handleCreateMemberTodo,
} from "@/lib/org/member-ops-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  return handleListMemberTodos({ orgKind: "brand", orgId: brandId!, memberId: id });
}

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  return handleCreateMemberTodo(req, {
    orgKind: "brand",
    orgId: brandId!,
    memberId: id,
  });
}

export const POST = withJsonErrorBoundary("brand/creators/[id]/todos POST", postHandler);
