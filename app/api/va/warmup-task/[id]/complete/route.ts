/**
 * POST /api/va/warmup-task/[id]/complete — the acting VA marks a per-post
 * warmup task done (PENDING → DONE, stamps completedAt).
 *
 * DISTINCT from /api/va/warmup/[id]/complete (the OLD daily WarmupTask
 * checklist). Double-scoped via requireVa: the task must belong to a creator
 * assigned to this VA and be PENDING. A double-submit matches 0 rows and 409s.
 * See lib/va/warmup-task-actions.ts for the atomic guard. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { completeVaWarmupTask } from "@/lib/va/warmup-task-actions";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const result = await completeVaWarmupTask(id, vaUserId, creatorIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("va/warmup-task/[id]/complete POST", postHandler);
