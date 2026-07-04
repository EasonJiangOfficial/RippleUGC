/**
 * GET  /api/campaigns/[id]/inspiration — list all inspiration sources + videos
 * POST /api/campaigns/[id]/inspiration — add a new inspiration source (scrapes immediately)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireProUser } from "@/lib/plan";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { stampInspirationCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { dualWriteInspirationSourceLink } from "@/lib/refresh/targets";

const addSourceSchema = z.object({
  username: z
    .string()
    .min(1, "Username is required")
    .max(60)
    .transform((v) => v.replace(/^@/, "").trim().toLowerCase()),
  platform: z.enum(["INSTAGRAM", "TIKTOK"]),
});

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const sources = await prisma.inspirationSource.findMany({
    where: { campaignId: id, publicCreatorId: { not: null } },
    include: {
      publicCreator: {
        include: {
          videos: {
            orderBy: { postedAt: "desc" },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  // Map to frontend-friendly shape
  const mapped = sources.map((s) => ({
    id: s.id,
    origin: s.origin,
    platform: s.publicCreator!.platform,
    username: s.publicCreator!.username,
    lastScrapedAt: s.publicCreator!.lastScrapedAt,
    scrapeError: s.publicCreator!.scrapeError,
    publicCreatorId: s.publicCreator!.id,
    videos: s.publicCreator!.videos.map((v) => ({
      id: v.id,
      platformVideoId: v.platformVideoId,
      caption: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      postUrl: v.postUrl,
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      commentCount: v.commentCount,
      postedAt: v.postedAt,
      transcript: v.transcript ?? null,
    })),
  }));

  return NextResponse.json({ sources: mapped });
}

export async function POST(req: NextRequest, { params }: Params) {
  // Pro feature — gate on EFFECTIVE plan (effectivePlan returns FREE for a
  // lapsed/undecided trial, so this no longer leaks to expired-trial MAX rows).
  const { userId, error } = await requireProUser();
  if (error) return error;

  // Spend guardrail: adding/re-adding a source enqueues a RapidAPI scrape
  // (and an errored creator re-scrapes on every re-add). Cap to 20/hour per
  // user so a toggle/loop can't force unbounded on-demand scrapes.
  const rl = await checkRateLimit(`add-inspiration-source:${userId}`, {
    maxRequests: 20,
    windowSec: 60 * 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many inspiration sources added recently. Try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // No hard per-campaign cap on inspiration sources — a campaign can track as
  // many competitor accounts as it needs. The 20/hour rate-limit above still
  // guards against a runaway loop forcing unbounded on-demand scrapes.

  const body = await req.json();
  const parsed = addSourceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { username, platform } = parsed.data;

  // Find or create the shared PublicCreator
  const existingCreator = await prisma.publicCreator.findUnique({
    where: { platform_username: { platform, username } },
  });

  const isNewCreator = !existingCreator;
  const creator = existingCreator ?? await prisma.publicCreator.create({
    data: { platform, username },
  });

  // Check for duplicate link in this campaign
  const existing = await prisma.inspirationSource.findUnique({
    where: {
      campaignId_publicCreatorId: {
        campaignId: id,
        publicCreatorId: creator.id,
      },
    },
  });
  if (existing) {
    return NextResponse.json(
      { error: "This account is already being tracked in this campaign" },
      { status: 409 }
    );
  }

  // Scrape if creator is new, was never scraped, OR the last scrape FAILED
  // (scrapeError set). A failed scrape still stamps lastScrapedAt, so without
  // the scrapeError check a creator that errored (e.g. the worker was down or
  // missing RAPIDAPI_KEY) would be stuck at 0 videos forever — re-adding it
  // would no-op. Including scrapeError lets a re-add re-trigger the scrape.
  const needsScrape = isNewCreator || !creator.lastScrapedAt || !!creator.scrapeError;

  // NOTE: YouTube can never reach this enqueue — `addSourceSchema` restricts
  // `platform` to INSTAGRAM | TIKTOK, so the campaign-add flow never queues a
  // YouTube scrape (the per-account scraper is not implemented for YouTube).
  if (needsScrape) {
    // Clear previous scrape error before retrying
    if (!isNewCreator && creator.scrapeError) {
      await prisma.publicCreator.update({
        where: { id: creator.id },
        data: { scrapeError: null },
      });
    }

    // Queue scrape to Railway worker (Vercel IPs get rate-limited by Instagram)
    const { scrapeQueue } = await import("@/lib/queue");
    await scrapeQueue.add(`scrape-${creator.id}`, { creatorId: creator.id }, {
      jobId: `scrape-${creator.id}-${Date.now()}`,
    });
    console.log(`[Inspiration POST] Queued scrape for ${platform} @${username} on Railway worker`);
  }

  const source = await prisma.inspirationSource.create({
    data: {
      campaignId: id,
      publicCreatorId: creator.id,
      origin: "MANUAL",
    },
    include: {
      publicCreator: {
        include: { videos: { orderBy: { postedAt: "desc" } } },
      },
    },
  });

  await stampInspirationCreatorNicheFromCampaign(id, creator.id);
  await dualWriteInspirationSourceLink({
    campaignId: id,
    publicCreatorId: creator.id,
    platform,
    username,
    origin: "MANUAL",
  });


  // Map to frontend shape
  const mapped = {
    id: source.id,
    origin: source.origin,
    platform: source.publicCreator!.platform,
    username: source.publicCreator!.username,
    lastScrapedAt: source.publicCreator!.lastScrapedAt,
    scrapeError: source.publicCreator!.scrapeError,
    publicCreatorId: source.publicCreator!.id,
    videos: source.publicCreator!.videos.map((v) => ({
      id: v.id,
      platformVideoId: v.platformVideoId,
      caption: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      postUrl: v.postUrl,
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      commentCount: v.commentCount,
      postedAt: v.postedAt,
      transcript: v.transcript ?? null,
    })),
  };

  console.log(`[Inspiration POST] Added ${platform} @${username} to campaign ${id} (shared creator ${creator.id})`);
  return NextResponse.json({ source: mapped }, { status: 201 });
}
