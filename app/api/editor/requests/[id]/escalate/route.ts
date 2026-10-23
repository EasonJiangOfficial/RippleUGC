/**
 * POST /api/editor/requests/[id]/escalate — the editor flags a revision request
 * as unreasonable, for the owner to arbitrate.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Owner, 2026-08-15: revisions stay UNLIMITED and FREE — no cap, no paywall
 * after N rounds — and *"editor got paid anyway"*, so there is no auto-accept
 * and no timeout for a silent creator either. The editor's ONLY protection is
 * being able to put an unreasonable request in front of a human.
 *
 * It is also the exit from the one state the sibling `/release` route refuses.
 * A job that has already minted an `EditorEarning` cannot go back to the pool
 * (the next editor would be paid nothing for it), so an editor stuck in a
 * revision round they consider unreasonable would otherwise have no move at all
 * except to ghost — the behaviour this unit exists to replace.
 *
 * ⚠️ IT CHANGES NO STATE. The job stays CLAIMED with the same editor and no
 * money moves. Flagging must not become an undocumented second release path
 * around the payment check, so it is deliberately a REQUEST FOR A HUMAN and
 * nothing else. The admin surface is the existing `SystemAlert` feed rather than
 * a new queue.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireEditor } from "@/lib/editor/auth";
import { escalateEditRequestByEditor } from "@/lib/editor/requests";
import { EDIT_REQUEST_ISSUE_NOTE_MAX } from "@/lib/editor/issue-reasons";

const escalateSchema = z.object({
  reasonCode: z.string().trim().min(1).max(64),
  reasonNote: z.string().trim().max(EDIT_REQUEST_ISSUE_NOTE_MAX).optional(),
});

async function postHandler(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const { id } = await ctx.params;

  // Tighter than the release limit: an escalation raises an admin alert, and a
  // loop here would be a loop in the owner's inbox.
  const rl = await checkRateLimit(`edit-request-escalate:${userId}`, {
    maxRequests: 10,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = escalateSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Pick a reason before flagging this request." },
      { status: 400 },
    );
  }

  const result = await escalateEditRequestByEditor(id, userId, brandId, {
    reasonCode: parsed.data.reasonCode,
    reasonNote: parsed.data.reasonNote ?? null,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({ ok: true, editRequestId: result.editRequestId });
}

export const POST = routeHandler(
  "editor/requests/[id]/escalate POST",
  postHandler,
);
