/**
 * Member checks/unchecks a roadmap step.
 *  - POST /api/community/roadmap/steps/[id]/check   body: { completed: boolean }
 *
 * LESSON steps auto-complete when the member watches every linked lesson —
 * completion is DERIVED, and a manual toggle here always 409s.
 *
 * TODO/MODULE steps stay MANUALLY checkable (owner, 2026-07-25, #79) — but if
 * one links lessons, those lessons are a gating PREREQUISITE: the tick is
 * REFUSED (409) until every linked published lesson is finished. Finishing
 * the last one does NOT auto-complete the step — that's the crux of #79's
 * asymmetry; only the derived LESSON path above ever auto-completes.
 *
 * Membership + published checked via the step's community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getStepForMember, finishedLessonIdsFor } from "@/lib/community/roadmap";
import {
  recordRoadmapCompletion,
  RoadmapFieldValidationError,
} from "@/lib/community/roadmap-completion";
import { fieldResponsesArraySchema } from "@/lib/community/roadmap-step-fields";
import { routeHandler } from "@/lib/api/json-boundary";

const schema = z.object({
  completed: z.boolean(),
  // Only applied when completed:true (recordRoadmapCompletion ignores it on
  // an uncheck) — a step's answers travel together with the completion that
  // submits them, per the locked design (no separate "save draft" endpoint).
  fieldResponses: fieldResponsesArraySchema.optional(),
});

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const step = await getStepForMember(id);
  if (!step || !step.roadmap.published) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  // Auth BEFORE the roadmapEnabled lookup (fix round 1, finding 3): the org
  // lookup below is an extra DB round trip that only ever executes for a
  // found+published step — running it before membership was verified let an
  // unauthenticated/non-member caller with a valid stepId infer the org's
  // roadmapEnabled state via response timing (an extra query only fires when
  // the step exists+published), without ever proving they belong to the org.
  // requireCommunityMember must run first so a non-member gets the SAME
  // rejection regardless of the org's Features toggle.
  //
  // `allowPlatformEditor: true` (owner, editor roadmap): a no-op for every
  // customer org (see the option's doc comment) — admits an approved, active
  // Ripple editor to check off steps on THE PLATFORM ORG's roadmap only.
  const { memberId, error } = await requireCommunityMember(step.roadmap.brandId, {
    allowPlatformEditor: true,
  });
  if (error) return error;

  // Roadmap MASTER toggle (Settings → Features): disabled ⇒ creators lose
  // access too, same 404 shape as an unpublished roadmap (no separate
  // "disabled" leak to a member who shouldn't even see the nav item).
  const org = await prisma.user.findUnique({
    where: { id: step.roadmap.brandId },
    select: { roadmapEnabled: true },
  });
  if (!org?.roadmapEnabled) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  // A LESSON step completes only when every lesson it requires has been marked
  // finished in the course tab — the member can't tick it here.
  //
  // EXCEPTION (D5 empty-set rule): a LESSON step whose linked-lesson set has
  // become EMPTY — because the leader unlinked everything, or the lessons were
  // deleted — has no derivable completion source at all. Refusing it here as
  // well would strand it as permanently incomplete for every member, so it falls
  // back to being manually checkable. "0 of 0" means "tick this yourself", never
  // "impossible forever".
  // `step.lessons` is already scoped to PUBLISHED courses by getStepForMember,
  // so a step whose only lessons live in a course the leader has since
  // unpublished counts as zero here and stays checkable rather than stranding.
  const isLessonStep = step.kind === "LESSON";
  if (isLessonStep && step.lessons.length > 0) {
    return NextResponse.json(
      {
        error: "Lesson steps complete when you finish every lesson they require.",
      },
      { status: 409 },
    );
  }

  // NEW (#79): a TODO/MODULE step may ALSO link lessons, but as a gating
  // PREREQUISITE rather than the completion mechanism above — the tick is
  // refused until every linked published lesson is finished, but (unlike the
  // LESSON branch) finishing the last one never completes the step for the
  // member; they still have to come back and tick it themselves.
  //
  // D5 empty-set rule inherits automatically here: `step.lessons` is already
  // scoped to PUBLISHED courses by getStepForMember, so a step whose linked
  // lessons are all in a since-unpublished course counts as zero and this
  // block is simply skipped — checkable, never stranded.
  if (!isLessonStep && step.lessons.length > 0) {
    const requiredIds = step.lessons.map((l) => l.lessonId);
    const finished = await finishedLessonIdsFor(memberId, requiredIds);
    const allFinished = requiredIds.every((lid) => finished.has(lid));
    if (!allFinished) {
      return NextResponse.json(
        { error: "Finish every linked lesson before you can check this off." },
        { status: 409 },
      );
    }
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  // Enforcement site 3 of 3 for "no RoadmapStepField on a LESSON step" (see the
  // rationale on RoadmapStep.fields in schema.prisma). A LESSON step's
  // completion is DERIVED, never SUBMITTED, so there is no submission moment
  // that could legitimately carry field values. Rejecting explicitly — rather
  // than silently dropping them — means a client that somehow attached fields to
  // a LESSON step finds out here instead of believing its answers were saved.
  if (isLessonStep && parsed.data.fieldResponses && parsed.data.fieldResponses.length > 0) {
    return NextResponse.json(
      { error: "Lesson steps can't have input fields" },
      { status: 400 },
    );
  }

  if (parsed.data.completed) {
    // Write-once completion + instant manager/client emails (shared service).
    // Cross-tenant / cross-step fieldIds and missing/invalid required fields
    // are both rejected atomically inside the transaction (gateFieldResponses),
    // so nothing is written on a 400 here.
    try {
      await recordRoadmapCompletion(id, memberId, undefined, parsed.data.fieldResponses ?? []);
    } catch (err) {
      if (err instanceof RoadmapFieldValidationError) {
        return NextResponse.json(
          { error: "Missing or invalid required fields", fieldErrors: err.fieldErrors },
          { status: 400 },
        );
      }
      throw err;
    }
  } else {
    // Uncheck — clear the completion only; no emails.
    await prisma.roadmapStepProgress.upsert({
      where: { stepId_userId: { stepId: id, userId: memberId } },
      update: { completedAt: null },
      create: { stepId: id, userId: memberId, completedAt: null },
    });
  }

  return NextResponse.json({ completed: parsed.data.completed });
}

export const POST = routeHandler("community/roadmap/steps/[id]/check POST", postHandler);
