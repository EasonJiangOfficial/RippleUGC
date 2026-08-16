/**
 * Leader-side check-off for a member's roadmap step — the twin of the
 * member's own POST /api/community/roadmap/steps/[id]/check.
 *
 * AUTHORISATION: the calling ROUTE resolves the acting org via its own
 * leader-session guard (`requireCommunityLeader` / `requireBrandSession`)
 * and passes `orgId` in as `scope.orgId`, NEVER from the request.
 * `requireOrgMember` then 404s unless `[id]` is a CURRENT member of THAT
 * org. The step must ALSO belong to this org's roadmap.
 *
 * TOGGLE: `completed: false` clears the progress row the same way the
 * member route does. `completed: true` funnels through
 * `recordRoadmapCompletion` so emails / write-once / 100% celebration stay
 * identical to a member tick.
 *
 * GATES THE MEMBER ROUTE KEEPS, THIS PATH SKIPS: a leader may mark ANY
 * published step done — including a LESSON step and a TODO/MODULE with
 * unfinished linked lessons or unanswered required fields. Product: do not
 * require the creator to do it themselves.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getStepForMember } from "@/lib/community/roadmap";
import { recordRoadmapCompletion } from "@/lib/community/roadmap-completion";
import { requireOrgMember, type MemberOpsScope } from "@/lib/org/member-ops-http";

const schema = z.object({ completed: z.boolean() });

export async function handleLeaderToggleRoadmapStep(
  req: NextRequest,
  scope: MemberOpsScope,
  stepId: string,
): Promise<NextResponse> {
  const denied = await requireOrgMember(scope);
  if (denied) return denied;

  const step = await getStepForMember(stepId);
  if (!step || !step.roadmap.published || step.roadmap.brandId !== scope.orgId) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  const org = await prisma.user.findUnique({
    where: { id: scope.orgId },
    select: { roadmapEnabled: true },
  });
  if (!org?.roadmapEnabled) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  if (parsed.data.completed) {
    await recordRoadmapCompletion(stepId, scope.memberId, undefined, [], null, {
      skipFieldGate: true,
    });
  } else {
    await prisma.roadmapStepProgress.upsert({
      where: { stepId_userId: { stepId, userId: scope.memberId } },
      update: { completedAt: null },
      create: { stepId, userId: scope.memberId, completedAt: null },
    });
  }

  return NextResponse.json({ completed: parsed.data.completed });
}
