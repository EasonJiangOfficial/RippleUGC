/**
 * POST /api/unified-videos/[id]/link — manually link a PlatformPost to a group
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  platformPostId: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Parse + validate the body — bad input → 400, never an uncaught
  // ZodError (which would surface as a 500 with a stack trace).
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }
  const body = parsed.data;

  // Verify the unified video belongs to the user and load its current
  // links (we need their platforms to enforce the one-per-platform cap,
  // and their campaign to enforce the same-campaign rule).
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id },
    include: {
      links: {
        include: {
          platformPost: {
            select: {
              platform: true,
              connectedAccount: { select: { campaignId: true } },
            },
          },
        },
      },
    },
  });
  if (!uv || uv.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Verify the PlatformPost belongs to the user
  const platformPost = await prisma.platformPost.findUnique({
    where: { id: body.platformPostId },
    include: {
      connectedAccount: { select: { userId: true, campaignId: true } },
    },
  });
  if (!platformPost || platformPost.connectedAccount.userId !== userId) {
    return NextResponse.json(
      { error: "Platform post not found" },
      { status: 404 }
    );
  }

  // Same-campaign rule (cross-feature P0-2). Every automatic matcher
  // enforces that a UnifiedVideo only ever holds posts from the SAME
  // campaign — finances/route.ts resolves the whole group's campaign from
  // posts[0] and applies one campaign's pay rate to every member. The
  // manual link path must mirror this or it corrupts cross-campaign
  // earnings. A null campaignId never groups (matches link-scheduled.ts).
  const groupCampaignId =
    uv.links[0]?.platformPost.connectedAccount.campaignId ?? null;
  const incomingCampaignId = platformPost.connectedAccount.campaignId;
  if (uv.links.length > 0) {
    if (incomingCampaignId === null || groupCampaignId === null) {
      return NextResponse.json(
        {
          error:
            "Posts without a campaign can't be linked into a group — assign the account to a campaign first.",
        },
        { status: 409 },
      );
    }
    if (incomingCampaignId !== groupCampaignId) {
      return NextResponse.json(
        {
          error:
            "This post belongs to a different campaign than the group — a unified video can only hold posts from one campaign.",
        },
        { status: 409 },
      );
    }
  }

  // Check if already linked somewhere
  const existingLink = await prisma.unifiedVideoLink.findUnique({
    where: { platformPostId: body.platformPostId },
  });
  if (existingLink) {
    return NextResponse.json(
      { error: "This post is already linked to a group" },
      { status: 409 }
    );
  }

  // Honor manual-unmatch exclusions. A user who removed this post from the
  // group (or removed any current member against it) recorded a
  // MatchExclusion pair — re-adding it here must respect that, exactly as
  // the auto-matchers do. The pair is stored canonically sorted, so build
  // the same sorted key for every (incoming, member) combination.
  if (uv.links.length > 0) {
    const memberPostIds = uv.links.map((l) => l.platformPostId);
    const pairs = memberPostIds.map((memberId) => {
      const [a, b] =
        body.platformPostId < memberId
          ? [body.platformPostId, memberId]
          : [memberId, body.platformPostId];
      return { a, b };
    });
    const exclusion = await prisma.matchExclusion.findFirst({
      where: {
        userId: userId!,
        OR: pairs.map((p) => ({
          platformPostIdA: p.a,
          platformPostIdB: p.b,
        })),
      },
    });
    if (exclusion) {
      return NextResponse.json(
        {
          error:
            "This post was manually unmatched from this group — it can't be re-added.",
        },
        { status: 409 }
      );
    }
  }

  // A unified group holds at most one post per platform — reject a post
  // whose platform is already represented in the group, and reject a 4th
  // post (only IG + TikTok + YouTube can ever co-exist).
  const existingPlatforms = new Set(
    uv.links.map((l) => l.platformPost.platform)
  );
  if (existingPlatforms.has(platformPost.platform)) {
    return NextResponse.json(
      {
        error:
          "This group already has a post from that platform — one post per platform",
      },
      { status: 409 }
    );
  }
  if (uv.links.length >= 3) {
    return NextResponse.json(
      { error: "A unified video can hold at most 3 posts" },
      { status: 409 }
    );
  }

  const link = await prisma.unifiedVideoLink.create({
    data: {
      unifiedVideoId: id,
      platformPostId: body.platformPostId,
      manualOverride: true,
    },
  });

  return NextResponse.json(link, { status: 201 });
}
