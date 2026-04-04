/**
 * GET /api/engagement/upcoming — Get posts scheduled in the next 24 hours
 * Used by the Chrome extension to set pre-post engagement alarms
 */
import { NextRequest, NextResponse } from "next/server";
import { requireExtensionAuth } from "@/lib/extension-auth";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireExtensionAuth(req);
    if (auth.error) return auth.error;

    const now = new Date();
    const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const posts = await prisma.scheduledPost.findMany({
      where: {
        userId: auth.userId,
        status: "SCHEDULED",
        scheduledAt: {
          gte: now,
          lte: in24h,
        },
      },
      select: {
        id: true,
        description: true,
        scheduledAt: true,
        targets: {
          select: {
            connectedAccount: {
              select: {
                platform: true,
                username: true,
              },
            },
          },
        },
      },
      orderBy: { scheduledAt: "asc" },
    });

    const result = posts.map((post) => ({
      id: post.id,
      description:
        post.description.length > 100
          ? post.description.slice(0, 100) + "..."
          : post.description,
      scheduledAt: post.scheduledAt.toISOString(),
      platforms: post.targets.map((t) => ({
        platform: t.connectedAccount.platform,
        username: t.connectedAccount.username,
      })),
    }));

    return NextResponse.json({ posts: result });
  } catch (err: unknown) {
    console.error("[engagement/upcoming] GET error:", err);
    return NextResponse.json(
      { error: "Failed to fetch upcoming posts" },
      { status: 500 }
    );
  }
}
