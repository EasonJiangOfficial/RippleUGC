/**
 * DELETE /api/editing/requests/[id] — the creator withdraws an UNCLAIMED
 * request and is refunded.
 *
 * All the logic is `cancelEditRequestByCreator` (lib/editor/requests.ts): an
 * atomic CAS on (id, creatorUserId, status=AVAILABLE, editorUserId=null)
 * followed by the SAME idempotent refund path the Q14 sweep uses. This route
 * adds only session resolution and a rate limit.
 *
 * ⚠️ Withdrawal is UNDER-SPECIFIED, and the domain layer says so: Q14 covers
 * TIMEOUTS, not voluntary withdrawal, and nobody has ruled on whether a creator
 * may cancel work an editor has already started. The conservative reading is
 * implemented — AVAILABLE only — so this can never cancel paid-for labour. If
 * the owner wants a claimed request withdrawable, that is a product decision
 * with an editor-compensation question attached, not a widened `where`.
 */
import { NextRequest, NextResponse } from "next/server";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { cancelEditRequestByCreator } from "@/lib/editor/requests";

async function deleteHandler(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`edit-request-withdraw:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const result = await cancelEditRequestByCreator(id, userId!);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.message },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    refundedCredits: result.refundedCredits,
  });
}

export const DELETE = withJsonErrorBoundary(
  "editing/requests/[id] DELETE",
  deleteHandler,
);
