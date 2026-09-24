import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * GET /api/admin/edit-jobs — READ-ONLY admin view of the editing lane.
 *
 * Adapted from V2's marketplace job board. Main has no EditRequest table, no
 * credits and no marketplace: an "edit job" here is simply a `ScheduledPost`
 * that an in-house editor has, or has had, in hand. So this route reads the
 * columns that already exist on ScheduledPost (`creativePhase`, `editorState`,
 * `editedByUserId`, the edit timers) instead of a job table.
 *
 * READ ONLY BY DESIGN. There is no POST/PATCH/DELETE here and there must never
 * be one: every decision that moves a job already has an owner elsewhere
 * (lib/footage/workflow.ts, lib/editor/workflow.ts). This is a window, not a
 * second inbox — and nothing it does can become a publish gate.
 *
 * THE LANE. A row is in the editing lane when the creator has handed it to an
 * editor (`creativePhase === "EDITING"`) OR an editor has touched it at all
 * (`editorState !== "NOT_STARTED"`). The second arm is what keeps a delivered
 * row visible after FINISH moves it EDITING -> FEEDBACK.
 *
 * HOLD. Whether a row is still waiting on the editing round trip is NOT
 * restated here — `lib/posts/editor-hold.ts` is the single authority and this
 * route calls `editorHoldReason` on the row it already fetched.
 *
 * NOT INCLUDED: an escalation/flag count. `lib/editor/escalation.ts` and its
 * `escalations` relation do not exist on main yet; when they land, add
 * `_count: { select: { escalations: true } }` to the select and a column to
 * AdminEditJobQueue. Inventing a zero here would have been a lie.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  editorHoldReason,
  EDIT_HOLD_REQUEST_SELECT,
} from "@/lib/posts/editor-hold";
// Type-only (erased at build): the client component owns the view model, and
// route.ts may export NOTHING but its handlers — Next type-checks that.
import type { AdminEditJobDto } from "@/app/admin/components/AdminEditJobQueue";

/** Query-string status buckets -> the ScheduledPost columns that define them. */
const EDIT_JOB_STATUS_FILTERS = {
  /** Handed off, no editor has started it. */
  UNCLAIMED: { ...OUT_AT_EDITOR_WHERE, editorState: "NOT_STARTED" },
  /** An editor pressed "Start editing" and has not finished. */
  IN_PROGRESS: { editorState: "IN_PROGRESS" },
  /** The editor pressed "Finish". Acceptance is a separate question — see `held`. */
  DELIVERED: { editorState: "DONE" },
} as const;

type EditJobStatusFilter = keyof typeof EDIT_JOB_STATUS_FILTERS;

/**
 * Hard ceiling. The lane is small (a handful of posts per editor at a time),
 * so this is headroom rather than a real page size — but an unbounded
 * findMany on a table that only grows is how an admin page starts timing out.
 * `truncated` says so in the payload instead of the list lying about the size.
 */
const MAX_JOBS = 200;

/** Every row an editor has, or has had, in hand. */
const LANE_WHERE = {
  OR: [
    OUT_AT_EDITOR_WHERE,
    { editorState: { not: "NOT_STARTED" } },
  ],
};

/**
 * `Object.hasOwn`, not `in`: the value comes from the query string, and `in`
 * walks the prototype chain — `?status=constructor` would type-narrow to a
 * filter it is not.
 */
function isStatusFilter(value: string | null): value is EditJobStatusFilter {
  return value !== null && Object.hasOwn(EDIT_JOB_STATUS_FILTERS, value);
}

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:edit-jobs");
  if (error) return error;

  const raw = new URL(req.url).searchParams.get("status");
  const where = isStatusFilter(raw)
    ? { ...LANE_WHERE, ...EDIT_JOB_STATUS_FILTERS[raw] }
    : LANE_WHERE;

  const [total, posts] = await Promise.all([
    prisma.scheduledPost.count({ where }),
    prisma.scheduledPost.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: MAX_JOBS,
      select: {
        id: true,
        description: true,
        scheduledAt: true,
        createdAt: true,
        creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true,
        // Reason 3 of the hold. Without it this endpoint reported
        // `heldReason: null` for a row the worker refuses to publish.
        plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
        batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
        editorState: true,
        editedByUserId: true,
        editRevisionCount: true,
        editNetMs: true,
        editBreakCount: true,
        editStartedAt: true,
        editDoneAt: true,
        editorDeliveredAt: true,
        // editorHoldReason() reads exactly these three.
        videoId: true,
        editedVideoId: true,
        user: { select: { name: true, email: true } },
      },
    }),
  ]);

  // `editedByUserId` is a bare column, not a relation (see the schema comment
  // on the editor workflow block), so editor names need one extra lookup.
  const editorIds = [
    ...new Set(posts.map((p) => p.editedByUserId).filter((id): id is string => Boolean(id))),
  ];
  const editors = editorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: editorIds } },
        select: { id: true, name: true, email: true },
      })
    : [];
  const editorById = new Map(editors.map((e) => [e.id, e]));

  const jobs: AdminEditJobDto[] = posts.map((p) => {
    const editor = p.editedByUserId ? editorById.get(p.editedByUserId) : undefined;
    return {
      id: p.id,
      title: p.description.slice(0, 120),
      scheduledAt: p.scheduledAt.toISOString(),
      createdAt: p.createdAt.toISOString(),
      creativePhase: p.creativePhase,
      editorState: p.editorState,
      creator: p.user ? { name: p.user.name, email: p.user.email } : null,
      editor: editor ? { name: editor.name, email: editor.email } : null,
      revisionCount: p.editRevisionCount,
      editNetMs: p.editNetMs,
      breakCount: p.editBreakCount,
      editStartedAt: p.editStartedAt?.toISOString() ?? null,
      editDoneAt: p.editDoneAt?.toISOString() ?? null,
      deliveredAt: p.editorDeliveredAt?.toISOString() ?? null,
      heldReason: editorHoldReason(p),
    };
  });

  return NextResponse.json({ jobs, total, truncated: total > jobs.length });
}
