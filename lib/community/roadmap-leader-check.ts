/**
 * Leader-side "check off for a member" — the leader-mutation twin of the
 * member's own POST /api/community/roadmap/steps/[id]/check
 * (app/api/community/roadmap/steps/[id]/check/route.ts). Owner: "on the team
 * side I should be able to check off items on my end for my creators aswell".
 *
 * AUTHORISATION (never `requireCommunityMember` — that resolves the SESSION
 * user's own member id, which is exactly wrong here): the calling ROUTE
 * resolves the acting org via its own leader-session guard
 * (`requireCommunityLeader` / `requireBrandSession` — the same seam every
 * other `creators/[id]/*` leader-mutation route in this family uses) and
 * passes `orgId` in as `scope.orgId`, NEVER from the request. `requireOrgMember`
 * (lib/org/member-ops-http.ts — reused verbatim, the same tenancy check the
 * to-dos/weekly-goals/info leader routes use) then 404s unless `[id]` is a
 * CURRENT member of THAT org, so a leader of org A can never touch a member of
 * org B even with a valid stepId: there is no BrandMembership row for
 * (A, thatMemberId) to find. The step itself must ALSO belong to this org's
 * roadmap (checked below), so a stepId borrowed from a different org's
 * roadmap 404s the same way.
 *
 * WRITE TARGET: `recordRoadmapCompletion` always writes progress for
 * `scope.memberId` (the target), never the caller — `actingUserId` is passed
 * through ONLY as `completedByUserId` attribution.
 *
 * A leader may only mark a step DONE (ponytail: no leader-UNCHECK path yet —
 * the member route's uncheck stays member-only; add a leader uncheck if the
 * product asks for it) and may NEVER override:
 *  - a LESSON step's derived completion — same 409 the member route gives.
 *    The gate exists so lesson completion stays genuine; a leader tick would
 *    make "finished the lesson" meaningless.
 *  - a TODO/MODULE step's linked-lesson PREREQUISITE (#79) — same reasoning,
 *    for the same gate, just reached through the other kind.
 *  - a step with unanswered REQUIRED fields — there is no leader-side field
 *    input (no UI collects it). If the member ALREADY answered them (stored
 *    on a prior visit), those stored values are forwarded so the leader can
 *    still complete the step; if any required field has never been answered,
 *    this REFUSES (409, via the same `RoadmapFieldValidationError` the member
 *    route maps, before this fix mis-mapped to a bare 400) rather than ever
 *    writing an empty completion.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getStepForMember, finishedLessonIdsFor } from "@/lib/community/roadmap";
import {
  recordRoadmapCompletion,
  RoadmapFieldValidationError,
} from "@/lib/community/roadmap-completion";
import { requireOrgMember, type MemberOpsScope } from "@/lib/org/member-ops-http";

export async function handleLeaderCompleteRoadmapStep(
  scope: MemberOpsScope,
  stepId: string,
  actingUserId: string,
): Promise<NextResponse> {
  // Tenancy: [id] must be a current member of the CALLER's own org. This is
  // what makes a cross-org stepId+memberId pair refuse — see module docblock.
  const denied = await requireOrgMember(scope);
  if (denied) return denied;

  const step = await getStepForMember(stepId);
  // Step-not-found, unpublished, AND wrong-org all collapse to the SAME 404
  // shape (never leaking which case it was) — the step must belong to the
  // SAME org the leader was just proven to lead.
  if (!step || !step.roadmap.published || step.roadmap.brandId !== scope.orgId) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  // Roadmap MASTER toggle (Settings → Features) — same 404 shape the member
  // route uses when it's off.
  const org = await prisma.user.findUnique({
    where: { id: scope.orgId },
    select: { roadmapEnabled: true },
  });
  if (!org?.roadmapEnabled) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  // LESSON steps derive completion from finished lessons — never a leader
  // tick — mirroring the member route's refusal exactly (D5 empty-set rule
  // inherited the same way: an empty `lessons` list stays checkable).
  const isLessonStep = step.kind === "LESSON";
  if (isLessonStep && step.lessons.length > 0) {
    return NextResponse.json(
      {
        error:
          "This step completes automatically once the member finishes every lesson it requires — a leader can't check it off directly.",
      },
      { status: 409 },
    );
  }

  // TODO/MODULE steps that link lessons (#79): same gating PREREQUISITE, not
  // overridable by a leader either.
  if (!isLessonStep && step.lessons.length > 0) {
    const requiredIds = step.lessons.map((l) => l.lessonId);
    const finished = await finishedLessonIdsFor(scope.memberId, requiredIds);
    const allFinished = requiredIds.every((lid) => finished.has(lid));
    if (!allFinished) {
      return NextResponse.json(
        { error: "The member hasn't finished every linked lesson yet." },
        { status: 409 },
      );
    }
  }

  // A leader never TYPES field answers — but if the member already answered
  // them on a prior visit, forward those STORED values so a step carrying
  // only optional or already-answered fields still completes. Fetched fresh
  // (never cached), mirroring the member's own resubmission behaviour
  // (MemberRoadmapView always resends every field's current value on
  // submit) — this is what makes the leader path a single source of truth
  // with the member path rather than a second, drifting one.
  //
  // Codex stop-gate finding: this used to always be `[]`, so ANY step with a
  // required field 400'd for a leader BY CONSTRUCTION — even one the member
  // had already answered, which the client's "hide the button" gate could
  // not see either (it only checks the CURRENT `field.value`, so an answered
  // required field rendered an actionable button guaranteed to fail).
  const fieldResponses =
    step.fields.length > 0
      ? await prisma.roadmapStepFieldResponse.findMany({
          where: { fieldId: { in: step.fields.map((f) => f.id) }, userId: scope.memberId },
          select: { fieldId: true, value: true },
        })
      : [];

  try {
    await recordRoadmapCompletion(stepId, scope.memberId, undefined, fieldResponses, actingUserId);
  } catch (err) {
    if (err instanceof RoadmapFieldValidationError) {
      // 409, not a bare 400: this is a STATE refusal in the same family as
      // the lesson gates above (a specific reason the UI can render), not a
      // malformed-request validation error.
      return NextResponse.json(
        {
          error:
            "This step needs info only the member can provide — a leader can't fill it in for them.",
          fieldErrors: err.fieldErrors,
        },
        { status: 409 },
      );
    }
    throw err;
  }

  return NextResponse.json({ completed: true });
}
