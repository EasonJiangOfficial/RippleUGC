/**
 * POST /api/va/warmup-task/[id]/claim — the acting VA claims a per-post warmup
 * task (stamps claimedAt; status stays PENDING so the MISSED sweep skips it).
 *
 * DISTINCT from /api/va/warmup/[id]/claim (the OLD daily WarmupTask checklist).
 * Double-scoped via requireVa: the task must belong to a creator assigned to
 * this VA and be PENDING & unclaimed. See lib/va/warmup-task-actions.ts for the
 * atomic guard. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { claimVaWarmupTask } from "@/lib/va/warmup-task-actions";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const result = await claimVaWarmupTask(id, vaUserId, creatorIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("va/warmup-task/[id]/claim POST", postHandler);
