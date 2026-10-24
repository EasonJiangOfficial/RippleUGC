/**
 * GET /api/org/members/[creatorId]/posts/[postId]?orgKind=brand|community
 *   One member post for the coach slideout: metrics, the video's other
 *   platform copies, its views history, this org's feedback on it and whether
 *   the creator has a Discord channel. `postId` is the PlatformPost ROW id.
 *
 * Gate and payload: lib/org/post-detail.ts. 400 bad orgKind, 401 no session,
 * 403 not an OWNER/MANAGER of that org or creator not on its roster, 404 post
 * outside the org's account lens. Money-free and email-free.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  findPostInLens,
  loadPostDetail,
  requireOrgMemberGate,
} from "@/lib/org/post-detail";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; postId: string }> },
) {
  const { creatorId, postId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const post = await findPostInLens(gated.gate, creatorId, postId);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  return NextResponse.json(await loadPostDetail(gated.gate, creatorId, post));
}
