/**
 * Leader edit/delete for assigned weekly goals.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  updateAssignedWeeklyGoal,
  deleteAssignedWeeklyGoal,
} from "@/lib/community/weekly-goals";
import { requireCommunityLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { requireTodosAndWeeklyGoalsEnabled } from "@/lib/org/todos-weekly-goals-guard";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  weekStartDate: z.coerce.date().optional(),
}).refine((d) => d.title !== undefined || d.description !== undefined || d.weekStartDate !== undefined, { message: "No changes provided" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; goalId: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id, goalId } = await params;
  const disabled = await requireTodosAndWeeklyGoalsEnabled(communityId!);
  if (disabled) return disabled;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }

  const matched = await updateAssignedWeeklyGoal(goalId, communityId!, id, {
    title: parsed.data.title,
    description: parsed.data.description?.trim() || null,
    weekStartDate: parsed.data.weekStartDate?.toISOString(),
  });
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
