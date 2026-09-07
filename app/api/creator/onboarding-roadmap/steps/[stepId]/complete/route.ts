/**
 * A MANUAL creator ticks a roadmap step off by hand.
 *  - POST /api/creator/onboarding-roadmap/steps/[stepId]/complete  body: {}
 *      → { completed: true, alreadyCompleted }
 *
 * Owner, 2026-09-04: *"for v2 everyone should get the onboarding roadmap page,
 * people who are already onboarded too, but those people should be able to check
 * things off themselves instead of the system checking for them."*
 *
 * ═══ THREE REFUSALS, AND EACH ONE CLOSES A DIFFERENT HOLE ═══════════════════
 *   403 `not_manual`         — a SYSTEM creator. Their steps are LIVE
 *     PREDICATES, and a route that could tick one would be a self-service way to
 *     satisfy a `NAV_RULES` prerequisite: "connect an account" ticked without an
 *     account, and /finances opens. This refusal is what keeps manual check-off
 *     from becoming a hole in the gating, which is exactly the trap `skipped`
 *     and `optional` already carry warnings about.
 *   403 `step_locked`        — the step is not the one they are on. Sequential
 *     means sequential; ticking ahead is the same defect as watching ahead.
 *   409 `video_not_finished` — the step has a REQUIRED video they have not
 *     reached the end of. *"Make it mandatory for them to watch it."*
 *
 * ⛳ THE `publish` STEP IS TICKABLE, AND IT IS NOT AN EXCEPTION HERE. It is
 * `optional`, so the sequence walk gives it `current` as soon as everything
 * REQUIRED above it is done — which is precisely when it should be tickable.
 * The rule below is "the step is current", and it covers both cases with no
 * special case for optional steps.
 *
 * Write-once, guarded, so a double-click produces one timestamp.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import {
  CREATOR_STEP_VIDEO_REASONS,
  refuse,
} from "@/lib/creator/onboarding-step-video";

async function postHandler(
  _req: Request,
  ctx: { params: Promise<{ stepId: string }> },
) {
  const { stepId } = await ctx.params;
  const acting = await resolveActingUserId();
  if (acting.error) return acting.error;
  // A read-only "View as" leader must never tick a creator's step. Middleware
  // already blocks non-GET under impersonation; this states it where the write
  // is, because a silently-ticked step is unattributable.
  if (acting.impersonating) {
    return refuse(403, CREATOR_STEP_VIDEO_REASONS.readOnly, "View-as sessions are read only.");
  }
  const userId = acting.actingUserId!;

  const roadmap = await getCreatorOnboardingRoadmap(userId);
  if (roadmap.mode !== "MANUAL") {
    return refuse(
      403,
      CREATOR_STEP_VIDEO_REASONS.notManual,
      "This step completes on its own once you have done it.",
    );
  }

  const step = roadmap.steps.find((s) => s.id === stepId);
  if (!step || step.skipped) {
    return refuse(404, CREATOR_STEP_VIDEO_REASONS.stepNotFound, "Step not found.");
  }

  const state = step.state ?? "current";
  if (state === "done") {
    // Idempotent: already ticked (or already satisfied). No second stamp.
    return NextResponse.json({ completed: true, alreadyCompleted: true });
  }
  if (state === "locked") {
    return refuse(
      403,
      CREATOR_STEP_VIDEO_REASONS.stepLocked,
      "Finish the step above this one first.",
    );
  }

  // `canCheckOff` is the builder's own answer to all three conditions at once
  // (MANUAL, current, video satisfied). Re-derived here rather than trusted from
  // the client, and the two branches above have already reported the first two
  // conditions with their own codes — so reaching here with `canCheckOff` false
  // means, and can only mean, the video.
  if (step.canCheckOff !== true) {
    return refuse(
      409,
      CREATOR_STEP_VIDEO_REASONS.videoNotFinished,
      "Watch this step's video to the end first.",
    );
  }

  const now = new Date();
  await prisma.creatorOnboardingStepProgress.upsert({
    where: { userId_stepId: { userId, stepId } },
    // No-op on update; the guarded write below is what stamps it, so a
    // double-click can only ever produce one completion instant.
    update: {},
    create: { userId, stepId, manualCompletedAt: now },
  });
  await prisma.creatorOnboardingStepProgress.updateMany({
    where: { userId, stepId, manualCompletedAt: null },
    data: { manualCompletedAt: now },
  });

  return NextResponse.json({ completed: true, alreadyCompleted: false });
}

export const POST = routeHandler(
  "creator/onboarding-roadmap/steps/[stepId]/complete POST",
  postHandler,
);
