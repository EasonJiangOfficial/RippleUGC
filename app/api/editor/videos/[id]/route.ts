import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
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
import { acquireEditorClaimLock, countActiveClaims, EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";
// The editor's two clocks. START swaps the claim clock for a delivery clock;
// FINISH stops both. They ride along in the SAME compare-and-set the workflow
// patch already writes, so neither transition grew a query. A blown clock only
// raises an escalation (worker/edit-deadline-sweep.ts) — it is never a publish
// gate, and lib/posts/editor-hold.ts is untouched by it.
import { startDeadlinePatch, finishDeadlinePatch } from "@/lib/editor/deadlines";
import { planBreakTransition } from "@/lib/editor/breaks";
import {
  lockEditPostRow,
  EDIT_TRANSPORT_REFUSAL,
  closeAndSummarizeSessionBreaks,
} from "@/lib/editor/locked-post";
import { Prisma } from "@prisma/client";
import { notifyCreatorEditDelivered } from "@/lib/notification-service";
import { headObject } from "@/lib/storage";
import {
  clampDeliverySizeBytes,
  deliveryKindFromVideoMime,
} from "@/lib/editing/edit-deliveries";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  action: z.enum(["START", "FINISH", "PAUSE", "RESUME"]),
  /**
   * FINISH only — the cut the editor is delivering, as a `Video` id they
   * uploaded through the normal video uploader.
   *
   * Optional, because "Finish" without a file is still the transition it
   * always was (the file may be going over by Drive, as it does today). When
   * it IS present the delivery lands on `editedVideoId`, NEVER on `videoId`:
   * `videoId` is what the publish path posts and it holds the creator's own
   * footage. See the column comment in prisma/schema.prisma.
   */
  deliveredVideoId: z.string().min(1).optional(),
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
  editedVideoId: true,
  editorDeliveredAt: true,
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
  // Jobs-list Finish sends `{ action: "FINISH" }` with no file id. The board
  // can do the same after the editor already attached a cut through the tray.
  // If a confirmed VIDEO for this round exists, that file IS the delivery —
  // otherwise this stays the Drive path (phase flip, no cut).
  let deliveredVideoId = parsed.data.deliveredVideoId;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      creativePhase: true,
      editClaimDueAt: true, editDeliveryDueAt: true,
      plannedEditRequests: { select: { status: true } },
      publishTransport: true,
      editorState: true,
      editStartedAt: true,
      editDoneAt: true,
      editedByUserId: true,
      editNetMs: true,
      editBreakCount: true,
      editRevisionCount: true,
      description: true,
      script: true,
    },
  });

  if (!post) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // IDOR guard — the post must belong to one of this editor's students.
  if (!creatorUserIds.includes(post.userId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (post.publishTransport !== null) return NextResponse.json({ error: EDIT_TRANSPORT_REFUSAL }, { status: 409 });

  const now = new Date();

  // ─── PAUSE / RESUME — open/close a durable EditBreak (req D) ────────────────
  //
  // A break is a NEW additive concept: it NEVER changes editorState and NEVER
  // touches the footage state machine — a paused post STAYS IN_PROGRESS in the
  // EDITING phase, only its OPEN break marks it paused. The pure
  // `planBreakTransition` enforces "only an IN_PROGRESS row may pause/resume"
  // and collapses double-Pause / double-Resume to idempotent no-ops.
  //
  // F1 (post-#714 audit): the plan decision + break write run INSIDE a
  // transaction that first takes the post's write lock (`lockEditPostRow`). Every
  // terminal path (FINISH here, pool submit, Drive attach) locks the SAME row, so
  // a PAUSE/RESUME can never interleave with a concurrent FINISH's break-close +
  // state-flip. The authoritative editorState comes from the LOCKED re-read, not
  // the initial (pre-lock) select — a row a concurrent FINISH already moved to
  // DONE returns the existing 409 and writes NOTHING.
  if (action === "PAUSE" || action === "RESUME") {
    const outcome = await prisma.$transaction(async (tx) => {
      const locked = await lockEditPostRow(tx, id);
      if (!locked) return { status: 404 as const, message: "Not found" };
      if (locked.publishTransport !== null) return { status: 409 as const, message: EDIT_TRANSPORT_REFUSAL };

      const openBreak = await tx.editBreak.findFirst({
        where: { scheduledPostId: id, endedAt: null },
        select: { id: true },
      });

      const plan = planBreakTransition(
        { editorState: locked.editorState, hasOpenBreak: openBreak !== null },
        action,
      );
      if (!plan.ok) return { status: plan.status, message: plan.message };

      // S12: session ownership — only the editor who owns the ACTIVE session may
      // pause/resume it. Checked on the LOCK-HELD `editedByUserId` so it can't
      // race a concurrent FINISH. A null owner never reaches here (an unstarted
      // row is already rejected by planBreakTransition above), so this fires only
      // for a genuinely owned session driven by a DIFFERENT editor → 403, and it
      // sits BEFORE any break write so nothing is opened/closed on refusal.
      if (locked.editedByUserId != null && locked.editedByUserId !== userId) {
        return {
          status: 403 as const,
          message: "Another editor owns this session",
        };
      }

      if (!plan.idempotent && plan.op === "OPEN") {
        // Open a new break. The lock already serializes concurrent PAUSEs, but
        // keep the partial-unique-index (endedAt IS NULL) P2002 swallow as
        // defense-in-depth — a concurrent second Pause is an idempotent success
        // (the post is already paused).
        try {
          await tx.editBreak.create({
            data: {
              scheduledPostId: id,
              editorUserId: userId,
              editRevisionCount: locked.editRevisionCount,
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
        // Close the open break under the lock so it can never race a concurrent
        // FINISH's summarization. updateMany is a no-op if already closed (0 rows).
        await tx.editBreak.updateMany({
          where: { scheduledPostId: id, endedAt: null },
          data: { endedAt: now },
        });
      }

      return { status: 200 as const };
    });

    if (outcome.status !== 200) {
      return NextResponse.json(
        { error: outcome.message },
        { status: outcome.status },
      );
    }
    return respondReload(id);
  }

  // ─── START — serialize capacity across named and marketplace work ─────────
  if (action === "START") {
    const plan = planEditorTransition(
      post,
      "START",
      { now, editorUserId: userId },
    );
    if (!plan.ok) {
      return NextResponse.json({ error: plan.message }, { status: plan.status });
    }
    if (plan.idempotent) return respondReload(id);

    const outcome = await prisma.$transaction(async (tx) => {
      await acquireEditorClaimLock(tx, userId!);
      if (await countActiveClaims(userId!, tx, id) >= EDITOR_MAX_ACTIVE_CLAIMS) {
        return { status: 429 as const, message: `You can work on ${EDITOR_MAX_ACTIVE_CLAIMS} job at a time. Finish your active job before starting another.` };
      }
      const started = await tx.scheduledPost.updateMany({
        where: { id, publishTransport: null, editorState: post.editorState, creativePhase: post.creativePhase, AND: [OUT_AT_EDITOR_WHERE] },
        data: { ...plan.patch, ...startDeadlinePatch(now) },
      });
      return started.count === 0
        ? { status: 409 as const, message: "The post changed. Refresh before trying again." }
        : { status: 200 as const };
    });
    if (outcome.status !== 200) return NextResponse.json({ error: outcome.message }, { status: outcome.status });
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
    post,
    "FINISH",
    { now, editorUserId: userId },
  );
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }
  if (guard.idempotent) return respondReload(id);

  // ── The delivered cut, validated BEFORE the transaction ───────────────────
  //
  // Ownership, not just existence: the Video must be one THIS editor uploaded.
  // Without that check an editor could point a creator's post at any video id
  // they could guess, and the creator would be shown someone else's file as
  // "your editor's delivery". Cheap read, and a bad id fails with no write at
  // all rather than aborting a transaction that has already closed breaks.
  //
  // The storage columns come back with it, because the cut is ALSO filed as a
  // `PostEditDelivery` row below. `editedVideoId` is one column and the NEXT
  // round overwrites it, so without that row round 1's cut stops being
  // reachable the moment round 2 lands — and files 2..n of a round, attached
  // through /api/editor/posts/[id]/deliveries, would sit beside a cut that is
  // not in the same list as them.
  let deliveredVideo: {
    filename: string;
    mimeType: string;
    sizeBytes: bigint;
    storagePath: string;
  } | null = null;
  let deliveredHead: { contentLength: number | null } | null = null;
  if (deliveredVideoId === undefined) {
    const existing = await prisma.postEditDelivery.findFirst({
      where: {
        scheduledPostId: id,
        revisionNumber: post.editRevisionCount,
        deliveredByUserId: userId,
        uploadedAt: { not: null },
        videoId: { not: null },
        kind: "VIDEO",
      },
      orderBy: { sortOrder: "asc" },
      select: { videoId: true },
    });
    if (existing?.videoId) deliveredVideoId = existing.videoId;
  }
  if (deliveredVideoId !== undefined) {
    const delivered = await prisma.video.findUnique({
      where: { id: deliveredVideoId },
      select: {
        userId: true,
        filename: true,
        mimeType: true,
        sizeBytes: true,
        storagePath: true,
      },
    });
    if (!delivered) {
      return NextResponse.json(
        { error: "That video no longer exists." },
        { status: 404 },
      );
    }
    if (delivered.userId !== userId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    deliveredVideo = delivered;
    // Asked BEFORE the transaction: a HEAD request inside it would hold the
    // post's row lock across a network round trip. `/api/videos/presign`
    // creates the Video row before the bytes are PUT, so "the row exists" is
    // not "the object exists" — a miss leaves `uploadedAt` NULL and the
    // creator's listing filters the row out rather than showing a 404 link.
    // Null ONLY on a real 404; any other storage error throws and fails the
    // FINISH, which is right: a delivery nobody can download is not a delivery.
    deliveredHead = await headObject(delivered.storagePath);
  }

  const finishOutcome = await prisma.$transaction(async (tx) => {
    // F1: LOCK FIRST — take the post's write lock and re-read under it BEFORE
    // touching any break row. This closes the residual window where the old code
    // closed breaks before acquiring the lock: a PAUSE could insert between the
    // break-close and the compare-and-set, leaving an orphan break on a DONE row.
    const row = await lockEditPostRow(tx, id);
    if (row && row.publishTransport !== null) return { status: 409 as const, delivered: false };
    // Re-check the guard against the committed, lock-held state — a concurrent
    // FINISH may have moved the row to DONE while we were deciding.
    if (!row || row.editorState !== "IN_PROGRESS" || row.creativePhase !== post.creativePhase) {
      return { status: 200 as const, delivered: false };
    }

    // S12: session ownership — only the editor who owns the active session may
    // finish it (compared on the LOCK-HELD row so it can't race). A null owner is
    // unowned (allowed — the phase guard above already gated it); a DIFFERENT
    // owner is refused BEFORE any break-close or state flip → no write at all.
    if (row.editedByUserId != null && row.editedByUserId !== userId) {
      return { status: 403 as const, delivered: false };
    }

    // Close any OPEN break so the paused interval counts, then sum THIS session's
    // closed breaks — all under the lock, serialized against PAUSE/RESUME.
    const { closedMs, closedCount } = await closeAndSummarizeSessionBreaks(
      tx,
      id,
      row.editStartedAt,
      now,
    );

    const plan = planEditorTransition(
      {
        editorState: row.editorState,
        creativePhase: row.creativePhase,
        editClaimDueAt: row.editClaimDueAt, editDeliveryDueAt: row.editDeliveryDueAt,
        plannedEditRequests: row.plannedEditRequests,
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
    if (!plan.ok || plan.idempotent) return { status: 200 as const, delivered: false };

    // Compare-and-set: only lands while the row is STILL the exact state the
    // transition was planned from — a second concurrent FINISH writes nothing.
    await tx.scheduledPost.updateMany({
      where: { id, editorState: row.editorState, creativePhase: row.creativePhase },
      // The delivery rides the SAME compare-and-set as the state flip, so a
      // losing concurrent FINISH cannot attach a second cut over the winner's.
      data:
        deliveredVideoId === undefined
          ? { ...plan.patch, ...finishDeadlinePatch() }
          : {
              ...plan.patch,
              ...finishDeadlinePatch(),
              editedVideoId: deliveredVideoId,
              editorDeliveredAt: now,
            },
    });
    // The cut ALSO becomes a delivery row, on the round the locked post says
    // it is — so the round keeps its whole set of files and an earlier round's
    // cut survives the next `editedVideoId` overwrite. `createMany` with
    // `skipDuplicates` is not available without a unique index here, so a row
    // already filed for this exact (round, video) is looked up and skipped: a
    // FINISH that follows an explicit attach must not double the tray.
    if (deliveredVideoId !== undefined && deliveredVideo) {
      const alreadyFiled = await tx.postEditDelivery.findFirst({
        where: {
          scheduledPostId: id,
          revisionNumber: row.editRevisionCount,
          videoId: deliveredVideoId,
        },
        select: { id: true },
      });
      if (!alreadyFiled) {
        const last = await tx.postEditDelivery.aggregate({
          where: { scheduledPostId: id, revisionNumber: row.editRevisionCount },
          _max: { sortOrder: true },
        });
        await tx.postEditDelivery.create({
          data: {
            scheduledPostId: id,
            revisionNumber: row.editRevisionCount,
            deliveredByUserId: userId!,
            videoId: deliveredVideoId,
            kind: deliveryKindFromVideoMime(deliveredVideo.mimeType),
            storagePath: deliveredVideo.storagePath,
            filename: deliveredVideo.filename,
            contentType: deliveredVideo.mimeType,
            sizeBytes: clampDeliverySizeBytes(
              deliveredHead?.contentLength ?? deliveredVideo.sizeBytes,
            ),
            sortOrder: (last._max.sortOrder ?? -1) + 1,
            uploadedAt: deliveredHead ? now : null,
          },
        });
      }
    }

    // Only a transition that ACTUALLY wrote a cut is news for the creator. An
    // idempotent second FINISH, a lost race, and a Finish with no file all fall
    // through with `delivered: false` so nobody is told twice (or at all when
    // nothing arrived).
    return { status: 200 as const, delivered: deliveredVideoId !== undefined };
  });

  if (finishOutcome.status === 409) return NextResponse.json({ error: EDIT_TRANSPORT_REFUSAL }, { status: 409 });
  if (finishOutcome.status === 403) {
    return NextResponse.json(
      { error: "Another editor owns this session" },
      { status: 403 },
    );
  }

  // Tell the CREATOR their cut is back. Best-effort and money-free, exactly
  // like the creator -> editor notify on the hand-off side: a notification
  // failure must never fail the editor's Finish.
  if (finishOutcome.delivered) {
    void notifyCreatorEditDelivered({
      creatorUserId: post.userId,
      editorUserId: userId!,
      postId: id,
      videoLabel: (post.description?.trim() || post.script?.trim() || "") as string,
      revisionCount: post.editRevisionCount,
    }).catch((err) =>
      console.warn(`[editor] delivery notify failed for ${id}:`, err),
    );
  }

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
