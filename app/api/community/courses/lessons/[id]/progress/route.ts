/**
 * Record a member's PLAYHEAD position on a lesson (member only).
 *  - POST /api/community/courses/lessons/[id]/progress   body: { positionSec }
 *
 * This route no longer completes anything (owner 2026-07-24). Completion is an
 * EXPLICIT member action — see POST .../lessons/[id]/finish. All this does is
 * persist where the member is in the video, so playback resumes correctly and so
 * the server accumulates the evidence the finish gate needs.
 *
 * TWO positions are kept, and the distinction matters:
 *   - `lastPositionSec` is the resume point and MOVES BACKWARDS on a scrub-back.
 *     It is taken from the client verbatim — scrubbing is legitimate and this
 *     value gates nothing.
 *   - `maxPositionSec` is a MONOTONIC high-water mark and is the ONLY thing the
 *     video-end gate consults. Gating on the resume point would make the Finish
 *     button vanish the moment a member rewound to re-watch something.
 *
 * HOW FAR THE HIGH-WATER MARK IS TRUSTED — the important part. `positionSec` is
 * whatever the browser says, so the mark is NOT accepted at face value: it may
 * not advance faster than the SERVER's own clock allows (see
 * `allowedMaxPosition`). Without that, `{positionSec: 86400}` here followed by
 * one POST to the finish route would complete any video instantly, and the
 * finish route's "gate" would just be reading a number this same caller planted
 * one request earlier.
 *
 * What this buys, stated honestly: reaching the end of an N-second video takes at
 * least N / MAX_PLAYBACK_RATE seconds of real time. What it does NOT buy: proof
 * that anyone watched. A caller willing to wait that long and then ping can still
 * finish a video without playing it. The server sees timestamps, not eyeballs.
 * Closing that would take DRM-grade measures nobody asked for.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityMember } from "@/lib/community/member-access";
import { memberBlockForCourseKind, skipLessonVideoFinishGate, navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import {
  allowedMaxPosition,
  canFinishLesson,
  getLessonForPlayback,
  getLessonProgressState,
  lessonHasContent,
} from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";

const schema = z.object({
  positionSec: z.number().int().min(0).max(86400),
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

  // Course block off for this org's members → 404, same as a missing lesson
  // (owner, 2026-08-08; see lib/org/member-blocks.ts).
  const { memberId, error } = await requireCommunityMember(
    lesson.module.course.brandId,
    { block: memberBlockForCourseKind(lesson.module.course.kind) },
  );
  if (error) return error;

  // Org-wide MASTER gate — outranks the member block above.
  const disabled = await refuseHiddenNavFeature(
    lesson.module.course.brandId,
    memberId!,
    navFeatureKeyForCourseKind(lesson.module.course.kind),
  );
  if (disabled) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const { positionSec } = parsed.data;

  const now = new Date();
  const existing = await getLessonProgressState(id, memberId);

  // The high-water mark the SERVER is willing to believe on this write: never
  // below what is already stored (monotonic), never above what wall-clock time
  // since the last write could account for.
  const ceiling = allowedMaxPosition(existing, lesson.durationSec, now);
  const nextMax = Math.max(
    existing.maxPositionSec,
    Math.min(positionSec, Math.floor(ceiling)),
  );

  // Resume point: always the latest reported value, forwards or backwards.
  await prisma.lessonProgress.upsert({
    where: { lessonId_userId: { lessonId: id, userId: memberId } },
    update: { lastPositionSec: positionSec },
    create: {
      lessonId: id,
      userId: memberId,
      lastPositionSec: positionSec,
      maxPositionSec: nextMax,
      // NOT finished — completion only ever happens through the finish route.
      watchedAt: null,
    },
  });

  // High-water mark: a GUARDED update that can only ever RAISE it. Doing this as
  // a conditional write rather than a read-modify-write means two pings racing
  // out of order (or two tabs) can never regress the mark — and, because the
  // guard compares against the clamped value, neither can they stack two
  // allowances out of the same elapsed window.
  if (nextMax > existing.maxPositionSec) {
    await prisma.lessonProgress.updateMany({
      where: {
        lessonId: id,
        userId: memberId,
        maxPositionSec: { lt: nextMax },
      },
      data: { maxPositionSec: nextMax },
    });
  }

  return NextResponse.json({
    finished: existing.finished,
    lastPositionSec: positionSec,
    maxPositionSec: nextMax,
    // Lets the player reveal the Finish button at the exact moment the server
    // would accept it, instead of guessing client-side. Computed from the
    // CLAMPED mark, so a client that over-reports its position is told the truth
    // about how much it has actually banked.
    canFinish: skipLessonVideoFinishGate(lesson.module.course.kind)
      ? lessonHasContent(lesson)
      : canFinishLesson(lesson, {
          finished: existing.finished,
          lastPositionSec: positionSec,
          maxPositionSec: nextMax,
          updatedAt: now,
        }),
  });
}

export const POST = routeHandler("community/courses/lessons/[id]/progress POST", postHandler);
