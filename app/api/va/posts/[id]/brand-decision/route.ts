/**
 * POST /api/va/posts/[id]/brand-decision — the VA records a brand decision on a
 * held Ultra post, on the brand's behalf (Ultra Inc 4, plan §3 / §7 #8).
 *
 * Body: { action: "SENT" | "APPROVED" | "NEEDS_CHANGES", note?: string }
 *   - SENT          → stamp vaSentToBrandAt (the VA marked the cut sent to the
 *                     brand out-of-band). Accountability only; no transition.
 *   - APPROVED      → handleApprovalDecision(APPROVED) (routes Ultra approvals
 *                     through dispatchUltraPost internally: claim → schedule →
 *                     publish job → warmup tasks → reminders), then stamp
 *                     vaDecidedAt. Returns { ok, scheduledAt }.
 *   - NEEDS_CHANGES → REQUEST_REVISION back to the editor (lib/va/brand-decision).
 *
 * Authorization: session-gated by the /api/va/* middleware blanket; per-creator
 * IDOR scoping is enforced HERE via requireVa (creatorIds) — a VA may only act
 * on a post whose creator is assigned to them. A post out of scope / nonexistent
 * returns 404 (no id enumeration); wrong status returns 409.
 *
 * MONEY-FREE: no pay/token fields are read or written.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { handleApprovalDecision } from "@/lib/messaging";
import {
  loadScopedApprovalPost,
  stampSentToBrand,
  stampBrandApproved,
  requestBrandRevision,
} from "@/lib/va/brand-decision";

const bodySchema = z.object({
  action: z.enum(["SENT", "APPROVED", "NEEDS_CHANGES"]),
  note: z.string().trim().max(1000).optional(),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const rl = await checkRateLimit(`va-brand-decision:${vaUserId}`, {
    maxRequests: 20,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let parsed: z.infer<typeof bodySchema>;
  try {
    parsed = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  // IDOR + existence: load scoped to the VA's assigned creators. Null → 404
  // (out-of-scope and nonexistent are indistinguishable — no enumeration).
  const post = await loadScopedApprovalPost(id, creatorIds);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json(
      { error: `Post is ${post.status}, not pending approval` },
      { status: 409 },
    );
  }

  // NEEDS_CHANGES routes the cut back to the editor (footage REQUEST_REVISION).
  // planFootageTransition owns the FEEDBACK/DONE precondition and its own 409
  // messages, so this path is INTENTIONALLY not gated by the brand-readiness
  // check below — double-gating here would mask its specific error text. Thread
  // the (already trimmed, ≤1000) VA note through to the editor notification.
  if (parsed.action === "NEEDS_CHANGES") {
    const res = await requestBrandRevision(post, creatorIds, vaUserId, parsed.note);
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.status });
    }
    return NextResponse.json({ ok: true });
  }

  // FOOTAGE-READINESS GATE for the brand-facing actions (SENT / APPROVED). A
  // post that was sent back to editing (creativePhase EDITING, editorState
  // reset) is no longer a brand-ready cut, even though status is still
  // PENDING_APPROVAL. A VA must not be able to mark it "sent to brand" or
  // approve/schedule the stale cut until the editor re-finishes it
  // (→ creativePhase FEEDBACK, editorState DONE). Mirrors the queue filter in
  // lib/va/approval-queue.ts so the read model and the write path agree.
  if (post.creativePhase !== "FEEDBACK" || post.editorState !== "DONE") {
    return NextResponse.json(
      { error: "Post is not ready for brand approval" },
      { status: 409 },
    );
  }

  if (parsed.action === "SENT") {
    const res = await stampSentToBrand(id, creatorIds);
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.status });
    }
    return NextResponse.json({ ok: true, vaSentToBrandAt: new Date().toISOString() });
  }

  // action === "APPROVED": on-site approval on the brand's behalf. The existing
  // handler routes Ultra brand approvals through dispatchUltraPost (which owns
  // the atomic claim + scheduling). It NEVER throws; a dispatch failure surfaces
  // as !success and the post stays PENDING_APPROVAL (retryable).
  const actor = await prisma.user.findUnique({
    where: { id: vaUserId },
    select: { name: true },
  });
  const result = await handleApprovalDecision(
    id,
    null,
    "APPROVED",
    vaUserId,
    // NEVER fall back to the actor's email: decidedByName is rendered to the
    // CREATOR ("approved by …" in the decision email / Slack / Discord), so a
    // nameless VA's raw email would leak. Fall through to the neutral "VA" label.
    actor?.name ?? "VA",
  );

  if (!result.success) {
    const isConflict =
      (typeof result.error === "string" && result.error.startsWith("Post is already")) ||
      result.code === "BOOSTED_APPROVAL_TOO_LATE";
    return NextResponse.json(
      {
        error: result.error ?? "Failed to schedule the post.",
        // B8: BOOSTED_APPROVAL_TOO_LATE / BOOSTED_MIN_LEAD_TIME (+ earliestAt).
        ...(result.code ? { code: result.code } : {}),
        ...(result.earliestAt ? { earliestAt: result.earliestAt } : {}),
      },
      { status: isConflict ? 409 : 400 },
    );
  }

  // Winner only: stamp accountability + read the dispatch-assigned time.
  await stampBrandApproved(id, creatorIds);
  const scheduled = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { scheduledAt: true },
  });

  return NextResponse.json({
    ok: true,
    scheduledAt: scheduled?.scheduledAt ? scheduled.scheduledAt.toISOString() : null,
    // B8: the boosted outcome (see lib/messaging DecisionResult).
    ...(result.swello ? { held: false, swello: result.swello } : {}),
    ...(result.scheduleWarning ? { scheduleWarning: result.scheduleWarning } : {}),
  });
}
