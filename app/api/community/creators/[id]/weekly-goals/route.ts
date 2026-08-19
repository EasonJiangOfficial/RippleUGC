/**
 * Leader-assigned weekly goals — community leader routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  getAssignedWeeklyGoalsForLeader,
  createAssignedWeeklyGoal,
} from "@/lib/community/weekly-goals";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { requireTodosAndWeeklyGoalsEnabled } from "@/lib/org/todos-weekly-goals-guard";

async function isMember(brandId: string, creatorId: string): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  weekStartDate: z.coerce.date().optional(),
});

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(communityId!, id))) {
    return NextResponse.json({ error: "Not a member of this community" }, { status: 404 });
  }
  const disabled = await requireTodosAndWeeklyGoalsEnabled(communityId!);
  if (disabled) return disabled;
  const goals = await getAssignedWeeklyGoalsForLeader(communityId!, id);
  return NextResponse.json({ goals });
}

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(communityId!, id))) {
    return NextResponse.json({ error: "Not a member of this community" }, { status: 404 });
  }
  const disabled = await requireTodosAndWeeklyGoalsEnabled(communityId!);
  if (disabled) return disabled;

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }

  const goal = await createAssignedWeeklyGoal(communityId!, id, {
    title: parsed.data.title,
    description: parsed.data.description?.trim() || null,
    weekStartDate: parsed.data.weekStartDate?.toISOString(),
  });
  return NextResponse.json({ goal }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/creators/[id]/weekly-goals POST", postHandler);
