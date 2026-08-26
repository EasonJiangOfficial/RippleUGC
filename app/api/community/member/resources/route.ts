/**
 * GET /api/community/member/resources?communityId=&folderId=
 *
 * Student library. Membership-checked. GET only — no create / rename /
 * delete / upload. Leaders keep /api/org/resources for writes.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { listFolderContents } from "@/lib/org/resources";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const communityId = url.searchParams.get("communityId");
  if (!communityId) {
    return NextResponse.json(
      { error: "communityId is required" },
      { status: 400 },
    );
  }

  const { memberId, error } = await requireCommunityMember(communityId, {
    block: "resources",
  });
  if (error) return error;

  const disabled = await refuseHiddenNavFeature(communityId, memberId!, "resources");
  if (disabled) return disabled;

  const rawFolderId = url.searchParams.get("folderId");
  const folderId = rawFolderId && rawFolderId.length > 0 ? rawFolderId : null;
  const contents = await listFolderContents(communityId, folderId);
  if (!contents) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }
  return NextResponse.json(contents);
}
