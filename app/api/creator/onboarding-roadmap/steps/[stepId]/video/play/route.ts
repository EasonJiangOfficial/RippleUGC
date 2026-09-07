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
  const { lesson, progress, required, platformOrgId, step } = resolved.ctx;
  // WHAT THIS STEP RECORDS, which is not always what the LESSON records.
  const stepVideo = (step.videos ?? []).find((v) => v.lessonId === lesson.id);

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
    // ⛳ THE STEP'S ANSWER, NOT THE LESSON'S (2026-09-05). This reported
    // `progress.finished`, which is `LessonProgress.watchedAt` — org-wide, and
    // deliberately not scoped to a step. The two disagree the moment an admin
    // MOVES a lesson between steps, which is exactly what this branch did to
    // `campaign-boosted-vs-normal` (campaign → credits), so it is the shipped
    // configuration and not a hypothetical.
    //
    // ⛔ AND THE DISAGREEMENT WAS A DEAD END, DRIVEN NOT REASONED. `finished`
    // is what `CreatorStepVideo` uses BOTH to draw the "Video watched" pill AND
    // to skip sending `finish`. So a creator who had watched the lesson on its
    // old step saw "Video watched" beside a NEXT lesson still padlocked with
    // "Finish the video above this one first." — and could never clear it,
    // because the one call that stamps the step is the one the pill suppressed.
    // Measured on onboarding-manual@ripple.local: `LessonProgress.watchedAt`
    // set, `CreatorOnboardingStepProgress.watchedLessonIds` empty, lesson 2
    // locked forever.
    //
    // The finish route was ALWAYS written for this case — its already-finished
    // branch stamps the step anyway, "because the lesson may have been finished
    // through a different step". The server could heal it; the client was told
    // not to ask. Reporting the step's own record is what lets it ask: the
    // creator watches to the end once, `finish` takes its idempotent branch,
    // and the step catches up. `lastPositionSec` still comes from the LESSON,
    // so nobody loses their place.
    finished: stepVideo?.watchedAt != null,
    required,
    lessonId: lesson.id,
  });
}

export const GET = routeHandler(
  "creator/onboarding-roadmap/steps/[stepId]/video/play GET",
  getHandler,
);
