/**
 * GET /api/brand/approval/[postId]/stream
 *
 * Streams a pending-approval post's video to the brand reviewing it.
 * Authorization: the authenticated user must be the brand owner or a team
 * member of the brand that owns the post's campaign, AND the post must be
 * in PENDING_APPROVAL state.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";

type Params = { params: Promise<{ postId: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { postId } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      status: true,
      campaign: { select: { brandId: true } },
      video: { select: { storagePath: true } },
    },
  });

  if (!post || !post.video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }
  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json({ error: "Not pending approval" }, { status: 404 });
  }
  const campaignBrandId = post.campaign?.brandId;
  if (!campaignBrandId) {
    return NextResponse.json({ error: "Not a brand campaign" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  const isBrandOwner = user?.role === "BRAND" && userId === campaignBrandId;
  if (!isBrandOwner) {
    const membership = await prisma.brandTeamMember.findFirst({
      where: { userId: userId!, brandId: campaignBrandId },
      select: { id: true },
    });
    if (!membership) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  try {
    const signedUrl = await createSignedDownloadUrl(post.video.storagePath, 600);
    return NextResponse.json({ url: signedUrl });
  } catch (err) {
    console.error("[brand/approval/stream] Failed to sign URL:", err);
    return NextResponse.json({ error: "Failed to stream video" }, { status: 502 });
  }
}
