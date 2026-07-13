/**
 * Personal WEEKLY goals the signed-in creator owns.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { getPersonalWeeklyGoalsForCreator, createWeeklyGoal } from "@/lib/community/weekly-goals";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  weekStartDate: z.coerce.date().optional(),
});

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const goals = await getPersonalWeeklyGoalsForCreator(userId!);
  return NextResponse.json({ goals });
}

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const goal = await createWeeklyGoal(userId!, {
    title: parsed.data.title,
    description: parsed.data.description?.trim() || null,
    weekStartDate: parsed.data.weekStartDate?.toISOString(),
  });
  return NextResponse.json({ goal }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/weekly-goals POST", postHandler);
