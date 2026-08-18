import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { canManageTeamInvites } from "@/lib/team/invite-link-http";
import { getOrgEditorDetail } from "@/lib/editor/leader-overview";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ editorId: string }> },
) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "editors");
  if (disabled) return disabled;
  if (!(await canManageTeamInvites(communityId!, userId!))) {
    return NextResponse.json({ error: "Owner or manager access required" }, { status: 403 });
  }

  const { editorId } = await params;
  const { since, period } = parseWorkspacePeriod(
    req.nextUrl.searchParams.get("period"),
  );

  const detail = await getOrgEditorDetail(communityId!, editorId, { since });
  if (!detail) {
    return NextResponse.json({ error: "Editor not found" }, { status: 404 });
  }

  return NextResponse.json({ period, ...detail });
}
