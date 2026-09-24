import { Prisma } from "@prisma/client";
/**
 * GET /api/admin/edit-jobs — READ-ONLY admin view of the editing lane.
 *
 * The named-editor workflow lives on ScheduledPost; public-pool work lives on
 * EditRequest, even when it links to a planner post. Read both sources.
 *
 * READ ONLY BY DESIGN. There is no POST/PATCH/DELETE here and there must never
 * be one: every decision that moves a job already has an owner elsewhere
 * (lib/footage/workflow.ts, lib/editor/workflow.ts). This is a window, not a
 * second inbox — and nothing it does can become a publish gate.
 *
 * THE LANE. A named post is in the lane while its editor clocks are set, for
 * a legacy EDITING handoff with no pool request, or after its editorState has
 * moved beyond NOT_STARTED. A pool delivery can stamp those same state fields;
 * the SQL below excludes only that exact delivery mirror.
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

const EDIT_JOB_STATUS_FILTERS = {
  UNCLAIMED: "AVAILABLE",
  IN_PROGRESS: "CLAIMED",
  DELIVERED: "DELIVERED",
} as const;

type EditJobStatusFilter = keyof typeof EDIT_JOB_STATUS_FILTERS;

/**
 * Hard ceiling. The lane is small (a handful of posts per editor at a time),
 * so this is headroom rather than a real page size — but an unbounded
 * findMany on a table that only grows is how an admin page starts timing out.
 * `truncated` says so in the payload instead of the list lying about the size.
 */
const MAX_JOBS = 200;

/** SQL mirror of OUT_AT_EDITOR_WHERE plus the touched-editor arm. */
const OUT_AT_EDITOR_SQL = Prisma.sql`(
  p."editClaimDueAt" IS NOT NULL OR p."editDeliveryDueAt" IS NOT NULL OR
  (p."creativePhase" = 'EDITING' AND p."batchEditRequestId" IS NULL AND NOT EXISTS (
    SELECT 1 FROM "EditRequest" linked WHERE linked."scheduledPostId" = p."id"
  ))
)`;
const LANE_SQL = Prisma.sql`(${OUT_AT_EDITOR_SQL} OR p."editorState" <> 'NOT_STARTED')`;

/** The pool delivery transaction stamps all three values onto its planner row. */
const NOT_POOL_DELIVERY_MIRROR_SQL = Prisma.sql`NOT (
  p."editorState" = 'DONE' AND p."editClaimDueAt" IS NULL AND
  p."editDeliveryDueAt" IS NULL AND p."editedByUserId" IS NOT NULL AND
  p."editDoneAt" IS NOT NULL AND p."editorDeliveredAt" IS NOT NULL AND
  EXISTS (
    SELECT 1 FROM "EditRequest" delivered
    WHERE (delivered."scheduledPostId" = p."id" OR delivered."id" = p."batchEditRequestId")
      AND delivered."status" = 'DELIVERED'
      AND delivered."editorUserId" = p."editedByUserId"
      AND delivered."deliveredAt" = p."editDoneAt"
      AND delivered."deliveredAt" = p."editorDeliveredAt"
  )
)`;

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
  const namedStatusSql = raw === "UNCLAIMED"
    ? Prisma.sql`(${OUT_AT_EDITOR_SQL} AND p."editorState" = 'NOT_STARTED')`
    : raw === "IN_PROGRESS"
      ? Prisma.sql`p."editorState" = 'IN_PROGRESS'`
      : raw === "DELIVERED"
        ? Prisma.sql`p."editorState" = 'DONE'`
        : LANE_SQL;
  const namedWhereSql = Prisma.sql`${namedStatusSql} AND ${NOT_POOL_DELIVERY_MIRROR_SQL}`;
  const requestWhere = isStatusFilter(raw)
    ? { status: ({ UNCLAIMED: "AVAILABLE", IN_PROGRESS: "CLAIMED", DELIVERED: "DELIVERED" } as const)[raw] }
    : {};

  const [namedCountRows, namedIdRows, requestTotal, requests] = await Promise.all([
    prisma.$queryRaw<{ total: bigint }[]>(Prisma.sql`
      SELECT COUNT(*) AS total FROM "ScheduledPost" p WHERE ${namedWhereSql}
    `),
    prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p."id" FROM "ScheduledPost" p WHERE ${namedWhereSql}
      ORDER BY p."createdAt" DESC, p."id" DESC LIMIT ${MAX_JOBS}
    `),
    prisma.editRequest.count({ where: requestWhere }),
    prisma.editRequest.findMany({
      where: requestWhere,
      orderBy: { createdAt: "desc" },
      take: MAX_JOBS,
      select: {
        id: true, title: true, status: true, createdAt: true, editorUserId: true,
        deliveredAt: true,
        scheduledPost: { select: {
          description: true, scheduledAt: true, videoId: true, editedVideoId: true,
          editorDeliveredAt: true, editedByUserId: true,
        } },
        creator: { select: { name: true, email: true } },
        editor: { select: { name: true, email: true } },
        _count: { select: { revisions: true } },
      },
    }),
  ]);

  const postIds = namedIdRows.map((r) => r.id);
  const posts = postIds.length ? await prisma.scheduledPost.findMany({
      where: { id: { in: postIds } },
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
    }) : [];
  const postsById = new Map(posts.map((p) => [p.id, p]));
  const namedPosts = postIds.flatMap((id) => {
    const post = postsById.get(id);
    return post ? [post] : [];
  });

  // `editedByUserId` is a bare column, not a relation (see the schema comment
  // on the editor workflow block), so editor names need one extra lookup.
  const editorIds = [
    ...new Set(namedPosts.map((p) => p.editedByUserId).filter((id): id is string => Boolean(id))),
  ];
  const editors = editorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: editorIds } },
        select: { id: true, name: true, email: true },
      })
    : [];
  const editorById = new Map(editors.map((e) => [e.id, e]));

  const postJobs: AdminEditJobDto[] = namedPosts.map((p) => {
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

  const requestJobs: AdminEditJobDto[] = requests.map((r) => ({
    id: r.id,
    title: r.title || r.scheduledPost?.description?.slice(0, 120) || "Untitled edit request",
    scheduledAt: r.scheduledPost?.scheduledAt.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    creativePhase: "PUBLIC_REQUEST",
    editorState: r.status,
    creator: r.creator ? { name: r.creator.name, email: r.creator.email } : null,
    editor: r.editor ? { name: r.editor.name, email: r.editor.email } : null,
    revisionCount: r._count.revisions,
    editNetMs: 0,
    breakCount: 0,
    editStartedAt: null,
    editDoneAt: null,
    deliveredAt: r.deliveredAt?.toISOString() ?? null,
    heldReason: !r.scheduledPost || r.status === "CANCELLED" ? null
      : r.status === "DELIVERED" && (
        r.scheduledPost.editorDeliveredAt?.getTime() !== r.deliveredAt?.getTime() ||
        r.scheduledPost.editedByUserId !== r.editorUserId
      ) ? null
      : editorHoldReason({
        videoId: r.scheduledPost.videoId,
        editedVideoId: r.scheduledPost.editedVideoId,
        plannedEditRequests: [{ id: r.id, status: r.status }],
      }),
  }));
  const jobs = [...postJobs, ...requestJobs]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_JOBS);
  const total = Number(namedCountRows[0]?.total ?? BigInt(0)) + requestTotal;
  return NextResponse.json({ jobs, total, truncated: total > jobs.length });
}
