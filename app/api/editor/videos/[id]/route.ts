/**
 * PATCH /api/editor/videos/[id] — the editor's per-row workflow controls on
 * ONE of their assigned students' EDITING-phase videos.
 *
 * Four actions:
 *   { action: "START" }  — begin editing (stamps editStartedAt + editedByUserId)
 *   { action: "PAUSE" }  — open a durable EditBreak (post STAYS in EDITING; the
 *                          open break is what marks it paused — no editorState /
 *                          footage-state-machine change).
 *   { action: "RESUME" } — close the open EditBreak.
 *   { action: "FINISH" } — done editing: stamps editDoneAt, accumulates this
 *                          round's NET time (gross − Σ closed breaks) onto the
 *                          durable editNetMs, AND flips the creator's
 *                          creativePhase EDITING -> FEEDBACK (the same single
 *                          transition the old "Send to Feedback" made).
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
import { summarizeSessionBreaks, planBreakTransition } from "@/lib/editor/breaks";
import { Prisma } from "@prisma/client";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  action: z.enum(["START", "FINISH", "PAUSE", "RESUME"]),
});

/** Authoritative row shape returned to the caller after any transition. */
const CURRENT_SELECT = {
  id: true,
  editorState: true,
  creativePhase: true,
  editStartedAt: true,
  editDoneAt: true,
  editNetMs: true,
  editBreakCount: true,
} as const;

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
      editNetMs: true,
      editBreakCount: true,
      editRevisionCount: true,
    },
  });

  if (!post) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // IDOR guard — the post must belong to one of this editor's students.
  if (!creatorUserIds.includes(post.userId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const now = new Date();

  // ─── PAUSE / RESUME — open/close a durable EditBreak (req D) ────────────────
  //
  // A break is a NEW additive concept: it NEVER changes editorState and NEVER
  // touches the footage state machine — a paused post STAYS IN_PROGRESS in the
  // EDITING phase, only its OPEN break marks it paused. The pure
  // `planBreakTransition` enforces "only an IN_PROGRESS row may pause/resume"
  // and collapses double-Pause / double-Resume to idempotent no-ops.
  if (action === "PAUSE" || action === "RESUME") {
    const openBreak = await prisma.editBreak.findFirst({
      where: { scheduledPostId: id, endedAt: null },
      select: { id: true },
    });

    const plan = planBreakTransition(
      { editorState: post.editorState, hasOpenBreak: openBreak !== null },
      action,
    );
    if (!plan.ok) {
      return NextResponse.json({ error: plan.message }, { status: plan.status });
    }

    if (!plan.idempotent && plan.op === "OPEN") {
      // Open a new break. The partial-unique index (endedAt IS NULL) rejects a
      // concurrent second Pause on the same post — treat that race as an
      // idempotent success (the post is already paused).
      try {
        await prisma.editBreak.create({
          data: {
            scheduledPostId: id,
            editorUserId: userId,
            editRevisionCount: post.editRevisionCount,
            startedAt: now,
          },
        });
      } catch (err) {
        if (
          !(err instanceof Prisma.PrismaClientKnownRequestError) ||
          err.code !== "P2002"
        ) {
          throw err;
        }
      }
    } else if (!plan.idempotent && plan.op === "CLOSE") {
      // Close the open break. updateMany is a no-op if the break was already
      // closed by a concurrent Resume/Finish (0 rows) — safe.
      await prisma.editBreak.updateMany({
        where: { scheduledPostId: id, endedAt: null },
        data: { endedAt: now },
      });
    }

    return respondReload(id);
  }

  // ─── START — no break math; keep the lean single compare-and-set path ──────
  if (action === "START") {
    const plan = planEditorTransition(
      { editorState: post.editorState, creativePhase: post.creativePhase },
      "START",
      { now, editorUserId: userId },
    );
    if (!plan.ok) {
      return NextResponse.json({ error: plan.message }, { status: plan.status });
    }
    if (plan.idempotent) return respondReload(id);

    await prisma.scheduledPost.updateMany({
      where: { id, editorState: post.editorState, creativePhase: post.creativePhase },
      data: plan.patch,
    });
    return respondReload(id);
  }

  // ─── FINISH — accumulate this session's NET time (net of breaks) ───────────
  //
  // The break-close + net accumulation + the EDITING→FEEDBACK flip must be
  // ATOMIC, so they run in one transaction. Guard FIRST (the ok/idempotent/
  // reject decision does NOT depend on breaks), then — only when we truly
  // transition — close any OPEN break (its [start, now] interval becomes a
  // counted break), sum the session's closed breaks, and compare-and-set.
  const guard = planEditorTransition(
    { editorState: post.editorState, creativePhase: post.creativePhase },
    "FINISH",
    { now, editorUserId: userId },
  );
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }
  if (guard.idempotent) return respondReload(id);

  await prisma.$transaction(async (tx) => {
    // Re-read the accumulation base inside the tx (authoritative under the row
    // lock the compare-and-set will take).
    const row = await tx.scheduledPost.findUnique({
      where: { id },
      select: {
        editorState: true,
        creativePhase: true,
        editStartedAt: true,
        editNetMs: true,
        editBreakCount: true,
      },
    });
    // Re-check the guard against the committed state — a concurrent FINISH may
    // have moved the row to DONE while we were deciding.
    if (!row || row.editorState !== "IN_PROGRESS" || row.creativePhase !== post.creativePhase) {
      return;
    }

    // Close any OPEN break so the paused interval counts against the net.
    await tx.editBreak.updateMany({
      where: { scheduledPostId: id, endedAt: null },
      data: { endedAt: now },
    });

    // Sum the CLOSED breaks that started within THIS session (this round).
    const closed = await tx.editBreak.findMany({
      where: {
        scheduledPostId: id,
        endedAt: { not: null },
        ...(row.editStartedAt ? { startedAt: { gte: row.editStartedAt } } : {}),
      },
      select: { startedAt: true, endedAt: true },
    });
    const { closedMs, closedCount } = summarizeSessionBreaks(
      closed,
      row.editStartedAt,
    );

    const plan = planEditorTransition(
      {
        editorState: row.editorState,
        creativePhase: row.creativePhase,
        editStartedAt: row.editStartedAt,
        editNetMs: row.editNetMs,
        editBreakCount: row.editBreakCount,
      },
      "FINISH",
      {
        now,
        editorUserId: userId,
        sessionBreakMs: closedMs,
        sessionBreakCount: closedCount,
      },
    );
    if (!plan.ok || plan.idempotent) return;

    // Compare-and-set: only lands while the row is STILL the exact state the
    // transition was planned from — a second concurrent FINISH writes nothing.
    await tx.scheduledPost.updateMany({
      where: { id, editorState: row.editorState, creativePhase: row.creativePhase },
      data: plan.patch,
    });
  });

  return respondReload(id);
}

/**
 * Re-read + return the AUTHORITATIVE current row after any transition (or an
 * idempotent no-op). Includes the currently-OPEN break so the client can render
 * the Pause/Resume affordance. MONEY-FREE: workflow state + timings only.
 */
async function respondReload(id: string) {
  const [current, openBreak] = await Promise.all([
    prisma.scheduledPost.findUnique({ where: { id }, select: CURRENT_SELECT }),
    prisma.editBreak.findFirst({
      where: { scheduledPostId: id, endedAt: null },
      select: { id: true, startedAt: true },
      orderBy: { startedAt: "asc" },
    }),
  ]);
  if (!current) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({
    ...current,
    openBreak: openBreak
      ? { id: openBreak.id, startedAt: openBreak.startedAt.toISOString() }
      : null,
  });
}
