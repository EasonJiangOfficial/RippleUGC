/**
 * Create a roadmap step (leader only).
 *  - POST /api/community/roadmap/steps
 *    body: { kind: "LESSON"|"TODO"|"MODULE", title, description?, dueDayOffset,
 *            lessonIds?, moduleId? }
 *
 * A LESSON step must reference AT LEAST ONE lesson owned by this community (the
 * owner asked, 2026-07-24, to be able to require several lessons on one step);
 * a MODULE step must reference a whole course module owned by this community; a
 * TODO step carries neither. Links are IDOR-guarded (must belong to the acting
 * org's own course) AND content-guarded (D8: an EMPTY lesson can't be linked —
 * it isn't member-visible, so the step could never be completed).
 *
 * Legacy `lessonId` (singular) is still accepted and normalised into a
 * one-element `lessonIds`, so a not-yet-updated builder keeps working.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { findLinkableLessons, findOwnedModule } from "@/lib/community/courses";
import {
  canonicalStartOffset,
  getOrCreateRoadmap,
  nextStepSortOrder,
  recomputeStepsForAllMembers,
} from "@/lib/community/roadmap";
import { roadmapStepFieldsArraySchema } from "@/lib/community/roadmap-step-fields";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z
  .object({
    kind: z.enum(["LESSON", "TODO", "MODULE"]),
    title: z.string().min(1).max(300),
    description: z.string().max(2000).optional(),
    // Week is the primary organizer (1-indexed). Day offsets are WITHIN the week
    // (0-indexed, 0–6 = day 1–7); dueDayOffset = the within-week deadline.
    // Max 1040 weeks (~20y) — comfortably above the highest week a legacy
    // absolute offset (≤3650 days) backfills to (week 522), so migrated steps
    // stay editable.
    week: z.number().int().min(1).max(1040).default(1),
    dueDayOffset: z.number().int().min(0).max(6),
    // Optional within-week START; omit (or equal to the end) for a single day.
    startDayOffset: z.number().int().min(0).max(6).optional(),
    // DEPRECATED single link — normalised into `lessonIds` below.
    lessonId: z.string().optional(),
    // The lessons a LESSON step requires. ALL of them must be finished before
    // the step completes. Capped to keep one step's checklist sane.
    lessonIds: z.array(z.string().min(1)).max(50).optional(),
    moduleId: z.string().optional(),
    // When true, completing this step notifies the whole community team.
    notifyTeamOnComplete: z.boolean().optional().default(false),
    // Typed input fields — TODO/MODULE steps only, never LESSON (refined below).
    fields: roadmapStepFieldsArraySchema.optional(),
  })
  .refine(
    (d) =>
      d.kind === "LESSON"
        ? (d.lessonIds && d.lessonIds.length > 0) || !!d.lessonId
        : true,
    { message: "A lesson step must reference at least one lesson" },
  )
  .refine((d) => (d.kind === "MODULE" ? !!d.moduleId : true), {
    message: "A module step must reference a module",
  })
  .refine(
    (d) => d.startDayOffset === undefined || d.startDayOffset <= d.dueDayOffset,
    { message: "Start day can't be after the due day" },
  )
  .refine((d) => !(d.kind === "LESSON" && d.fields && d.fields.length > 0), {
    message: "Lesson steps can't have input fields",
    path: ["fields"],
  })
  // Lesson links on a TODO/MODULE step used to be dropped silently here while
  // the PATCH route 400'd the identical input. Same input, same answer.
  .refine(
    (d) =>
      d.kind === "LESSON" ||
      !((d.lessonIds && d.lessonIds.length > 0) || d.lessonId),
    { message: "Only lesson steps can link lessons", path: ["lessonIds"] },
  );

async function postHandler(req: NextRequest) {
  const { orgId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const {
    kind,
    title,
    description,
    week,
    dueDayOffset,
    startDayOffset,
    lessonId,
    lessonIds,
    moduleId,
    notifyTeamOnComplete,
    fields,
  } = parsed.data;

  // Normalise the deprecated singular link into the list, de-duplicated while
  // preserving the leader's ordering (it becomes the checklist order).
  const requestedLessonIds = [
    ...new Set(lessonIds && lessonIds.length > 0 ? lessonIds : lessonId ? [lessonId] : []),
  ];

  // A LESSON step's lessons / a MODULE step's module must belong to THIS
  // community (IDOR guard — a leader can never attach another org's content);
  // a TODO links neither.
  if (kind === "LESSON") {
    // ONE query does both guards. A cross-tenant id and an empty lesson are
    // rejected identically, so this can't be used to probe which lesson ids
    // exist in another community.
    const linkable = await findLinkableLessons(orgId!, requestedLessonIds);
    if (linkable.length !== requestedLessonIds.length) {
      return NextResponse.json(
        {
          error:
            "Every linked lesson must belong to this community and have video, PDF or text content.",
        },
        { status: 404 },
      );
    }
  } else if (kind === "MODULE") {
    if (!(await findOwnedModule(orgId!, moduleId!))) {
      return NextResponse.json({ error: "Module not found" }, { status: 404 });
    }
  }

  const roadmap = await getOrCreateRoadmap(orgId!);
  const step = await prisma.roadmapStep.create({
    data: {
      roadmapId: roadmap.id,
      kind,
      title,
      description: description ?? null,
      week,
      dueDayOffset,
      // null for a single-day step (start absent or == end).
      startDayOffset: canonicalStartOffset(startDayOffset, dueDayOffset),
      // `lessonId` is DEPRECATED and deliberately never written — the join
      // table below is the only link the app reads. The column stays in the
      // schema purely so a rolled-back deployment still compiles its own reads.
      lessonId: null,
      moduleId: kind === "MODULE" ? moduleId! : null,
      notifyTeamOnComplete,
      sortOrder: await nextStepSortOrder(roadmap.id),
      // Created nested so the step and its required lessons land atomically —
      // a step that committed without its links would silently become a
      // manually-checkable zero-lesson step.
      ...(kind === "LESSON" && requestedLessonIds.length > 0
        ? {
            lessons: {
              create: requestedLessonIds.map((id, i) => ({ lessonId: id, sortOrder: i })),
            },
          }
        : {}),
      ...(fields && fields.length > 0
        ? {
            fields: {
              create: fields.map((f, i) => ({
                label: f.label,
                type: f.type,
                required: f.required,
                mapping: f.mapping,
                sortOrder: i,
              })),
            },
          }
        : {}),
    },
    include: {
      fields: { orderBy: { sortOrder: "asc" } },
      lessons: {
        orderBy: { sortOrder: "asc" },
        select: { lessonId: true, sortOrder: true },
      },
    },
  });

  // A brand-new step can be born ALREADY SATISFIED, and this is the normal
  // workflow rather than an edge case: members work through the published course
  // first, and the leader builds the roadmap around it afterwards. Without this
  // recompute the step shows "1 of 1" with completedAt null forever — pressing
  // Finish again returns early (the lesson is already finished), a manual tick
  // 409s, and a no-op PATCH reconciles nothing.
  if (kind === "LESSON" && requestedLessonIds.length > 0) {
    await recomputeStepsForAllMembers([step.id]);
  }

  return NextResponse.json({ step }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/roadmap/steps POST", postHandler);
