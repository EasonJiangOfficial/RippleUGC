/**
 * POST /api/va/warmup/[id]/claim — the acting VA claims a warmup task
 * (PENDING → CLAIMED, stamps vaUserId + claimedAt).
 *
 * Double-scoped via requireVa: the task must belong to a creator assigned to
 * this VA, and be PENDING. See lib/va/warmup-actions.ts for the atomic guard.
 * MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { claimWarmupTask } from "@/lib/va/warmup-actions";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const result = await claimWarmupTask(id, vaUserId, creatorIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("va/warmup/[id]/claim POST", postHandler);
