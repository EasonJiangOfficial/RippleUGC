/**
 * Member marks a lesson FINISHED (member only).
 *  - POST /api/community/courses/lessons/[id]/finish   body: {} (none)
 *
 * The owner's rule, 2026-07-24: "the creator watches the video and only when
 * they get to the end does a finish button appear. The creator needs to hit that
 * and mark it as finished. If it's required on the roadmap then that finishes on
 * the roadmap. If the creator doesn't do that then it doesn't finish it on the
 * roadmap. For pdfs and text just have the finish button show up automatically."
 *
 * So completion is EXPLICIT — nothing auto-completes from watch progress any
 * more — and the rule is checked HERE rather than only by hiding a button.
 * `canFinishLesson` is the single shared implementation (D2: if the lesson has a
 * video at all, the video gate governs, whatever else the lesson also contains).
 *
 * WHAT THIS ROUTE DOES AND DOESN'T GUARANTEE. Read carefully before relying on
 * it. This route does NOT independently observe playback. It judges
 * `maxPositionSec`, which the sibling progress route wrote from a CLIENT-SUPPLIED
 * playhead. Checking the gate here therefore stops a client that simply calls
 * this endpoint early — but on its own it would NOT stop a client that first
 * POSTs a fabricated position to the progress route. What closes that is the
 * wall-clock constraint in `allowedMaxPosition`, which prevents the mark
 * advancing faster than the server's own clock.
 *
 * Net effect, stated plainly: finishing an N-second video requires at least
 * N / MAX_PLAYBACK_RATE seconds of REAL TIME to have passed. It does NOT require
 * anyone to have watched anything. A caller willing to wait can still finish
 * without playing the video. "Cannot be skipped instantly" is the honest claim;
 * "cannot be faked" is not.
 *
 * Write-once: `watchedAt` is set with a `watchedAt: null` guard, so two racing
 * finishes produce one completion event and one set of emails.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityMember } from "@/lib/community/member-access";
import { memberBlockForCourseKind, skipLessonVideoFinishGate, navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import {
  canFinishLesson,
  getLessonForPlayback,
  getLessonProgressState,
  lessonHasContent,
} from "@/lib/community/courses";
import { recomputeLessonStepsForMember } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const lesson = await getLessonForPlayback(id);
  // An EMPTY lesson is not member-visible (D8), so it is not finishable either —
  // same 404 as a missing/draft lesson, no separate signal.
  if (!lesson || !lesson.module.course.published || !lessonHasContent(lesson)) {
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

  const progress = await getLessonProgressState(id, memberId);

  // Already finished — idempotent no-op. Deliberately BEFORE the gate: a member
  // whose completion predates this feature (or who has since scrubbed back) must
  // never be re-gated out of a completion they already earned.
  if (progress.finished) {
    return NextResponse.json({ finished: true, alreadyFinished: true, completedSteps: [] });
  }

  const finishUnlocked = skipLessonVideoFinishGate(lesson.module.course.kind)
    ? lessonHasContent(lesson)
    : canFinishLesson(lesson, progress);
  if (!finishUnlocked) {
    return NextResponse.json(
      {
        error: "Watch to the end of the video before marking this lesson finished.",
        code: "video_not_finished",
        durationSec: lesson.durationSec,
        maxPositionSec: progress.maxPositionSec,
      },
      { status: 409 },
    );
  }

  const now = new Date();
  await prisma.lessonProgress.upsert({
    where: { lessonId_userId: { lessonId: id, userId: memberId } },
    // No-op on update; the guarded write below is what sets watchedAt, so the
    // transition is atomic and can only happen once.
    update: {},
    create: {
      lessonId: id,
      userId: memberId,
      lastPositionSec: progress.lastPositionSec,
      maxPositionSec: progress.maxPositionSec,
      watchedAt: now,
    },
  });
  await prisma.lessonProgress.updateMany({
    where: { lessonId: id, userId: memberId, watchedAt: null },
    data: { watchedAt: now },
  });

  // Roadmap steps requiring this lesson complete only when ALL of their lessons
  // are finished — recordRoadmapCompletion is write-once, so this is safe to run
  // unconditionally.
  const completedSteps = await recomputeLessonStepsForMember(memberId, id, now);

  return NextResponse.json({ finished: true, alreadyFinished: false, completedSteps });
}

export const POST = routeHandler(
  "community/courses/lessons/[id]/finish POST",
  postHandler,
);
