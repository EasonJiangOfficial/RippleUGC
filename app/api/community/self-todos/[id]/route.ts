/**
 * One personal SELF-to-do the signed-in creator owns.
 *  - PATCH  /api/community/self-todos/[id]   → toggle complete and/or edit fields
 *  - DELETE /api/community/self-todos/[id]   → remove it
 *
 * Ownership is enforced inside every service call (the updateMany/deleteMany only
 * matches when the row's creatorId === the session user), so a member can never
 * touch another member's to-do. Session-authed.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import {
  setSelfTodoCompletion,
  updateSelfTodo,
  deleteSelfTodo,
} from "@/lib/community/self-todos";

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional().nullable(),
    startDate: z.coerce.date().optional().nullable(),
    dueDate: z.coerce.date().optional(),
    completed: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.title !== undefined ||
      d.description !== undefined ||
      d.startDate !== undefined ||
      d.dueDate !== undefined ||
      d.completed !== undefined,
    { message: "No changes provided" },
  )
  // Only enforceable when BOTH bounds are in the patch; the DB CHECK guards the
  // partial case (caught below as a 400).
  .refine(
    (d) =>
      d.startDate == null ||
      d.dueDate === undefined ||
      d.startDate.getTime() <= d.dueDate.getTime(),
    { message: "Start date must be on or before the due date", path: ["startDate"] },
  );

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const { completed, title, description, startDate, dueDate } = parsed.data;

  let matched = false;
  try {
    const hasFieldEdit =
      title !== undefined ||
      description !== undefined ||
      startDate !== undefined ||
      dueDate !== undefined;
    if (hasFieldEdit) {
      // Pass values through untouched: the service treats `undefined` as "leave
      // unchanged" and `null` as "clear", so we must NOT collapse undefined → null.
      matched =
        (await updateSelfTodo(id, userId!, {
          title,
          description,
          startDate: startDate === undefined ? undefined : startDate ? startDate.toISOString() : null,
          dueDate: dueDate ? dueDate.toISOString() : undefined,
        })) || matched;
    }
    if (completed !== undefined) {
      matched = (await setSelfTodoCompletion(id, userId!, completed)) || matched;
    }
  } catch {
    // DB CHECK (startDate <= dueDate) or other write constraint.
    return NextResponse.json({ error: "Invalid date range" }, { status: 400 });
  }

  if (!matched) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const ok = await deleteSelfTodo(id, userId!);
  if (!ok) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
