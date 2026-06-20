/**
 * Update / delete a roadmap step (leader only).
 *  - PATCH  /api/community/roadmap/steps/[id]   → title/description/dueDayOffset/sortOrder
 *  - DELETE /api/community/roadmap/steps/[id]   → delete (cascades member progress)
 *
 * Ownership: the step's roadmap must belong to the acting community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { findOwnedStep } from "@/lib/community/roadmap";

const patchSchema = z
  .object({
    title: z.string().min(1).max(300).optional(),
    description: z.string().max(2000).nullable().optional(),
    dueDayOffset: z.number().int().min(0).max(3650).optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;

  if (!(await findOwnedStep(communityId!, id))) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // If the deadline moved, clear the reminder bookkeeping so the cron re-evaluates
  // due/overdue against the NEW date (completedAt is preserved).
  if (parsed.data.dueDayOffset !== undefined) {
    await prisma.roadmapStepProgress.updateMany({
      where: { stepId: id },
      data: { dueReminderSentAt: null, overdueSentAt: null },
    });
  }

  const step = await prisma.roadmapStep.update({ where: { id }, data: parsed.data });
  return NextResponse.json({ step });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;

  if (!(await findOwnedStep(communityId!, id))) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  await prisma.roadmapStep.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
