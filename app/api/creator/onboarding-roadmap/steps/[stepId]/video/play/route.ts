/**
 * Signed playback URL for a roadmap step's video (the acting CREATOR).
 *  - GET /api/creator/onboarding-roadmap/steps/[stepId]/video/play
 *      → { url, durationSec, lastPositionSec, maxPositionSec, finished, required }
 *
 * ⛔ A LOCKED STEP IS REFUSED 403, AND THAT IS THE POINT OF THE ROUTE. Owner,
 * 2026-09-04: *"The video should be gated sequentially to make sure that they
 * can't watch ahead."* The roadmap payload already declines to sign a locked
 * step's asset (`resolveCreatorStepMedia`), so this route is the only other way
 * a URL could be minted — and it asks the same question of the same roadmap.
 *
 * ⛳ WHY NOT THE COMMUNITY PLAY ROUTE. That one sits behind
 * `requireCommunityMember`, and a creator is not a member of the platform org
 * whose course holds this material — it 404s for every creator alive. See
 * `lib/creator/onboarding-step-video.ts` for the full "second door, same
 * mechanism" note.
 */
import { NextResponse } from "next/server";
import { routeHandler } from "@/lib/api/json-boundary";
import { createSignedDownloadUrl } from "@/lib/storage";
import { resolveLessonVideoPlayback } from "@/lib/community/lesson-transcode";
import { lessonUploadPrefix } from "@/lib/community/lesson-upload-limits";
import {
  CREATOR_STEP_VIDEO_REASONS,
  refuse,
  resolveCreatorStepVideo,
} from "@/lib/creator/onboarding-step-video";

async function getHandler(
  req: Request,
  ctx: { params: Promise<{ stepId: string }> },
) {
  const { stepId } = await ctx.params;
  // ⛳ `?lessonId=` NAMES WHICH LESSON ON THE STEP (2026-09-05). Absent ⇒ the
  // first one, which is what every caller meant while a step could only carry
  // one. The roadmap — not this parameter — decides whether it may be played:
  // a lesson whose predecessor is unfinished is refused 403 by the resolver.
  const lessonId = new URL(req.url).searchParams.get("lessonId");
  const resolved = await resolveCreatorStepVideo(stepId, lessonId);
  if (!resolved.ok) return resolved.response;
  const { lesson, progress, required, platformOrgId } = resolved.ctx;

  // Prefer the transcoded web rendition, fall back to the original — the
  // fallback is unconditional, exactly as in the community play route: a lesson
  // whose transcode is in flight, skipped, failed, or predates the feature has
  // no rendition, and playing a big file beats playing nothing.
  const path = resolveLessonVideoPlayback(lesson).path;
  if (!path) {
    return refuse(
      404,
      CREATOR_STEP_VIDEO_REASONS.videoUnavailable,
      "No video on this step.",
    );
  }

  // ─── Defence in depth: never sign a key outside this lesson's own prefix ──
  // Copied from the community play route deliberately, because the argument is
  // identical: this route signs whatever the row holds, and a single bad row —
  // from a restore, an import, or a future writer that forgets — would hand out
  // an object that is not this lesson's. The check is the PREFIX and not
  // `isLessonUploadPath`, because the transcoded rendition is a legitimate key
  // that does not match that predicate's `<uuid>.<ext>` shape but IS minted
  // under the same prefix.
  if (!path.startsWith(lessonUploadPrefix(platformOrgId, lesson.id))) {
    return refuse(
      404,
      CREATOR_STEP_VIDEO_REASONS.videoUnavailable,
      "No video on this step.",
    );
  }

  const url = await createSignedDownloadUrl(path);
  return NextResponse.json({
    url,
    durationSec: lesson.durationSec,
    // The resume point and the high-water mark, so the player can seek back to
    // where they were and the surface can reveal the finish affordance at the
    // same instant the server would accept it.
    lastPositionSec: progress.lastPositionSec,
    maxPositionSec: progress.maxPositionSec,
    finished: progress.finished,
    required,
    lessonId: lesson.id,
  });
}

export const GET = routeHandler(
  "creator/onboarding-roadmap/steps/[stepId]/video/play GET",
  getHandler,
);
