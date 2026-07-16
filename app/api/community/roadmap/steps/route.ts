/**
 * Create a roadmap step (leader only).
 *  - POST /api/community/roadmap/steps
 *    body: { kind: "LESSON"|"TODO"|"MODULE", title, description?, dueDayOffset,
 *            lessonId?, moduleId? }
 *
 * A LESSON step must reference a lesson owned by this community; a MODULE step
 * must reference a whole course module owned by this community; a TODO step
 * carries neither. The lesson/module link is IDOR-guarded (must belong to the
 * acting org's own course).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { findOwnedLesson, findOwnedModule } from "@/lib/community/courses";
import {
  canonicalStartOffset,
  getOrCreateRoadmap,
  nextStepSortOrder,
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
    lessonId: z.string().optional(),
    moduleId: z.string().optional(),
    // When true, completing this step notifies the whole community team.
    notifyTeamOnComplete: z.boolean().optional().default(false),
    // Typed input fields — TODO/MODULE steps only, never LESSON (refined below).
    fields: roadmapStepFieldsArraySchema.optional(),
  })
  .refine((d) => (d.kind === "LESSON" ? !!d.lessonId : true), {
    message: "A lesson step must reference a lesson",
  })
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
  });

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
    moduleId,
    notifyTeamOnComplete,
    fields,
  } = parsed.data;

  // A LESSON step's lesson / a MODULE step's module must belong to THIS community
  // (IDOR guard — a leader can never attach another org's content); a TODO links
  // neither.
  if (kind === "LESSON") {
    if (!(await findOwnedLesson(orgId!, lessonId!))) {
      return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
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
      lessonId: kind === "LESSON" ? lessonId! : null,
      moduleId: kind === "MODULE" ? moduleId! : null,
      notifyTeamOnComplete,
      sortOrder: await nextStepSortOrder(roadmap.id),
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
    include: { fields: { orderBy: { sortOrder: "asc" } } },
  });
  return NextResponse.json({ step }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/roadmap/steps POST", postHandler);
