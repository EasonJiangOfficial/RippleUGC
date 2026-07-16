/**
 * Member checks/unchecks a TODO roadmap step.
 *  - POST /api/community/roadmap/steps/[id]/check   body: { completed: boolean }
 *
 * Only TODO steps are manually toggleable — LESSON steps auto-complete when the
 * member watches the linked lesson (409 if a member tries to toggle one).
 * Membership + published checked via the step's community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getStepForMember } from "@/lib/community/roadmap";
import {
  recordRoadmapCompletion,
  RoadmapFieldValidationError,
} from "@/lib/community/roadmap-completion";
import { fieldResponsesArraySchema } from "@/lib/community/roadmap-step-fields";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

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
  const { memberId, error } = await requireCommunityMember(step.roadmap.brandId);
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

  if (step.kind === "LESSON") {
    return NextResponse.json(
      { error: "Lesson steps complete automatically when you watch the lesson." },
      { status: 409 },
    );
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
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

export const POST = withJsonErrorBoundary("community/roadmap/steps/[id]/check POST", postHandler);
