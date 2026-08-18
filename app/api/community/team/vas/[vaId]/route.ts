import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { canManageTeamInvites } from "@/lib/team/invite-link-http";
import { getOrgVaDetail } from "@/lib/va/leader-overview";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ vaId: string }> },
) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "vas");
  if (disabled) return disabled;
  if (!(await canManageTeamInvites(communityId!, userId!))) {
    return NextResponse.json({ error: "Owner or manager access required" }, { status: 403 });
  }

  const { vaId } = await params;
  const { since, period } = parseWorkspacePeriod(
    req.nextUrl.searchParams.get("period"),
  );

  const detail = await getOrgVaDetail(communityId!, vaId, { since });
  if (!detail) {
    return NextResponse.json({ error: "VA not found" }, { status: 404 });
  }

  return NextResponse.json({ period, ...detail });
}
