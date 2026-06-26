/**
 * Create a roadmap step (leader only).
 *  - POST /api/community/roadmap/steps
 *    body: { kind: "LESSON"|"TODO", title, description?, dueDayOffset, lessonId? }
 *
 * A LESSON step must reference a lesson owned by this community; a TODO step
 * carries no lesson.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { findOwnedLesson } from "@/lib/community/courses";
import {
  canonicalStartOffset,
  getOrCreateRoadmap,
  nextStepSortOrder,
} from "@/lib/community/roadmap";

const schema = z
  .object({
    kind: z.enum(["LESSON", "TODO"]),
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
    // When true, completing this step notifies the whole community team.
    notifyTeamOnComplete: z.boolean().optional().default(false),
  })
  .refine((d) => (d.kind === "LESSON" ? !!d.lessonId : true), {
    message: "A lesson step must reference a lesson",
  })
  .refine(
    (d) => d.startDayOffset === undefined || d.startDayOffset <= d.dueDayOffset,
    { message: "Start day can't be after the due day" },
  );

export async function POST(req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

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
    notifyTeamOnComplete,
  } = parsed.data;

  // A LESSON step's lesson must belong to this community; a TODO never links one.
  if (kind === "LESSON") {
    if (!(await findOwnedLesson(communityId!, lessonId!))) {
      return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
    }
  }

  const roadmap = await getOrCreateRoadmap(communityId!);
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
      notifyTeamOnComplete,
      sortOrder: await nextStepSortOrder(roadmap.id),
    },
  });
  return NextResponse.json({ step }, { status: 201 });
}
