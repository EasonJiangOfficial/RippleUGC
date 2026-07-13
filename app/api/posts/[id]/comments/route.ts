import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

const commentSchema = z.object({
  body: z.string().min(1).max(2000),
});

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { userId: true, campaignId: true, campaign: { select: { brandId: true } } },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Authorization: post owner, campaign owner, or brand team member
  const isPostOwner = post.userId === userId;
  const isBrandAuthorized = await checkBrandAccess(userId!, post.campaign?.brandId);
  if (!isPostOwner && !isBrandAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const comments = await prisma.postComment.findMany({
    where: { scheduledPostId: id },
    orderBy: { createdAt: "asc" },
    include: {
      author: {
        select: { id: true, name: true, email: true, image: true },
      },
    },
  });

  return NextResponse.json(comments);
}

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const body = await parseJsonBody(req);
  const parsed = commentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: {
      userId: true,
      campaignId: true,
      description: true,
      campaign: { select: { brandId: true, name: true } },
    },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const isPostOwner = post.userId === userId;
  const isBrandAuthorized = await checkBrandAccess(userId!, post.campaign?.brandId);
  if (!isPostOwner && !isBrandAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const comment = await prisma.postComment.create({
    data: {
      scheduledPostId: id,
      authorId: userId!,
      body: parsed.data.body,
    },
    include: {
      author: {
        select: { id: true, name: true, email: true, image: true },
      },
    },
  });

  // Notify the other party
  const commenterName = comment.author.name ?? comment.author.email ?? "Someone";
  const postPreview = (post.description ?? "").slice(0, 50);

  if (isPostOwner && post.campaign?.brandId) {
    // Creator commented -> notify brand
    createNotification({
      userId: post.campaign.brandId,
      type: "BRAND_COMMENT",
      title: `New comment from ${commenterName}`,
      body: `Commented on a post in "${post.campaign.name}": "${parsed.data.body.slice(0, 100)}"`,
      linkUrl: `/posts/${id}`,
    }).catch(() => {});
  } else if (!isPostOwner) {
    // Brand commented -> notify creator
    createNotification({
      userId: post.userId,
      type: "BRAND_COMMENT",
      title: `New comment from ${commenterName}`,
      body: `Commented on your post "${postPreview}...": "${parsed.data.body.slice(0, 100)}"`,
      linkUrl: `/posts/${id}`,
    }).catch(() => {});
  }

  return NextResponse.json(comment, { status: 201 });
}

export const POST = withJsonErrorBoundary("posts/[id]/comments POST", postHandler);

async function checkBrandAccess(
  userId: string,
  brandId: string | null | undefined
): Promise<boolean> {
  if (!brandId) return false;
  if (userId === brandId) return true;

  const membership = await prisma.brandTeamMember.findFirst({
    where: { brandId, userId },
  });
  return !!membership;
}
