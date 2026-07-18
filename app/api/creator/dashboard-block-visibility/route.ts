/**
 * GET /api/creator/dashboard-block-visibility
 *
 * The signed-in creator's combined (org + self) visibility for the two
 * dashboard blocks — see lib/creator/dashboard-block-visibility.ts. Powers
 * components/creator/useDashboardBlockVisibility.ts, which
 * CreatorWorkspaceHub uses to skip both the render AND the data fetch for a
 * hidden block.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getDashboardBlockVisibility } from "@/lib/creator/dashboard-block-visibility";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const visibility = await getDashboardBlockVisibility(userId!);
  return NextResponse.json(visibility);
}
