/**
 * POST /api/community/todos/[id]/check   body: { completed: boolean }
 *
 * The creator checks/unchecks one of THEIR OWN personal to-dos. Ownership is
 * enforced inside setCreatorTodoCompletion (the update only matches when the
 * to-do's creatorId === the session user), so a member can never toggle another
 * member's to-do. Session-authed.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { setCreatorTodoCompletion } from "@/lib/community/creator-todos";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z.object({ completed: z.boolean() });

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const ok = await setCreatorTodoCompletion(id, userId!, parsed.data.completed);
  if (!ok) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }
  return NextResponse.json({ completed: parsed.data.completed });
}

export const POST = withJsonErrorBoundary("community/todos/[id]/check POST", postHandler);
