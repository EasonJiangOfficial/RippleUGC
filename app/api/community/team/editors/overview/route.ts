import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { canManageTeamInvites } from "@/lib/team/invite-link-http";
import { getOrgEditorsOverview } from "@/lib/editor/leader-overview";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import { refuseHiddenStaffNav } from "@/lib/org/staff-nav-access";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "editors");
  if (disabled) return disabled;
  const hidden = await refuseHiddenStaffNav(communityId!, userId!, "editors");
  if (hidden) return hidden;
  if (!(await canManageTeamInvites(communityId!, userId!))) {
    return NextResponse.json({ error: "Owner or manager access required" }, { status: 403 });
  }

  const { since, period } = parseWorkspacePeriod(
    req.nextUrl.searchParams.get("period"),
  );

  const editors = await getOrgEditorsOverview(communityId!, { since });
  return NextResponse.json({ period, editors });
}
