/**
 * One personal WEEKLY goal the signed-in creator owns.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { setWeeklyGoalCompletion, updateWeeklyGoal, deleteWeeklyGoal } from "@/lib/community/weekly-goals";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  weekStartDate: z.coerce.date().optional(),
  completed: z.boolean().optional(),
}).refine((d) => d.title !== undefined || d.description !== undefined || d.weekStartDate !== undefined || d.completed !== undefined, { message: "No changes provided" });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const { completed, title, description, weekStartDate } = parsed.data;
  let matched = false;
  try {
    if (title !== undefined || description !== undefined || weekStartDate !== undefined) {
      matched = (await updateWeeklyGoal(id, userId!, { title, description, weekStartDate: weekStartDate?.toISOString() })) || matched;
    }
    if (completed !== undefined) matched = (await setWeeklyGoalCompletion(id, userId!, completed)) || matched;
  } catch {
    return NextResponse.json({ error: "Invalid week" }, { status: 400 });
  }
  if (!matched) return NextResponse.json({ error: "Weekly goal not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;
  if (!(await deleteWeeklyGoal(id, userId!))) return NextResponse.json({ error: "Weekly goal not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
