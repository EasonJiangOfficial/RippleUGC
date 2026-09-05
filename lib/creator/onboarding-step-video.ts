/**
 * THE CREATOR-SIDE HALF OF THE ROADMAP STEP VIDEO — one resolver, four routes.
 *
 * Owner, 2026-09-04, verbatim: *"im also making a video explaining the interface
 * for each onboarding step so make sure videos are attachable and that it looks
 * good ... Make it mandatory for them to watch it. Don't make it so it tracks
 * how much of the video is watched. If it just reaches the end then you can just
 * complete the video."* And: *"The video should be gated sequentially to make
 * sure that they can't watch ahead."*
 *
 * ═══ WHY THIS EXISTS AT ALL, GIVEN THE COURSE ROUTES ALREADY DO THIS ════════
 * The material an admin attaches to a roadmap step IS a `Lesson` in the platform
 * org's own course (see `ROADMAP_MATERIAL_COURSE_TITLE`), and every existing
 * playback route for a lesson sits behind `requireCommunityMember`. A creator on
 * /roadmap is NOT a member of the platform org, so all four of those routes 404
 * for them today — the material is reachable only through the roadmap payload,
 * which is a signed URL with no progress tracking and no finish gate.
 *
 * So the creator routes are a SECOND DOOR onto the SAME mechanism, never a
 * second mechanism. `allowedMaxPosition`, `canFinishLesson` and the write-once
 * `LessonProgress.watchedAt` are imported from `lib/community/courses.ts`
 * unchanged — there is one wall-clock anti-skip rule in this product, and it
 * must not fork. What differs is only WHO may open the door: membership of an
 * org, or being on this step of your own roadmap.
 *
 * ═══ THE ONE RULE THIS FILE OWNS ════════════════════════════════════════════
 * A step's video may be opened when the step is `current` (you are here) or
 * `done` (you may re-watch what you have already finished). A `locked` step is
 * refused — no signed URL, no progress write, no finish — and that refusal is
 * the whole "can't watch ahead" ruling. The roadmap payload enforces the same
 * rule by never signing a locked step's asset (`resolveCreatorStepMedia`), so
 * there is no URL to replay either.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import type {
  CreatorOnboardingRoadmap,
  CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";
import { getLessonProgressState, type LessonProgressState } from "@/lib/community/courses";
import { platformCourseOrgId } from "@/lib/editor/course-access";

/**
 * The machine-readable refusal codes these four routes return, beside a plain
 * English `error` sentence.
 *
 * They are CODES and not translated strings on purpose: this repo's i18n
 * catalogues cover the editor chrome and the landing page, and no API route in
 * the tree returns catalogue copy. The sibling this is modelled on —
 * `POST /api/community/courses/lessons/[id]/finish` — returns exactly this
 * shape (`{ error, code: "video_not_finished" }`), and matching it is what lets
 * a surface handle both without a second branch.
 */
export const CREATOR_STEP_VIDEO_REASONS = {
  /** No such step on THIS creator's roadmap (or an unknown id). */
  stepNotFound: "step_not_found",
  /** The step exists but no admin has attached a lesson to it. */
  noVideo: "no_video",
  /** A step above this one is unfinished. The "can't watch ahead" refusal. */
  stepLocked: "step_locked",
  /** The lesson id is stale, foreign, or holds no playable video. */
  videoUnavailable: "video_unavailable",
  /** Manual check-off attempted by a SYSTEM creator. */
  notManual: "not_manual",
  /** The step's required video has not been watched to the end yet. */
  videoNotFinished: "video_not_finished",
  /** A read-only "View as" session tried to write. */
  readOnly: "read_only",
} as const;

export type CreatorStepVideoReason =
  (typeof CREATOR_STEP_VIDEO_REASONS)[keyof typeof CREATOR_STEP_VIDEO_REASONS];

/** The refusal body every route in this family returns. One shape, one reader. */
export function refuse(
  status: number,
  code: CreatorStepVideoReason,
  error: string,
): NextResponse {
  return NextResponse.json({ error, code }, { status });
}

export interface CreatorStepVideoContext {
  readonly userId: string;
  readonly impersonating: boolean;
  readonly roadmap: CreatorOnboardingRoadmap;
  readonly step: CreatorOnboardingStep;
  readonly lessonId: string;
  /** The platform org that owns the roadmap material library. */
  readonly platformOrgId: string;
  readonly lesson: {
    readonly id: string;
    readonly videoPath: string | null;
    readonly videoRenditionPath: string | null;
    readonly pdfPath: string | null;
    readonly textContent: string | null;
    readonly durationSec: number | null;
    readonly hasOrgResources: boolean;
  };
  readonly progress: LessonProgressState;
  /** Is this step's video mandatory before the step may finish? */
  readonly required: boolean;
}

