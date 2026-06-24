/**
 * GET /api/community/member/todos
 *
 * The signed-in creator's personal to-dos across every community they belong to —
 * powers the creator-dashboard "to-dos" card and the community-page To-Dos tab.
 * Session-authed; returns { summaries: [] } when the creator has none.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getCreatorTodoSummariesForMember } from "@/lib/community/creator-todos";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const summaries = await getCreatorTodoSummariesForMember(userId!);
  return NextResponse.json({ summaries });
}
