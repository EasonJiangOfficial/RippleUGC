/**
 * POST /api/editor/tasks/[id]/accept — Uber-ACCEPT a pool task (Inc 6b).
 *
 * Triple-guarded:
 *   1. AUTH — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. IDOR/ORG — the atomic claim in acceptEditTask is scoped to EVERY seat
 *      the editor holds (`brandIds`), so a task in an org they hold no seat in
 *      matches 0 rows → 404 (no id enumeration) and can never be claimed.
 *   2b. EXCLUSIVITY — acceptEditTask refuses the claim with 403 when an org the
 *      editor sits in has `editorsExclusive` on and the task is elsewhere.
 *   3. RACE — the claim is a compare-and-set on (status=AVAILABLE,
 *      editorUserId=null): the loser of two concurrent accepts gets 409.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { acceptEditTask } from "@/lib/editor/pool";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: Request, { params }: Params) {
  const { userId, brandIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;
  const result = await acceptEditTask(id, userId, brandIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, scheduledPostId: result.scheduledPostId });
}

export const POST = withJsonErrorBoundary("editor/tasks/[id]/accept POST", postHandler);
