/**
 * Update / delete a roadmap step (leader only).
 *  - PATCH  /api/community/roadmap/steps/[id]   → title/description/dueDayOffset/sortOrder
 *  - DELETE /api/community/roadmap/steps/[id]   → delete (cascades member progress)
 *
 * Ownership: the step's roadmap must belong to the acting community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { findLinkableLessons, findOwnedModule } from "@/lib/community/courses";
import {
  canonicalStartOffset,
  findOwnedStep,
  recomputeStepsForAllMembers,
} from "@/lib/community/roadmap";
import { roadmapStepFieldsArraySchema } from "@/lib/community/roadmap-step-fields";
import {
  findOwnedOrgResourceIds,
  orgResourceIdsSchema,
  orgResourceLinksInclude,
  projectAttachedOrgResources,
} from "@/lib/org/resources";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const patchSchema = z
  .object({
    title: z.string().min(1).max(300).optional(),
    description: z.string().max(2000).nullable().optional(),
    // Week is the primary organizer; day offsets are WITHIN the week (0–6).
    week: z.number().int().min(1).max(1040).optional(),
    dueDayOffset: z.number().int().min(0).max(6).optional(),
    // null clears the window back to a single day; a number sets the start.
    startDayOffset: z.number().int().min(0).max(6).nullable().optional(),
    // NOTE: `sortOrder` is deliberately NOT accepted here. Ordering is owned
    // wholly by PUT /api/community/roadmap/steps/reorder, which rewrites every
    // row in one transaction. A per-item sortOrder write competing with that
    // endpoint is exactly how two steps end up sharing [week, sortOrder] and
    // rendering in an arbitrary order between reads.
    // Per-step "notify the whole team on completion" toggle.
    notifyTeamOnComplete: z.boolean().optional(),
    // Retarget (or clear, with null) the attached course module. Ownership-checked
    // below against the acting org (IDOR guard, same as the create route).
    moduleId: z.string().nullable().optional(),
    // FULL-REPLACE the lessons this step links. Same semantics as `fields`:
    // whatever is sent becomes the complete set, in this order. Meaning
    // depends on `kind` (#79): on a LESSON step these are the DERIVED
    // completion source, and an EMPTY array is rejected — a zero-lesson
    // LESSON step is only ever meant to arise from a lesson being DELETED,
    // never from a leader deliberately emptying it here. On TODO/MODULE
    // they're an OPTIONAL manual-completion prerequisite, so an empty array
    // there is legitimate — it means "unlink everything."
    lessonIds: z.array(z.string().min(1)).max(50).optional(),
    // Typed input fields — FULL-REPLACE semantics: present entries with an
    // `id` are updated, entries without an `id` are created, and any existing
    // field NOT present in this array is deleted (cascading its responses).
    // Rejected on a LESSON step (checked below, needs the step's stored kind).
    fields: roadmapStepFieldsArraySchema.optional(),
    // FULL-REPLACE Org Resources library attachments (informational).
    orgResourceIds: orgResourceIdsSchema.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. This is the only SERVER-side gate on
  // the leader roadmap API; the layout redirect is client-side and fails OPEN
  // on a read error. (Confined staff seats never reach here at all: roadmap
  // does not opt into `allowStaff` — see lib/org/staff-content-access.ts.)
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;
  const { id } = await params;

  // Ownership + current window in ONE read — needed to validate a partial range
  // edit (start-only or end-only) against the stored counterpart. `kind` is
  // needed to reject `fields` on a LESSON step (fields are only ever valid on
  // TODO/MODULE — a PATCH can't change `kind` itself, so the STORED kind is
  // authoritative here).
  const current = await prisma.roadmapStep.findFirst({
    where: { id, roadmap: { brandId: orgId! } },
    select: { id: true, kind: true, dueDayOffset: true, startDayOffset: true },
  });
  if (!current) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Enforcement site 2 of 3 for "no RoadmapStepField on a LESSON step" (see the
  // rationale on RoadmapStep.fields in schema.prisma). A LESSON step's
  // completion is DERIVED from its lessons' finish state, never submitted
  // through a form, so a field here could never be answered by anyone.
  if (parsed.data.fields && parsed.data.fields.length > 0 && current.kind === "LESSON") {
    return NextResponse.json(
      { error: "Lesson steps can't have input fields" },
      { status: 400 },
    );
  }

  // Lesson links (#79): allowed on any kind now. Only a LESSON step still
  // requires at least one — its lessons are the DERIVED completion source, and
  // a zero-lesson LESSON step must only ever arise from a lesson being
  // DELETED, never from a leader deliberately emptying it here via PATCH. An
  // empty array on TODO/MODULE is legitimate (it means "unlink everything" —
  // their lessons are an OPTIONAL prerequisite, not a required completion
  // source).
  //
  // The old lesson/module XOR ("a step links lessons or a module, not both")
  // is GONE on purpose: a MODULE step may now carry BOTH its module and its
  // own gating lessons at once (see the moduleId comment on RoadmapStep in
  // schema.prisma) — attaching a module below no longer wipes lesson links.
  if (
    parsed.data.lessonIds !== undefined &&
    current.kind === "LESSON" &&
    parsed.data.lessonIds.length === 0
  ) {
    return NextResponse.json(
      { error: "A lesson step must reference at least one lesson" },
      { status: 400 },
    );
  }

  // Resolve the EFFECTIVE window (the incoming value or the stored one) so a
  // start-only or end-only edit is validated against the real other end. This
  // read→validate→write isn't a single transaction, but (a) the builder UI always
  // sends BOTH ends in one PATCH, and (b) the `RoadmapStep_day_window_valid` DB
  // CHECK makes it impossible for any concurrent partial-edit race to PERSIST an
  // inverted window — the worst a race can do is a benign last-writer-wins on one
  // end. So the unguarded path is corruption-proof without a row lock.
  const effEnd = parsed.data.dueDayOffset ?? current.dueDayOffset;
  const effStart =
    parsed.data.startDayOffset !== undefined
      ? parsed.data.startDayOffset
      : current.startDayOffset;
  if (effStart != null && effStart > effEnd) {
    return NextResponse.json(
      { error: "Start day can't be after the due day" },
      { status: 400 },
    );
  }

  // A non-null moduleId retarget must belong to THIS community (IDOR guard).
  // null clears the link; undefined leaves it untouched.
  if (parsed.data.moduleId != null) {
    if (!(await findOwnedModule(orgId!, parsed.data.moduleId))) {
      return NextResponse.json({ error: "Module not found" }, { status: 404 });
    }
  }

  // `fields`, `lessonIds`, and `orgResourceIds` are relations, not scalar
  // columns — reconciled separately below (full-replace) and must never be
  // passed straight into the roadmapStep.update `data` object.
  const { fields, lessonIds, orgResourceIds, ...scalarPatch } = parsed.data;

  // Lesson links: IDOR + D8 content guard, and work out whether the required set
  // SHRINKS. Both happen BEFORE any write, so a rejection here means zero writes
  // anywhere in this PATCH — same all-or-nothing contract the fields reconcile
  // established.
  let lessonLinksToRemove: string[] = [];
  let requestedLessonIds: string[] = [];
  if (lessonIds !== undefined) {
    const requested = [...new Set(lessonIds)];
    requestedLessonIds = requested;
    const linkable = await findLinkableLessons(orgId!, requested);
    if (linkable.length !== requested.length) {
      return NextResponse.json(
        {
          error:
            "Every linked lesson must belong to this community and have video, PDF or text content.",
        },
        { status: 404 },
      );
    }
    const existingLinks = await prisma.roadmapStepLesson.findMany({
      where: { stepId: id },
      select: { lessonId: true },
    });
    lessonLinksToRemove = existingLinks
      .map((l) => l.lessonId)
      .filter((lid) => !requested.includes(lid));
  }

  let replaceOrgResourceLinks = false;
  let requestedOrgResourceIds: string[] = [];
  if (orgResourceIds !== undefined) {
    const requested = [...new Set(orgResourceIds)];
    requestedOrgResourceIds = requested;
    replaceOrgResourceLinks = true;
    const owned = await findOwnedOrgResourceIds(orgId!, requested);
    if (owned.length !== requested.length) {
      return NextResponse.json(
        { error: "Every attached resource must belong to this organization." },
        { status: 404 },
      );
    }
    // NOTE (2026-07-30, cross-model review B7 — same defect, twin file): the
    // removal used to be a client-side diff against a `roadmapStepOrgResource`
    // read taken HERE, outside the write transaction below. A join inserted
    // between that read and the commit is in neither the "existing" nor the
    // "requested" set, so a full replace silently kept an attachment the leader
    // never selected — and the fresh read at the end echoed it back as if they
    // had. It is now a `notIn` predicate the database evaluates inside the
    // transaction (see the deleteMany further down), so there is no snapshot
    // left to go stale, and one fewer round trip.
  }

  const data = {
    ...scalarPatch,
    // Attaching a module makes this a MODULE step (Codex). `moduleId: null`
    // (clear) leaves the kind untouched; the member view falls back to null
    // for an empty target.
    //
    // #79: this NO LONGER clears the step's lesson links. The old XOR ("a
    // step links lessons or a module, not both") is gone — a MODULE step may
    // carry BOTH its module and its own gating `lessons` (the manual-
    // completion prerequisite), so attaching/retargeting a module must leave
    // any existing lesson links untouched. Only an explicit `lessonIds: []`
    // in THIS SAME patch clears them (via `lessonLinksToRemove` below).
    // The deprecated `lessonId` scalar column was dropped (#71 PR 1/2) — there
    // is nothing left to null defensively here.
    ...(scalarPatch.moduleId != null ? { kind: "MODULE" as const } : {}),
  };
  // Recanonicalize the start whenever either end of the window moved — a single
  // day stores null, and moving the deadline can collapse a range to one day.
  if (
    parsed.data.startDayOffset !== undefined ||
    parsed.data.dueDayOffset !== undefined
  ) {
    data.startDayOffset = canonicalStartOffset(effStart, effEnd);
  }

  // FULL-REPLACE field reconcile by id, VALIDATED (including the IDOR check)
  // BEFORE any write below (fix round 1, verifier finding: a scalar update
  // must never commit ahead of a 400 on the fields payload — a PATCH carrying
  // both must be all-or-nothing). This block only READS
  // (roadmapStepField.findMany) and computes what to delete; it performs no
  // writes itself.
  let toDelete: string[] = [];
  if (fields !== undefined) {
    const existingFields = await prisma.roadmapStepField.findMany({
      where: { stepId: id },
      select: { id: true },
    });
    const existingIds = new Set(existingFields.map((f) => f.id));
    const incomingIds = new Set(fields.filter((f) => f.id).map((f) => f.id!));

    // IDOR: an incoming id not owned by THIS step (another step, possibly in
    // another org entirely) is rejected outright — never silently adopted.
    // This runs BEFORE the transaction below, so a 400 here means ZERO writes
    // anywhere in this PATCH — including the scalar step update.
    for (const f of fields) {
      if (f.id && !existingIds.has(f.id)) {
        return NextResponse.json({ error: "Field not found on this step" }, { status: 400 });
      }
    }

    toDelete = [...existingIds].filter((eid) => !incomingIds.has(eid));
  }

  // ALL validation (scalar schema, day-window, module IDOR, field IDOR) is
  // now complete — everything from here on WRITES, and it all lands in ONE
  // literal $transaction array so a mid-PATCH failure can never partially
  // apply: the scalar step update, the reminder-bookkeeping clear, and the
  // full field reconcile (delete + update + create) are all-or-nothing
  // together. The step update is always element 0.
  const stepUpdateOp = prisma.roadmapStep.update({ where: { id }, data });
  const results = await prisma.$transaction([
    stepUpdateOp,
    // If the deadline moved — the within-week day OR the week itself (both
    // change the absolute due date) — clear the reminder bookkeeping so the
    // cron re-evaluates due/overdue against the NEW date (completedAt is
    // preserved).
    ...(parsed.data.dueDayOffset !== undefined || parsed.data.week !== undefined
      ? [
          prisma.roadmapStepProgress.updateMany({
            where: { stepId: id },
            data: { dueReminderSentAt: null, overdueSentAt: null },
          }),
        ]
      : []),
    ...(toDelete.length > 0
      ? [prisma.roadmapStepField.deleteMany({ where: { id: { in: toDelete } } })]
      : []),
    ...(fields !== undefined
      ? fields.map((f, i) =>
          f.id
            ? prisma.roadmapStepField.update({
                where: { id: f.id },
                data: { label: f.label, type: f.type, required: f.required, mapping: f.mapping, sortOrder: i },
              })
            : prisma.roadmapStepField.create({
                data: {
                  stepId: id,
                  label: f.label,
                  type: f.type,
                  required: f.required,
                  mapping: f.mapping,
                  sortOrder: i,
                },
              }),
        )
      : []),
    // FULL-REPLACE the lesson links, in the SAME transaction as everything
    // else. Only fires when THIS patch actually sent `lessonIds` (computed
    // above); attaching/retargeting a module no longer implicitly wipes links.
    ...(lessonLinksToRemove.length > 0
      ? [
          prisma.roadmapStepLesson.deleteMany({
            where: { stepId: id, lessonId: { in: lessonLinksToRemove } },
          }),
        ]
      : []),
    // Upsert, not create: re-sending an already-linked lesson must RENUMBER it,
    // not collide with the [stepId, lessonId] unique index.
    ...requestedLessonIds.map((lessonId, i) =>
      prisma.roadmapStepLesson.upsert({
        where: { stepId_lessonId: { stepId: id, lessonId } },
        update: { sortOrder: i },
        create: { stepId: id, lessonId, sortOrder: i },
      }),
    ),
    ...(replaceOrgResourceLinks
      ? [
          prisma.roadmapStepOrgResource.deleteMany({
            where: {
              stepId: id,
              // Empty request ⇒ detach everything; spelled out rather than
              // relying on how `notIn: []` happens to compile.
              ...(requestedOrgResourceIds.length > 0
                ? { resourceId: { notIn: requestedOrgResourceIds } }
                : {}),
            },
          }),
        ]
      : []),
    ...requestedOrgResourceIds.map((resourceId, i) =>
      prisma.roadmapStepOrgResource.upsert({
        where: { stepId_resourceId: { stepId: id, resourceId } },
        update: { sortOrder: i },
        create: { stepId: id, resourceId, sortOrder: i },
      }),
    ),
  ]);
  const step = results[0] as Awaited<typeof stepUpdateOp>;

  // Recompute on ANY requirement change, in BOTH directions.
  //
  // Shrinking is the obvious case: members who had already finished everything
  // that REMAINS would be stranded, because their finish events fired in the
  // past and never retry. But GROWTH needs it too — the earlier "growing can
  // never complete anything" reasoning was wrong. It holds only when the added
  // lessons are unfinished; a leader adding a lesson the member finished weeks
  // ago (working through the already-published course) completes the step right
  // now, and skipping the recompute would leave it showing "2 of 2" with
  // completedAt null and no way for the member to fix it.
  //
  // Not kind-gated here (#79) — `recomputeStepsForAllMembers` stays hard-
  // scoped to `where: { kind: "LESSON" }` internally, so this call is simply a
  // no-op when `id` is a TODO/MODULE step: their completion is manual and must
  // NEVER be driven by finishing a linked lesson.
  if (lessonIds !== undefined) {
    await recomputeStepsForAllMembers([id]);
  }

  // Fresh read (post-commit — reads don't need to be inside the write
  // transaction) so the response reflects the reconciled field set, including
  // real ids for newly-created fields.
  const stepFields =
    fields !== undefined
      ? await prisma.roadmapStepField.findMany({
          where: { stepId: id },
          orderBy: { sortOrder: "asc" },
        })
      : undefined;
  const stepLessons =
    lessonIds !== undefined
      ? await prisma.roadmapStepLesson.findMany({
          where: { stepId: id },
          orderBy: { sortOrder: "asc" },
          select: { lessonId: true, sortOrder: true },
        })
      : undefined;
  const stepOrgResources =
    orgResourceIds !== undefined
      ? await projectAttachedOrgResources(
          await prisma.roadmapStepOrgResource.findMany({
            where: { stepId: id },
            ...orgResourceLinksInclude,
          }),
          { sign: false },
        )
      : undefined;

  return NextResponse.json({
    step: {
      ...step,
      ...(stepFields !== undefined ? { fields: stepFields } : {}),
      ...(stepLessons !== undefined ? { lessons: stepLessons } : {}),
      ...(stepOrgResources !== undefined ? { orgResources: stepOrgResources } : {}),
    },
  });
}

export const PATCH = withJsonErrorBoundary("community/roadmap/steps/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. This is the only SERVER-side gate on
  // the leader roadmap API; the layout redirect is client-side and fails OPEN
  // on a read error. (Confined staff seats never reach here at all: roadmap
  // does not opt into `allowStaff` — see lib/org/staff-content-access.ts.)
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;
  const { id } = await params;

  if (!(await findOwnedStep(orgId!, id))) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  await prisma.roadmapStep.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary("community/roadmap/steps/[id] DELETE", deleteHandler);
