/**
 * Leader edit/delete for assigned weekly goals.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  updateAssignedWeeklyGoal,
  deleteAssignedWeeklyGoal,
  setWeeklyGoalCompletionForLeader,
} from "@/lib/community/weekly-goals";
import { requireCommunityLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { requireTodosAndWeeklyGoalsEnabled } from "@/lib/org/todos-weekly-goals-guard";
import { requireOrgMember } from "@/lib/org/member-ops-http";

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional().nullable(),
    weekStartDate: z.coerce.date().optional(),
    // Owner: "I should be able to change the completion status of all these
    // weekly goals ... on the team side, not only creator side." Written via
    // setWeeklyGoalCompletionForLeader below, never via updateAssignedWeeklyGoal.
    completed: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.title !== undefined ||
      d.description !== undefined ||
      d.weekStartDate !== undefined ||
      d.completed !== undefined,
    { message: "No changes provided" },
  );

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; goalId: string }> },
) {
  const { communityId, userId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, goalId } = await params;
  // Tenancy: [id] must be a CURRENT member of the caller's own community —
  // never checked here before, and `completed` is a WRITE a leader could
  // otherwise land against a member who has since left (see
  // lib/org/member-ops-http.ts requireOrgMember docblock).
  const denied = await requireOrgMember({ orgKind: "community", orgId: communityId!, memberId: id });
  if (denied) return denied;
  const disabled = await requireTodosAndWeeklyGoalsEnabled(communityId!);
  if (disabled) return disabled;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }

  let matched = false;
  if (parsed.data.title !== undefined || parsed.data.description !== undefined || parsed.data.weekStartDate !== undefined) {
    matched =
      (await updateAssignedWeeklyGoal(goalId, communityId!, id, {
        title: parsed.data.title,
        description: parsed.data.description?.trim() || null,
        weekStartDate: parsed.data.weekStartDate?.toISOString(),
      })) || matched;
  }
  if (parsed.data.completed !== undefined) {
    matched =
      (await setWeeklyGoalCompletionForLeader(goalId, communityId!, id, parsed.data.completed, userId!)) ||
      matched;
  }
  if (!matched) return NextResponse.json({ error: "Weekly goal not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary(
  "community/creators/[id]/weekly-goals/[goalId] PATCH",
  patchHandler,
);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; goalId: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, goalId } = await params;
  const disabled = await requireTodosAndWeeklyGoalsEnabled(communityId!);
  if (disabled) return disabled;

  if (!(await deleteAssignedWeeklyGoal(goalId, communityId!, id))) {
    return NextResponse.json({ error: "Weekly goal not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary(
  "community/creators/[id]/weekly-goals/[goalId] DELETE",
  deleteHandler,
);
