/**
 * POST /api/tutorial/seed — Create fake demo data for the onboarding tutorial.
 *
 * Expects { campaignId } in the body — seeds fake connected accounts, videos,
 * and scheduled posts INTO the user's real campaign (which they just created).
 *
 * All seeded records are tagged with `isTutorialData: true` via a naming
 * convention (username/video filename prefix) so cleanup can find and delete them.
 * The campaign itself is real — only the demo data inside it gets cleaned up.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { checkRateLimit } from "@/lib/rate-limit";
import { highestTierReached } from "@/lib/milestones/select";

const TUTORIAL_PREFIX = "[Tutorial] ";

export async function POST(req: Request) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Rate-limit: max 3 calls/min per user. The seed route is idempotent (it
  // returns alreadySeeded:true on the second call), but an attacker can still
  // use it to create many rows by cycling campaigns. Cap tightly.
  const rl = await checkRateLimit(`tutorial-seed:${userId}`, {
    maxRequests: 3,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  let body: { campaignId?: string } = {};
  try {
    body = await req.json();
  } catch {
    // No body provided
  }

  // If no campaignId, try to find an existing tutorial-seeded campaign
  let campaignId = body.campaignId;

  if (!campaignId) {
    // Check if there's any campaign with tutorial accounts already seeded
    const existingAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, username: { startsWith: TUTORIAL_PREFIX } },
      select: { campaignId: true },
    });
    if (existingAccount?.campaignId) {
      return NextResponse.json({
        alreadySeeded: true,
        campaignId: existingAccount.campaignId,
      });
    }

    // No campaignId and no existing seed — check for user's first campaign
    const firstCampaign = await prisma.campaign.findFirst({
      where: { userId: userId! },
      orderBy: { createdAt: "desc" },
    });
    if (!firstCampaign) {
      return NextResponse.json(
        { error: "Create a campaign first, then we'll add demo data to it." },
        { status: 400 }
      );
    }
    campaignId = firstCampaign.id;
  }

  // Verify the campaign belongs to this user
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
  }

  // Don't seed twice — check if tutorial accounts already exist for this campaign
  const existing = await prisma.connectedAccount.findFirst({
    where: {
      userId: userId!,
      campaignId,
      username: { startsWith: TUTORIAL_PREFIX },
    },
  });
  if (existing) {
    return NextResponse.json({ alreadySeeded: true, campaignId });
  }

  // ── 1. Fake connected accounts ────────────────────────────────────────────
  const igAccount = await prisma.connectedAccount.create({
    data: {
      userId: userId!,
      campaignId,
      platform: "INSTAGRAM",
      platformUserId: "tutorial_ig_001",
      username: `${TUTORIAL_PREFIX}demo_creator`,
      accessToken: encrypt("tutorial-fake-token"),
      tokenExpiresAt: new Date(Date.now() + 60 * 86400000), // 60 days
    },
  });

  const tkAccount = await prisma.connectedAccount.create({
    data: {
      userId: userId!,
      campaignId,
      platform: "TIKTOK",
      platformUserId: "tutorial_tk_001",
      username: `${TUTORIAL_PREFIX}demo_tiktok`,
      accessToken: encrypt("tutorial-fake-token"),
      refreshToken: encrypt("tutorial-fake-refresh"),
      tokenExpiresAt: new Date(Date.now() + 86400000), // 24h
    },
  });

  // ── 2. Fake videos ────────────────────────────────────────────────────────
  const video1 = await prisma.video.create({
    data: {
      userId: userId!,
      filename: `${TUTORIAL_PREFIX}sample-video-1.mp4`,
      storagePath: `tutorial/${userId}/sample-1.mp4`,
      sizeBytes: BigInt(45 * 1024 * 1024), // 45MB
      mimeType: "video/mp4",
      durationSec: 32,
    },
  });

  const video2 = await prisma.video.create({
    data: {
      userId: userId!,
      filename: `${TUTORIAL_PREFIX}sample-video-2.mp4`,
      storagePath: `tutorial/${userId}/sample-2.mp4`,
      sizeBytes: BigInt(38 * 1024 * 1024), // 38MB
      mimeType: "video/mp4",
      durationSec: 27,
    },
  });

  // ── 3. Scheduled posts ────────────────────────────────────────────────────
  const now = new Date();
  const yesterday = new Date(now.getTime() - 86400000);
  const tomorrow = new Date(now.getTime() + 86400000);

  // Published post (yesterday). Tutorial posts skip the worker so we set
  // creativePhase manually here — published posts should land in POSTED
  // (matches the worker auto-sync rule for real publishes).
  const post1 = await prisma.scheduledPost.create({
    data: {
      userId: userId!,
      campaignId,
      videoId: video1.id,
      description: `${TUTORIAL_PREFIX}Check out this amazing product! The quality is insane 🔥`,
      hashtags: "#ugc #creator #collab #viral #fyp",
      scheduledAt: yesterday,
      status: "PUBLISHED",
      creativePhase: "POSTED",
      targets: {
        create: [
          {
            connectedAccountId: igAccount.id,
            status: "PUBLISHED",
            publishedAt: yesterday,
            viewCount: 12500,
          },
          {
            connectedAccountId: tkAccount.id,
            status: "PUBLISHED",
            publishedAt: yesterday,
            viewCount: 34200,
          },
        ],
      },
    },
  });

  // Scheduled post (tomorrow)
  const post2 = await prisma.scheduledPost.create({
    data: {
      userId: userId!,
      campaignId,
      videoId: video2.id,
      description: `${TUTORIAL_PREFIX}My honest review after using this for 2 weeks`,
      hashtags: "#ugc #review #honest",
      scheduledAt: tomorrow,
      status: "SCHEDULED",
      targets: {
        create: [
          { connectedAccountId: igAccount.id, status: "SCHEDULED" },
          { connectedAccountId: tkAccount.id, status: "SCHEDULED" },
        ],
      },
    },
  });

  // Scheduled post (day after tomorrow)
  const dayAfter = new Date(now.getTime() + 2 * 86400000);
  const post3 = await prisma.scheduledPost.create({
    data: {
      userId: userId!,
      campaignId,
      videoId: video1.id,
      description: `${TUTORIAL_PREFIX}POV: When the package finally arrives`,
      hashtags: "#ugc #unboxing #pov",
      scheduledAt: dayAfter,
      status: "SCHEDULED",
      targets: {
        create: [
          { connectedAccountId: igAccount.id, status: "SCHEDULED" },
        ],
      },
    },
  });

  // ── 4. Platform posts (for views/finances) ─────────────────────────────
  // Tutorial/demo posts must NEVER trigger milestone congrats emails — seed
  // the marker at the fake view count's tier so the cron sees no crossing.
  await prisma.platformPost.createMany({
    data: [
      {
        connectedAccountId: igAccount.id,
        platformPostId: "tutorial_ig_post_001",
        platform: "INSTAGRAM",
        caption: post1.description,
        mediaType: "REEL",
        viewCount: 12500,
        likeCount: 890,
        commentCount: 45,
        postedAt: yesterday,
        milestoneEmailedViews: highestTierReached(12500),
      },
      {
        connectedAccountId: tkAccount.id,
        platformPostId: "tutorial_tk_post_001",
        platform: "TIKTOK",
        caption: post1.description,
        mediaType: "VIDEO",
        viewCount: 34200,
        likeCount: 2100,
        commentCount: 156,
        postedAt: yesterday,
        milestoneEmailedViews: highestTierReached(34200),
      },
    ],
  });

  // ── 5. Update campaign with view bonuses (for finances demo) ───────────
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      paymentPerVideo: campaign.paymentPerVideo ?? 25,
      viewBonuses: campaign.viewBonuses ?? [
        { views: 10000, bonus: 5 },
        { views: 50000, bonus: 15 },
        { views: 100000, bonus: 30 },
      ],
      defaultHashtags: campaign.defaultHashtags ?? "#ugc #creator #collab",
    },
  });

  return NextResponse.json({
    success: true,
    seeded: {
      campaignId,
      accounts: [igAccount.id, tkAccount.id],
      videos: [video1.id, video2.id],
      posts: [post1.id, post2.id, post3.id],
    },
  });
}
