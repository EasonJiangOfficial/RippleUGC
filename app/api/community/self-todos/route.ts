/**
 * Personal SELF-to-dos the signed-in creator owns.
 *  - GET  /api/community/self-todos   → all of the creator's own to-dos
 *  - POST /api/community/self-todos   → create one
 *
 * Session-authed; every row is scoped to the session user, so there is no IDOR
 * surface (a creator can only ever see/create their OWN). Distinct from the
 * leader-assigned CreatorTodo routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { getSelfTodosForCreator, createSelfTodo } from "@/lib/community/self-todos";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

// z.coerce.date() coerces null → the 1970 epoch (a valid Date), so a null/blank
// dueDate would silently become a 1970 "overdue" to-do. Map null/"" → undefined
// so the required dueDate fails validation instead.
const requiredDueDate = z.preprocess(
  (v) => (v === null || v === "" ? undefined : v),
  z.coerce.date(),
);

const createSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional().nullable(),
    startDate: z.coerce.date().optional().nullable(),
    dueDate: requiredDueDate,
  })
  .refine((d) => !d.startDate || d.startDate.getTime() <= d.dueDate.getTime(), {
    message: "Start date must be on or before the due date",
    path: ["startDate"],
  });

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const todos = await getSelfTodosForCreator(userId!);
  return NextResponse.json({ todos });
}

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const todo = await createSelfTodo(userId!, {
    title: parsed.data.title,
    description: parsed.data.description?.trim() || null,
    startDate: parsed.data.startDate ? parsed.data.startDate.toISOString() : null,
    dueDate: parsed.data.dueDate.toISOString(),
  });
  return NextResponse.json({ todo }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/self-todos POST", postHandler);
