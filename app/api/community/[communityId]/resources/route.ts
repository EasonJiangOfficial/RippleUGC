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
 *
 * ⚠️ TWO DOORS, ONE LIBRARY. /api/community/member/resources serves the SAME
 * `listFolderContents` tree — folder names plus a freshly signed S3 download
 * URL per file — and it carries BOTH visibility gates. This door carried
 * neither, so an org that switched the "Resources" member block OFF kept
 * answering here: the tab vanished and the library did not. That is the exact
 * defect already recorded on /api/community/member/recorded-calls. A gate that
 * belongs on one of these two doors belongs on both.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { listFolderContents } from "@/lib/org/resources";

type Ctx = { params: Promise<{ communityId: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { communityId } = await ctx.params;
  const { memberId, error } = await requireCommunityMember(communityId, {
    block: "resources",
  });
  if (error) return error;

  // Org-wide MASTER nav gate, keyed on "resources". Runs AFTER membership so a
  // non-member never learns the org's visibility config — the ordering rule in
  // lib/org/nav-feature-guard.ts. Mirrors app/api/community/member/resources.
  const disabled = await refuseHiddenNavFeature(
    communityId,
    memberId!,
    "resources",
  );
  if (disabled) return disabled;

  const rawFolderId = new URL(req.url).searchParams.get("folderId");
  const folderId = rawFolderId && rawFolderId.length > 0 ? rawFolderId : null;
  const contents = await listFolderContents(communityId, folderId);
  if (!contents) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }
  return NextResponse.json(contents);
}
