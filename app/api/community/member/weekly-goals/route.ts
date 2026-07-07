/**
 * Assigned weekly goals for the signed-in creator (grouped by org).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getAssignedWeeklyGoalSummariesForMember } from "@/lib/community/weekly-goals";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const summaries = await getAssignedWeeklyGoalSummariesForMember(userId!);
  return NextResponse.json({ summaries });
}
