/**
 * Member browse of a community org resource library.
 *
 * GET /api/community/[communityId]/resources?folderId=
 *
 * Students could not open Resources because the only library route
 * (/api/org/resources) is leader-gated. Lesson attachments still
 * worked; that is not a library they can open. This GET is membership
 * checked and read-only. No write verbs. No platform-editor bypass.
 * Leader mutations stay on /api/org/resources*.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { listFolderContents } from "@/lib/org/resources";

type Ctx = { params: Promise<{ communityId: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { communityId } = await ctx.params;
  const { error } = await requireCommunityMember(communityId);
  if (error) return error;

  const rawFolderId = new URL(req.url).searchParams.get("folderId");
  const folderId = rawFolderId && rawFolderId.length > 0 ? rawFolderId : null;
  const contents = await listFolderContents(communityId, folderId);
  if (!contents) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }
  return NextResponse.json(contents);
}
