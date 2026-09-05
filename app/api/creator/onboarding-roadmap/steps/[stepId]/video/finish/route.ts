/**
 * The creator reached the END of a roadmap step's video.
 *  - POST /api/creator/onboarding-roadmap/steps/[stepId]/video/finish  body: {}
 *      → { finished: true, alreadyFinished, watchedAt }
 *
 * Owner, 2026-09-04: *"Make it mandatory for them to watch it. Don't make it so
 * it tracks how much of the video is watched. If it just reaches the end then
 * you can just complete the video."* So the gate is exactly "did the playhead
 * reach the end", judged by the SHARED `canFinishLesson` (2-second tolerance),
 * and the anti-skip is the SHARED `allowedMaxPosition` wall-clock rule the
 * progress route applies on every write.
 *
 * TWO write-once stamps, and both are needed:
 *   · `LessonProgress.watchedAt`                   — the lesson is finished.
 *   · `CreatorOnboardingStepProgress.videoWatchedAt` — THIS step's video gate is
 *     satisfied. Kept separate because a lesson can be attached to more than one
 *     step, and because the roadmap must not have to join through the course
 *     tables to answer "may this creator move on".
 *
 * ⛔ IT DOES NOT COMPLETE THE STEP. In SYSTEM mode the step still needs its live
 * predicate; in MANUAL mode it still needs the creator's own tick. Watching the
 * video only opens the door.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import { canFinishLesson } from "@/lib/community/courses";
import {
  CREATOR_STEP_VIDEO_REASONS,
  markStepVideoWatched,
  refuse,
  refuseImpersonatedWrite,
  resolveCreatorStepVideo,
} from "@/lib/creator/onboarding-step-video";

async function postHandler(
  req: Request,
  ctx: { params: Promise<{ stepId: string }> },
) {
  const { stepId } = await ctx.params;
  // `{ lessonId }` names which lesson on the step. Absent ⇒ the first one, the
  // only thing a step could carry before 2026-09-05. A malformed body is not an
  // error here: it simply names no lesson.
  const body = (await req.json().catch(() => null)) as { lessonId?: unknown } | null;
  const wanted = typeof body?.lessonId === "string" ? body.lessonId : null;
  const resolved = await resolveCreatorStepVideo(stepId, wanted);
  if (!resolved.ok) return resolved.response;
  const readOnly = refuseImpersonatedWrite(resolved.ctx);
  if (readOnly) return readOnly;
  const { userId, lessonId, lesson, progress, step } = resolved.ctx;

  const now = new Date();
  // Every lesson on this step that is finished ONCE this one is — see
  // `markStepVideoWatched`, which explains why the whole set is written.
  const watchedIds = [
    ...(step.videos ?? []).filter((v) => v.watchedAt !== null).map((v) => v.lessonId),
    lessonId,
  ];

  // Already finished — idempotent. Deliberately BEFORE the gate: a creator who
  // finished and then scrubbed back must never be re-gated out of a completion
  // they already earned. Still stamps the STEP, because the lesson may have
  // been finished through a different step (or before this feature shipped).
  if (progress.finished) {
    await markStepVideoWatched(userId, stepId, watchedIds, now);
    return NextResponse.json({ finished: true, alreadyFinished: true });
  }

  if (!canFinishLesson(lesson, progress)) {
    return refuse(
      409,
      CREATOR_STEP_VIDEO_REASONS.videoNotFinished,
      "Watch to the end of the video first.",
    );
  }

  await prisma.lessonProgress.upsert({
    where: { lessonId_userId: { lessonId, userId } },
    // No-op on update; the guarded write below is the one that sets watchedAt,
    // so two racing finishes produce one completion.
    update: {},
    create: {
      lessonId,
      userId,
      lastPositionSec: progress.lastPositionSec,
      maxPositionSec: progress.maxPositionSec,
      watchedAt: now,
    },
  });
  await prisma.lessonProgress.updateMany({
    where: { lessonId, userId, watchedAt: null },
    data: { watchedAt: now },
  });
  await markStepVideoWatched(userId, stepId, watchedIds, now);

  return NextResponse.json({
    finished: true,
    alreadyFinished: false,
    stepId: step.id,
    lessonId,
  });
}

export const POST = routeHandler(
  "creator/onboarding-roadmap/steps/[stepId]/video/finish POST",
  postHandler,
);
