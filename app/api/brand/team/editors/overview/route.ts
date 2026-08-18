import { NextRequest, NextResponse } from "next/server";
import { requireOrgManager } from "@/lib/community/auth";
import { getOrgEditorsOverview } from "@/lib/editor/leader-overview";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import { refuseHiddenStaffNav } from "@/lib/org/staff-nav-access";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET(req: NextRequest) {
  const { orgId, userId, error } = await requireOrgManager();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "editors");
  if (disabled) return disabled;
  const hidden = await refuseHiddenStaffNav(orgId!, userId!, "editors");
  if (hidden) return hidden;

  const { since, period } = parseWorkspacePeriod(
    req.nextUrl.searchParams.get("period"),
  );

  const editors = await getOrgEditorsOverview(orgId!, { since });
  return NextResponse.json({ period, editors });
}
