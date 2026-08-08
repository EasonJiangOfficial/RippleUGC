/**
 * Personal per-creator to-dos — BRAND leader edit/delete.
 *  - PATCH  /api/brand/creators/[id]/todos/[todoId]  → edit
 *  - DELETE /api/brand/creators/[id]/todos/[todoId]  → remove
 *
 * The exact mirror of /api/community/creators/[id]/todos/[todoId] with the
 * guard swapped to `requireBrandSession`. Every write is scoped to
 * (brandId = acting org, creatorId = [id]) so a leader can only touch to-dos
 * they assigned in their own org.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

// z.coerce.date() coerces null → the 1970 epoch; map null/"" → undefined so a
// null dueDate is rejected rather than silently moving the deadline to 1970.
const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional().nullable(),
    startDate: z.coerce.date().optional().nullable(),
    dueDate: z
      .preprocess((v) => (v === null || v === "" ? undefined : v), z.coerce.date())
      .optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; todoId: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id, todoId } = await params;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Load the existing row (ownership-scoped) so we can validate the merged window.
  const existing = await prisma.creatorTodo.findFirst({
    where: { id: todoId, brandId: brandId!, creatorId: id },
    select: { startDate: true, dueDate: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }

  const nextStart =
    parsed.data.startDate === undefined ? existing.startDate : parsed.data.startDate;
  const nextDue = parsed.data.dueDate ?? existing.dueDate;
  if (nextStart && nextStart.getTime() > nextDue.getTime()) {
    return NextResponse.json(
      { error: "Start date must be on or before the due date" },
      { status: 400 },
    );
  }

  // Moving the deadline re-opens the reminder bookkeeping so the member gets
  // due/overdue nudges for the NEW date (the worker keys reminders by dueDay, so
  // clearing these stamps + the new dueDay together re-fire cleanly).
  const dueDateChanged =
    parsed.data.dueDate !== undefined &&
    parsed.data.dueDate.getTime() !== existing.dueDate.getTime();

  await prisma.creatorTodo.update({
    where: { id: todoId },
    data: {
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.description !== undefined
        ? { description: parsed.data.description?.trim() || null }
        : {}),
      ...(parsed.data.startDate !== undefined ? { startDate: parsed.data.startDate } : {}),
      ...(parsed.data.dueDate !== undefined ? { dueDate: parsed.data.dueDate } : {}),
      ...(dueDateChanged ? { dueReminderSentAt: null, overdueSentAt: null } : {}),
    },
  });
  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary(
  "brand/creators/[id]/todos/[todoId] PATCH",
  patchHandler,
);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; todoId: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id, todoId } = await params;

  const res = await prisma.creatorTodo.deleteMany({
    where: { id: todoId, brandId: brandId!, creatorId: id },
  });
  if (res.count === 0) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary(
  "brand/creators/[id]/todos/[todoId] DELETE",
  deleteHandler,
);
