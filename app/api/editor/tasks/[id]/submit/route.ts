/**
 * POST /api/editor/tasks/[id]/submit — "Done — uploaded to READY" (Inc 6b).
 *
 * Guarded:
 *   1. AUTH — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. IDOR — submitEditTask's compare-and-set is scoped to
 *      (status=CLAIMED, editorUserId=me, brandId=my-org): a task in ANOTHER
 *      org returns 404 (no existence leak), a task claimed by another editor
 *      403, a not-yet/no-longer-claimed task 409, a missing one 404.
 *
 * On success the task flips SUBMITTED and the linked post is driven to
 * FEEDBACK/DONE (reused planEditorTransition FINISH) so it becomes VA-queue-
 * eligible — fully reaching the queue once the Inc-8 READY import attaches the
 * video + flips status PENDING_APPROVAL.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { submitEditTask } from "@/lib/editor/pool";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: Request, { params }: Params) {
  const { userId, brandIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;
  const result = await submitEditTask(id, userId, brandIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("editor/tasks/[id]/submit POST", postHandler);
