import { NextResponse } from "next/server";
import { subDays } from "date-fns";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorSelfPerformance } from "@/lib/editor/analytics";
import { getEditorEarningsTotalSince } from "@/lib/editor/earnings";
export async function GET(req: Request) {
  const { userId, creatorUserIds, hasOrgRelationship, error } = await requireEditor();
  if (error) return error;
  const period = new URL(req.url).searchParams.get("period") ?? "30d";
  const since = period === "7d" ? subDays(new Date(), 7) : period === "90d" ? subDays(new Date(), 90) : subDays(new Date(), 30);
  const [performance, earnedCentsForPeriod] = await Promise.all([
    getEditorSelfPerformance(userId, creatorUserIds, { since }),
    getEditorEarningsTotalSince(userId, since),
  ]);
  return NextResponse.json({ performance, period, hasOrgRelationship, earnedCentsForPeriod });
}