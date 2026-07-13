/**
 * Record a member's watch progress on a lesson (member only).
 *  - POST /api/community/courses/lessons/[id]/progress
 *    body: { positionSec, completed? }
 *
 * Persists the watch position; marks the lesson watched (and auto-completes any
 * linked roadmap step) when `completed` is true OR position reaches >=90% of the
 * lesson duration. completedAt only ever transitions once, so the leader
 * completion notification (phase 3) fires exactly once.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getLessonForPlayback } from "@/lib/community/courses";
import { autoCompleteLessonStepsForMember } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const WATCHED_FRACTION = 0.9;

const schema = z.object({
  positionSec: z.number().int().min(0).max(86400),
  completed: z.boolean().optional(),
});

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const lesson = await getLessonForPlayback(id);
  if (!lesson || !lesson.module.course.published) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const { memberId, error } = await requireCommunityMember(lesson.module.course.brandId);
  if (error) return error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const { positionSec, completed } = parsed.data;

  const reachedThreshold =
    !!lesson.durationSec && positionSec >= lesson.durationSec * WATCHED_FRACTION;
  const isWatched = completed === true || reachedThreshold;

  const existing = await prisma.lessonProgress.findUnique({
    where: { lessonId_userId: { lessonId: id, userId: memberId } },
    select: { watchedAt: true },
  });

  await prisma.lessonProgress.upsert({
    where: { lessonId_userId: { lessonId: id, userId: memberId } },
    update: {
      lastPositionSec: positionSec,
      ...(isWatched && !existing?.watchedAt ? { watchedAt: new Date() } : {}),
    },
    create: {
      lessonId: id,
      userId: memberId,
      lastPositionSec: positionSec,
      watchedAt: isWatched ? new Date() : null,
    },
  });

  // First time it crosses "watched" → auto-complete any linked roadmap steps.
  let completedSteps: string[] = [];
  if (isWatched && !existing?.watchedAt) {
    completedSteps = await autoCompleteLessonStepsForMember(memberId, id);
  }

  return NextResponse.json({ watched: isWatched, completedSteps });
}

export const POST = withJsonErrorBoundary("community/courses/lessons/[id]/progress POST", postHandler);
