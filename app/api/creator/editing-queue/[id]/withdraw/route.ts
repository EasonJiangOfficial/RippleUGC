/**
 * POST /api/creator/editing-queue/[id]/withdraw — pull a post back from the
 * editor before they have opened it.
 *
 * ═══ WHY THIS IS A NEW ROUTE AND NOT A NEW `footageAction` ═════════════════
 * `PATCH /api/posts/[id]` owns HAND_OFF / APPROVE / REQUEST_REVISION, and this
 * is not a fourth member of that family: those three are all "the post moves
 * FORWARD through the editing round trip". This one UNDOES the hand-off, and
 * it is the only creator action on the round trip that removes a post from the
 * editor's queue entirely. It is also, deliberately, a route the /editing page
 * owns, so the page could ship without editing the shared post route.
 *
 * ═══ WHAT IT DOES, EXACTLY ════════════════════════════════════════════════
 * Reverses `planFootageTransition`'s HAND_OFF patch and nothing else:
 * creativePhase EDITING → FILMING, editorState → NOT_STARTED, and the editor
 * credit cleared. It does NOT touch `videoId` (the creator's raw clips stay
 * attached — they are their own footage), it does NOT touch `editedVideoId`
 * (there cannot be one; see the guard), and it touches no metric, no pay and
 * no credit field.
 *
 * ═══ THE GUARD IS THE WHOLE POINT ═════════════════════════════════════════
 * Only a row the editor has NOT opened may be pulled back. `editorState` must
 * still be NOT_STARTED. Yanking a job an editor is part way through is work
 * destroyed with no notice, which is why V2 offered its withdrawal from the
 * unclaimed state only, and why this refuses with 409 rather than racing.
 *
 * The compare-and-set in `updateMany` is what makes the guard real: an editor
 * pressing Start between the read and the write loses the race safely, because
 * the update matches zero rows and the caller is told so.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
import { withdrawRefusal } from "@/lib/editing/withdraw-refusal";
import { EDIT_TRANSPORT_REFUSAL } from "@/lib/editor/locked-post";
import { finishDeadlinePatch } from "@/lib/editor/deadlines";
import { cancelEditRequestByCreator } from "@/lib/editor/requests";

type Params = { params: Promise<{ id: string }> };

export const POST = routeHandler<Params>(
  "creator/editing-queue/withdraw",
  async (_req, { params }) => {
    const { userId, error } = await requireSession();
    if (error) return error;

    const limit = await checkRateLimit(`editing-withdraw:${userId}`, {
      maxRequests: 30,
      windowSec: 60,
    });
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Wait a moment and try again." },
        { status: 429 },
      );
    }

    const { id } = await params;
    // Ownership is the `userId` clause, not a role check: only the creator who
    // raised the hand-off may take it back.
    const post = await prisma.scheduledPost.findFirst({
      where: { id, userId },
      select: { id: true, publishTransport: true, creativePhase: true, editorState: true, editedVideoId: true, editClaimDueAt: true, editDeliveryDueAt: true, plannedEditRequests: { select: { id: true, status: true } } },
    });
    if (!post) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    if (post.publishTransport !== null) return NextResponse.json({ error: EDIT_TRANSPORT_REFUSAL }, { status: 409 });

    // Pool jobs leave the ScheduledPost in FILMING + NOT_STARTED. Their live
    // state — and the creator's debit — belongs to the linked EditRequest, so
    // the queue correctly renders them as AWAITING_EDITOR while the legacy
    // post-only refusal below correctly says the post itself is not a named
    // editor hand-off. Withdraw through the request's existing AVAILABLE-only
    // CAS instead: it owns the refund, creator ownership check, and the guard
    // that refuses once an editor has claimed the work.
    //
    // Prefer CLAIMED if corrupt/legacy data has more than one live request. A
    // creator must not cancel an AVAILABLE sibling and receive success while
    // an editor is already working on the same post.
    const poolRequest = post.plannedEditRequests
      .filter((request) => request.status === "CLAIMED" || request.status === "AVAILABLE")
      .sort((left, right) => {
        if (left.status !== right.status) return left.status === "CLAIMED" ? -1 : 1;
        return left.id.localeCompare(right.id);
      })[0];
    if (poolRequest) {
      const result = await cancelEditRequestByCreator(poolRequest.id, userId);
      if (!result.ok) {
        return NextResponse.json(
          { error: result.message },
          { status: result.status },
        );
      }
      return NextResponse.json({ ok: true, refundedCredits: result.refundedCredits });
    }

    const refusal = withdrawRefusal(post);
    if (refusal) return NextResponse.json({ error: refusal }, { status: 409 });

    const { count } = await prisma.scheduledPost.updateMany({
      where: {
        id,
        userId,
        publishTransport: null,
        ...OUT_AT_EDITOR_WHERE,
        creativePhase: post.creativePhase,
        editorState: "NOT_STARTED",
        editedVideoId: null,
      },
      data: {
        creativePhase: post.creativePhase === "EDITING" ? "FILMING" : post.creativePhase,
        editorState: "NOT_STARTED",
        editedByUserId: null,
        editStartedAt: null,
        editDoneAt: null,
        // ═══ AND THE EDITOR'S CLOCKS STOP — editing-assignment-13 ═════════
        //
        // The hand-off ARMED `editClaimDueAt` (`handOffDeadlinePatch`); this
        // reverses the hand-off, so it has to disarm it. It did not, and
        // `runEditDeadlineSweep`'s `overdueDeadlineWhere` reads ONLY the clocks
        // and the missed marker — not the phase — so 24h after a pull-back the
        // sweep opened a CLAIM_TIMEOUT escalation against the editor (admin
        // queue noise, blaming them for a post nobody held) and told the
        // creator *"Your editor has not started X within 24 hours"* about a
        // post they had taken back themselves.
        //
        // `finishDeadlinePatch()` is the ONE function that clears both clocks,
        // shared with the pool delivery's attach (`attachDeliveredCutInTx`,
        // lib/editor/requests.ts) — the sibling half of the same defect.
        ...finishDeadlinePatch(),
      },
    });
    if (count === 0) {
      return NextResponse.json(
        {
          error:
            "Your editor picked this up just now, so it could not be pulled back.",
        },
        { status: 409 },
      );
    }

    return NextResponse.json({ ok: true });
  },
);
