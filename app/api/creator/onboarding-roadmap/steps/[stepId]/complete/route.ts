/** Creator self-checkoff. Task and video progress are guidance, never prerequisites. */
import { isCreatorCapable } from "@/lib/creator/capability";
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

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, isCreatorEnabled: true, isCoachingAccount: true },
  });
  if (!isCreatorCapable(user) || user?.isCoachingAccount) {
    return NextResponse.json({ error: "A creator account is required.", reason: "creator_required" }, { status: 403 });
  }
  const roadmap = await getCreatorOnboardingRoadmap(userId);

  const step = roadmap.steps.find((s) => s.id === stepId);
  if (!step || step.skipped) {
    return refuse(404, CREATOR_STEP_VIDEO_REASONS.stepNotFound, "Step not found.");
  }

  const state = step.state ?? "current";
  if (state === "done") {
    // Idempotent: already ticked (or already satisfied). No second stamp.
    return NextResponse.json({ completed: true, alreadyCompleted: true });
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
