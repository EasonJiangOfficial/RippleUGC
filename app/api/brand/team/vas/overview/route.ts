import { NextRequest, NextResponse } from "next/server";
import { requireOrgManager } from "@/lib/community/auth";
import { getOrgVasOverview } from "@/lib/va/leader-overview";
import { parseWorkspacePeriod } from "@/lib/workspace/period";

export async function GET(req: NextRequest) {
  const { orgId, error } = await requireOrgManager();
  if (error) return error;

  const { since, period } = parseWorkspacePeriod(
    req.nextUrl.searchParams.get("period"),
  );

  const vas = await getOrgVasOverview(orgId!, { since });
  return NextResponse.json({ period, vas });
}
