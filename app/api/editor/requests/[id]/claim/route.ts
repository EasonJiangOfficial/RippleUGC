/**
 * POST /api/editor/requests/[id]/claim — first-to-claim an edit request (Q12.2).
 *
 * Triple-guarded, mirroring /api/editor/tasks/[id]/accept:
 *   1. AUTH — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. SCOPE/IDOR — the atomic claim is scoped by `editRequestScopeWhere`, so an
 *      out-of-scope request matches 0 rows → 404 (no id enumeration). A
 *      brand-scoped editor cannot claim another org's or a global request; an
 *      unprovisioned/inactive editor gets 403 and reaches nothing.
 *   3. RACE — a compare-and-set on (status=AVAILABLE, editorUserId=null, scope):
 *      the loser of two concurrent claims gets 409. Copied verbatim from
 *      acceptEditTask, which is the correct in-repo precedent.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { claimEditRequest } from "@/lib/editor/requests";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: Request, { params }: Params) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;
  const result = await claimEditRequest(id, userId, brandId);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, editRequestId: result.editRequestId });
}

export const POST = withJsonErrorBoundary(
  "editor/requests/[id]/claim POST",
  postHandler,
);
