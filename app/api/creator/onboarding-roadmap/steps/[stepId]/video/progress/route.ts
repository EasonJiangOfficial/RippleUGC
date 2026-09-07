/**
 * Record the creator's playhead on a roadmap step's video.
 *  - POST /api/creator/onboarding-roadmap/steps/[stepId]/video/progress
 *      body: { positionSec }  → { lastPositionSec, maxPositionSec, canFinish, finished }
 *
 * This route completes NOTHING. It persists where the creator is, and it
 * accumulates the evidence the finish route's gate reads.
 *
 * ⚠️ THE HIGH-WATER MARK IS NOT TAKEN AT FACE VALUE, and that is the entire
 * anti-skip mechanism. `positionSec` is whatever the browser says, so it is
 * clamped by `allowedMaxPosition` — the mark may not advance faster than the
 * SERVER's own clock allows. Without it, one `{positionSec: 86400}` followed by
 * one finish would complete any video instantly, and the gate would be reading a
 * number this same caller planted a request earlier.
 *
 * Stated honestly, exactly as the community sibling states it: reaching the end
 * of an N-second video takes at least N / MAX_PLAYBACK_RATE seconds of REAL
 * TIME. It does not prove anyone watched. The owner asked for "if it just
 * reaches the end then you can just complete the video", not for DRM.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import { allowedMaxPosition, canFinishLesson } from "@/lib/community/courses";
import {
  refuseImpersonatedWrite,
  resolveCreatorStepVideo,
} from "@/lib/creator/onboarding-step-video";

const schema = z.object({
  positionSec: z.number().int().min(0).max(86400),
  /** WHICH lesson on the step. Absent ⇒ the first one. See the play route. */
  lessonId: z.string().min(1).max(128).optional(),
});

async function postHandler(
  req: Request,
  ctx: { params: Promise<{ stepId: string }> },
) {
  const { stepId } = await ctx.params;
  // The body is parsed BEFORE the roadmap read, because it names which lesson
  // the roadmap is being asked about.
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const { positionSec } = parsed.data;

  const resolved = await resolveCreatorStepVideo(stepId, parsed.data.lessonId);
  if (!resolved.ok) return resolved.response;
  const readOnly = refuseImpersonatedWrite(resolved.ctx);
  if (readOnly) return readOnly;
  const { userId, lessonId, lesson, progress } = resolved.ctx;

  const now = new Date();
  // The mark the SERVER is willing to believe on this write: never below what
  // is stored (monotonic), never above what elapsed wall-clock can account for.
  const ceiling = allowedMaxPosition(progress, lesson.durationSec, now);
  const nextMax = Math.max(
    progress.maxPositionSec,
    Math.min(positionSec, Math.floor(ceiling)),
  );

  await prisma.lessonProgress.upsert({
    where: { lessonId_userId: { lessonId, userId } },
    // Resume point moves freely, forwards or backwards: scrubbing back is
    // legitimate and this value gates nothing.
    update: { lastPositionSec: positionSec },
    create: {
      lessonId,
      userId,
      lastPositionSec: positionSec,
      maxPositionSec: nextMax,
      // NOT finished — completion only ever happens through the finish route.
      watchedAt: null,
    },
  });
  // A GUARDED update that can only ever RAISE the mark, so two pings racing out
  // of order (or two tabs) can never regress it, and — because the guard
  // compares the CLAMPED value — cannot stack two allowances out of one window.
  if (nextMax > progress.maxPositionSec) {
    await prisma.lessonProgress.updateMany({
      where: { lessonId, userId, maxPositionSec: { lt: nextMax } },
      data: { maxPositionSec: nextMax },
    });
  }

  return NextResponse.json({
    finished: progress.finished,
    lastPositionSec: positionSec,
    maxPositionSec: nextMax,
    // Computed from the CLAMPED mark, so a client that over-reports is told the
    // truth about how much it has actually banked.
    canFinish: canFinishLesson(lesson, {
      finished: progress.finished,
      lastPositionSec: positionSec,
      maxPositionSec: nextMax,
      updatedAt: now,
    }),
  });
}

export const POST = routeHandler(
  "creator/onboarding-roadmap/steps/[stepId]/video/progress POST",
  postHandler,
);
