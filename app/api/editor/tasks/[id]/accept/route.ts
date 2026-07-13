/**
 * POST /api/editor/tasks/[id]/accept — Uber-ACCEPT a pool task (Inc 6b).
 *
 * Triple-guarded:
 *   1. AUTH — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. IDOR/ORG — the atomic claim in acceptEditTask is scoped to the acting
 *      editor's `brandId`, so an out-of-org task matches 0 rows → 404 (no id
 *      enumeration) and can never be claimed cross-org.
 *   3. RACE — the claim is a compare-and-set on (status=AVAILABLE,
 *      editorUserId=null): the loser of two concurrent accepts gets 409.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { acceptEditTask } from "@/lib/editor/pool";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: Request, { params }: Params) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;
  const result = await acceptEditTask(id, userId, brandId);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, scheduledPostId: result.scheduledPostId });
}

export const POST = withJsonErrorBoundary("editor/tasks/[id]/accept POST", postHandler);