/**
 * Resolve "this creator, this step, this lesson" — or the refusal.
 *
 * ⚠️ THE ROADMAP IS THE AUTHORITY, NOT THE REQUEST. The step id arrives from the
 * URL, and everything decided about it (does it exist for this creator, what
 * lesson is attached, is it locked) is read off the roadmap the SERVER just
 * built for this user. Nothing about the gate can be steered by the caller.
 *
 * ⛳ A `done` STEP IS ALLOWED, DELIBERATELY. Owner: *"After that just collapse
 * the previous step so they can't see the video anymore and it is completed."*
 * That is a COLLAPSE, not a revocation — the row closes, and a creator who
 * re-opens a finished step is not being walled off material they have already
 * earned. The refusal is `locked`.
 *
 * ⛔ A `skipped` STEP IS NOT ON THIS CREATOR'S ROADMAP AT ALL. The sequence walk
 * gives a skipped step `state: "done"` so it cannot stall the walk — which, read
 * naively, made a plan-keyed step (`editing`, `credits`) playable by a LITE
 * creator the step does not apply to. The sibling `complete` route already
 * answered `step_not_found` for a skipped step, and these four routes must not
 * disagree with it about what exists: a step that does not apply is not found.
 */
export async function resolveCreatorStepVideo(
  stepId: string,
): Promise<{ ok: true; ctx: CreatorStepVideoContext } | { ok: false; response: NextResponse }> {
  const acting = await resolveActingUserId();
  if (acting.error) return { ok: false, response: acting.error };
  const userId = acting.actingUserId!;

  const roadmap = await getCreatorOnboardingRoadmap(userId);
  const step = roadmap.steps.find((s) => s.id === stepId);
  // `skipped` is the same 404 as "no such step", and deliberately so — see the
  // ⛔ note above. A step this creator's plan skips does not exist for them.
  if (!step || step.skipped) {
    return {
      ok: false,
      response: refuse(404, CREATOR_STEP_VIDEO_REASONS.stepNotFound, "Step not found."),
    };
  }

  // `state` is absent only on a hand-built step; absent reads as `current`,
  // the fail-open direction the whole roadmap module uses. A creator's roadmap
  // always carries one.
  if ((step.state ?? "current") === "locked") {
    return {
      ok: false,
      response: refuse(
        403,
        CREATOR_STEP_VIDEO_REASONS.stepLocked,
        "Finish the step above this one first.",
      ),
    };
  }

  const video = step.video ?? null;
  if (!video) {
    return {
      ok: false,
      response: refuse(404, CREATOR_STEP_VIDEO_REASONS.noVideo, "No video on this step."),
    };
  }

  // ─── THE TENANT BOUNDARY, RE-CHECKED HERE ─────────────────────────────────
  // The lesson id comes from the admin's stored overrides blob, which is also
  // reachable by a direct database edit. `resolveCreatorStepMedia` scopes the
  // same read to the platform org for the same reason: a community lesson id
  // pasted into that blob must not become playable by every creator.
  const platformOrgId = await platformCourseOrgId();
  if (!platformOrgId) {
    return {
      ok: false,
      response: refuse(
        404,
        CREATOR_STEP_VIDEO_REASONS.videoUnavailable,
        "No video on this step.",
      ),
    };
  }
  const lesson = await prisma.lesson.findFirst({
    where: { id: video.lessonId, module: { course: { brandId: platformOrgId } } },
    select: {
      id: true,
      videoPath: true,
      videoRenditionPath: true,
      pdfPath: true,
      textContent: true,
      durationSec: true,
      _count: { select: { orgResources: true } },
    },
  });
  if (!lesson) {
    return {
      ok: false,
      response: refuse(
        404,
        CREATOR_STEP_VIDEO_REASONS.videoUnavailable,
        "No video on this step.",
      ),
    };
  }

  const { _count, ...rest } = lesson;
  return {
    ok: true,
    ctx: {
      userId,
      impersonating: acting.impersonating,
      roadmap,
      step,
      lessonId: video.lessonId,
      platformOrgId,
      lesson: { ...rest, hasOrgResources: _count.orgResources > 0 },
      progress: await getLessonProgressState(video.lessonId, userId),
      required: video.required,
    },
  };
}

/**
 * A read-only "View as" leader may LOOK at a creator's roadmap (the GET routes
 * mirror `GET /api/creator/onboarding-roadmap`, which is impersonation-aware)
 * but may never write progress into their account.
 *
 * Middleware already blocks non-GET requests under impersonation. This is the
 * second lock on the same door, stated where the write happens, because the
 * failure it prevents — a leader's idle scrubbing marking a creator's video
 * watched — is silent and unattributable.
 */
export function refuseImpersonatedWrite(ctx: CreatorStepVideoContext): NextResponse | null {
  if (!ctx.impersonating) return null;
  return refuse(
    403,
    CREATOR_STEP_VIDEO_REASONS.readOnly,
    "View-as sessions are read only.",
  );
}

/**
 * Stamp `videoWatchedAt` on this creator's step, write-once.
 *
 * Guarded by `videoWatchedAt: null` rather than read-then-write so two racing
 * finishes produce one timestamp — the same shape the community finish route
 * uses for `LessonProgress.watchedAt`.
 */
export async function markStepVideoWatched(
  userId: string,
  stepId: string,
  at: Date,
): Promise<void> {
  await prisma.creatorOnboardingStepProgress.upsert({
    where: { userId_stepId: { userId, stepId } },
    // No-op on update; the guarded write below is what sets the stamp, so the
    // transition is atomic and can only happen once.
    update: {},
    create: { userId, stepId, videoWatchedAt: at },
  });
  await prisma.creatorOnboardingStepProgress.updateMany({
    where: { userId, stepId, videoWatchedAt: null },
    data: { videoWatchedAt: at },
  });
}
