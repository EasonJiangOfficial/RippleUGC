/**
 * PATCH /api/editor/videos/[id] — the editor's per-row workflow controls on
 * ONE of their assigned students' EDITING-phase videos.
 *
 * Two actions drive the row through NOT_STARTED -> IN_PROGRESS -> DONE:
 *   { action: "START" }  — begin editing (stamps editStartedAt + editedByUserId)
 *   { action: "FINISH" } — done editing: stamps editDoneAt AND flips the
 *                          creator's creativePhase EDITING -> FEEDBACK (the same
 *                          single transition the old "Send to Feedback" made).
 *
 * Triple-guarded:
 *   1. AUTH   — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. IDOR   — the post's creator MUST be one of THIS editor's assigned
 *               students, else 403. An editor can never touch a post outside
 *               their assignments (nor another org's post).
 *   3. STATE  — the transition is validated by the pure `planEditorTransition`
 *               state machine (can't Finish before Start; only EDITING rows;
 *               double-Start / double-Finish handled idempotently).
 *
 * MONEY-SAFETY: the update writes only editorState + the edit stamps +
 * (on FINISH) creativePhase. It never reads or writes any pay/earnings field.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import { prisma } from "@/lib/prisma";
import { planEditorTransition } from "@/lib/editor/workflow";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  action: z.enum(["START", "FINISH"]),
});

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Unknown editor action." },
      { status: 400 },
    );
  }
  const { action } = parsed.data;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      creativePhase: true,
      editorState: true,
      editStartedAt: true,
      editDoneAt: true,
      editedByUserId: true,
    },
  });

  if (!post) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // IDOR guard — the post must belong to one of this editor's students.
  if (!creatorUserIds.includes(post.userId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const plan = planEditorTransition(
    { editorState: post.editorState, creativePhase: post.creativePhase as string },
    action,
    { now: new Date(), editorUserId: userId },
  );

  if (!plan.ok) {
    return NextResponse.json({ error: plan.message }, { status: plan.status });
  }

  // Idempotent repeat (double-Start / double-Finish) — nothing to write.
  if (plan.idempotent) {
    return NextResponse.json({
      id: post.id,
      editorState: post.editorState,
      creativePhase: post.creativePhase,
      editStartedAt: post.editStartedAt,
      editDoneAt: post.editDoneAt,
    });
  }

  // Compare-and-set: the write only lands if the row is STILL in the exact
  // (editorState, creativePhase) the transition was planned from. This enforces
  // the state machine at WRITE time, so two concurrent/stale FINISH requests
  // can't both apply the patch and overwrite `editDoneAt` — the second's guard
  // no longer matches (row already moved to DONE), so it writes nothing. Under
  // READ COMMITTED the second updateMany blocks on the first's row lock, then
  // re-evaluates against the committed state → count 0. (Codex HIGH.)
  const claim = await prisma.scheduledPost.updateMany({
    where: {
      id,
      editorState: post.editorState,
      // Use the enum value directly (NOT `as string`) — the Prisma `where`
      // types the enum field as CreativePhase, so a plain string is rejected.
      creativePhase: post.creativePhase,
    },
    data: plan.patch,
  });

  // Return the AUTHORITATIVE current row whether we won the compare-and-set
  // (claim.count === 1) or a concurrent request already applied the transition
  // (claim.count === 0) — either way the exactly-once guarantee holds and the
  // caller gets the true state.
  const current = await prisma.scheduledPost.findUnique({
    where: { id },
    select: {
      id: true,
      editorState: true,
      creativePhase: true,
      editStartedAt: true,
      editDoneAt: true,
    },
  });

  if (!current) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(current);
}
