/**
 * POST /api/tutorial/fake-post — Create a simulated scheduled post during the tutorial.
 *
 * Uses existing tutorial campaign, video, and connected accounts.
 * Returns a fake "success" response without touching any real APIs.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const TUTORIAL_PREFIX = "[Tutorial] ";

export async function POST(req: Request) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: { caption?: string; hashtags?: string; scheduledAt?: string } = {};
  try {
    body = await req.json();
  } catch {
    // Use defaults if no body provided
  }

  // Find the tutorial campaign
  const campaign = await prisma.campaign.findFirst({
    where: { userId: userId!, name: { startsWith: TUTORIAL_PREFIX } },
  });
  if (!campaign) {
    return NextResponse.json(
      { error: "No tutorial campaign found. Start the tutorial first." },
      { status: 400 }
    );
  }

  // Find a tutorial video to attach
  const video = await prisma.video.findFirst({
    where: { userId: userId!, filename: { startsWith: TUTORIAL_PREFIX } },
  });
  if (!video) {
    return NextResponse.json(
      { error: "No tutorial video found." },
      { status: 400 }
    );
  }

  // Find tutorial connected accounts
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: userId!, username: { startsWith: TUTORIAL_PREFIX } },
  });

  const scheduledAt = body.scheduledAt
    ? new Date(body.scheduledAt)
    : new Date(Date.now() + 3600000); // 1 hour from now

  const caption =
    body.caption ||
    `${TUTORIAL_PREFIX}My first scheduled post! Can't wait for this to go live 🔥`;
  const hashtags = body.hashtags || "#ugc #creator #myfirstpost";

  // Create the fake scheduled post
  const post = await prisma.scheduledPost.create({
    data: {
      userId: userId!,
      campaignId: campaign.id,
      videoId: video.id,
      description: caption.startsWith(TUTORIAL_PREFIX)
        ? caption
        : `${TUTORIAL_PREFIX}${caption}`,
      hashtags,
      scheduledAt,
      status: "SCHEDULED",
      targets: {
        create: accounts.map((acc) => ({
          connectedAccountId: acc.id,
          status: "SCHEDULED" as const,
        })),
      },
    },
    include: {
      targets: { include: { connectedAccount: true } },
    },
  });

  return NextResponse.json({
    success: true,
    post: {
      id: post.id,
      description: post.description,
      scheduledAt: post.scheduledAt,
      status: post.status,
      targetCount: post.targets.length,
    },
  });
}
