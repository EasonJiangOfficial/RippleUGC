/**
 * GET    /api/brand/creators/[id] — per-creator metrics for the brand UI
 * DELETE /api/brand/creators/[id] — remove a creator from the brand program
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { resolveDisplayImage } from "@/lib/resolve-image";
import {
  clearBrandInspirationForCreator,
  removeCreatorFromBrandInspiration,
} from "@/lib/brand-inspiration";

interface ViewsOverTimeEntry {
  date: string; // YYYY-MM-DD
  views: number;
}

interface PostFrequencyEntry {
  date: string; // YYYY-MM-DD
  posts: number;
}

interface EarningsEntry {
  month: string; // YYYY-MM
  earnings: number;
}

interface TopVideo {
  postId: string;
  thumbnail: string | null;
  views: number;
  platform: string;
  publishedAt: string;
}

// Both the post timestamps (from Prisma) and the cursor loops must use the
// SAME calendar — we use UTC throughout to avoid a timezone-drift bug where
// a post's UTC date is outside the range emitted by a local-time cursor loop.
function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toMonthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }

  const { id: creatorId } = await params;

  // Must be a member of this brand
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: userId!, creatorId } },
    include: {
      creator: {
        select: { id: true, name: true, email: true, image: true },
      },
    },
  });

  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your program" },
      { status: 404 },
    );
  }

  const campaign = await getOrCreateBrandCampaign(userId!);

  // Time windows
  const now = new Date();
  const ninetyDaysAgo = new Date(now);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
  const twelveMonthsAgo = new Date(now);
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

  const [
    connectedAccounts,
    publishedPosts,
    platformPosts,
    payments,
  ] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: { userId: creatorId, disconnectedAt: null },
      select: { id: true, platform: true, username: true },
    }),
    prisma.scheduledPost.findMany({
      where: {
        userId: creatorId,
        campaignId: campaign.id,
        status: "PUBLISHED",
      },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        updatedAt: true,
        video: { select: { thumbnailPath: true } },
        targets: {
          select: {
            viewCount: true,
            publishedAt: true,
            connectedAccount: {
              select: { platform: true },
            },
          },
        },
      },
    }),
    // PlatformPost data for richer views-over-time (published dates come from here)
    prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: creatorId,
          campaignId: campaign.id,
        },
        postedAt: { gte: ninetyDaysAgo },
      },
      select: {
        id: true,
        platform: true,
        viewCount: true,
        mediaUrl: true,
        postedAt: true,
      },
    }),
    prisma.payment.findMany({
      where: {
        brandId: userId!,
        campaignId: campaign.id,
        creatorId,
        status: { in: ["SENT", "CONFIRMED"] },
        createdAt: { gte: twelveMonthsAgo },
      },
      select: { amount: true, createdAt: true, sentAt: true, confirmedAt: true },
    }),
  ]);

  // Base stats
  const totalViews = publishedPosts.reduce(
    (sum, p) =>
      sum + p.targets.reduce((s, t) => s + (t.viewCount ?? 0), 0),
    0,
  );
  const videoCount = publishedPosts.length;

  const allPaymentsAgg = await prisma.payment.aggregate({
    where: {
      brandId: userId!,
      campaignId: campaign.id,
      creatorId,
      status: { in: ["SENT", "CONFIRMED"] },
    },
    _sum: { amount: true },
  });
  const totalPaid = toNum(allPaymentsAgg._sum.amount);

  const platformSet = new Set(connectedAccounts.map((a) => a.platform));

  // Views over time (last 90 days) — bucket platformPosts by postedAt date
  const viewsByDate = new Map<string, number>();
  for (const pp of platformPosts) {
    const key = toDateKey(pp.postedAt);
    viewsByDate.set(key, (viewsByDate.get(key) ?? 0) + pp.viewCount);
  }

  // Fill in zero-days so chart renders a continuous axis.
  // Use UTC to match toDateKey (which reads .toISOString()).
  const viewsOverTime: ViewsOverTimeEntry[] = [];
  const cursor = new Date(ninetyDaysAgo);
  cursor.setUTCHours(0, 0, 0, 0);
  while (cursor <= now) {
    const key = toDateKey(cursor);
    viewsOverTime.push({ date: key, views: viewsByDate.get(key) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  // Views per platform
  const viewsPerPlatform = { instagram: 0, tiktok: 0 };
  for (const pp of platformPosts) {
    if (pp.platform === "INSTAGRAM") viewsPerPlatform.instagram += pp.viewCount;
    else if (pp.platform === "TIKTOK") viewsPerPlatform.tiktok += pp.viewCount;
  }

  // Earnings per month (last 12 months). p.amount is a Decimal money column
  // (audit P1-8) — accumulate with Decimal arithmetic, serialize per month.
  const earningsByMonth = new Map<string, Prisma.Decimal>();
  for (const p of payments) {
    const when = p.confirmedAt ?? p.sentAt ?? p.createdAt;
    const key = toMonthKey(when);
    earningsByMonth.set(
      key,
      (earningsByMonth.get(key) ?? new Prisma.Decimal(0)).plus(p.amount),
    );
  }
  const earningsPerMonth: EarningsEntry[] = [];
  const monthCursor = new Date(twelveMonthsAgo);
  monthCursor.setUTCDate(1);
  monthCursor.setUTCHours(0, 0, 0, 0);
  while (monthCursor <= now) {
    const key = toMonthKey(monthCursor);
    earningsPerMonth.push({
      month: key,
      earnings: toNum(earningsByMonth.get(key)),
    });
    monthCursor.setUTCMonth(monthCursor.getUTCMonth() + 1);
  }

  // Post frequency (last 90 days) — by scheduledPost.updatedAt (proxy for publishedAt)
  const postsByDate = new Map<string, number>();
  const ninetyBound = ninetyDaysAgo.getTime();
  for (const post of publishedPosts) {
    if (post.updatedAt.getTime() < ninetyBound) continue;
    const key = toDateKey(post.updatedAt);
    postsByDate.set(key, (postsByDate.get(key) ?? 0) + 1);
  }
  const postFrequency: PostFrequencyEntry[] = [];
  const pfCursor = new Date(ninetyDaysAgo);
  pfCursor.setUTCHours(0, 0, 0, 0);
  while (pfCursor <= now) {
    const key = toDateKey(pfCursor);
    postFrequency.push({ date: key, posts: postsByDate.get(key) ?? 0 });
    pfCursor.setUTCDate(pfCursor.getUTCDate() + 1);
  }

  // Top 10 videos — prefer PlatformPost (has real mediaUrl/views), fallback to ScheduledPost aggregation
  const topFromPlatform: TopVideo[] = platformPosts
    .slice()
    .sort((a, b) => b.viewCount - a.viewCount)
    .slice(0, 10)
    .map((pp) => ({
      postId: pp.id,
      thumbnail: pp.mediaUrl ?? null,
      views: pp.viewCount,
      platform: pp.platform,
      publishedAt: pp.postedAt.toISOString(),
    }));

  let topVideos: TopVideo[] = topFromPlatform;
  if (topVideos.length === 0) {
    topVideos = publishedPosts
      .map((post) => {
        const views = post.targets.reduce(
          (s, t) => s + (t.viewCount ?? 0),
          0,
        );
        const primaryTarget = post.targets[0];
        return {
          postId: post.id,
          thumbnail: post.video?.thumbnailPath ?? null,
          views,
          platform: primaryTarget?.connectedAccount?.platform ?? "INSTAGRAM",
          publishedAt: (
            primaryTarget?.publishedAt ?? post.updatedAt
          ).toISOString(),
        };
      })
      .sort((a, b) => b.views - a.views)
      .slice(0, 10);
  }

  const resolvedImage = await resolveDisplayImage(membership.creator.image);

  return NextResponse.json({
    creator: {
      id: membership.creator.id,
      name: membership.creator.name,
      email: membership.creator.email,
      image: resolvedImage,
      username: connectedAccounts[0]?.username ?? null,
      joinedAt: membership.joinedAt.toISOString(),
      totalViews,
      videoCount,
      totalPaid,
      platforms: Array.from(platformSet).sort(),
      connectedAccountCount: connectedAccounts.length,
    },
    viewsOverTime,
    viewsPerPlatform,
    earningsPerMonth,
    postFrequency,
    topVideos,
  });
}

/**
 * DELETE /api/brand/creators/[id]
 * Brand removes a creator from its UGC program:
 *  - Deletes the BrandMembership row
 *  - Strips this creator's accounts from siblings' inspiration
 *  - Strips siblings' accounts from this creator's inspiration
 *  - Cleans up CreatorPayoutInfo for this brand-creator pair
 *
 * Inspiration + payout cleanup are best-effort — membership deletion is the
 * authoritative change and never blocks on secondary cleanup failures.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }

  const { id: creatorId } = await params;
  const brandId = userId!;

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
  });
  if (!membership) {
    return NextResponse.json({ error: "Not a member" }, { status: 404 });
  }

  // Remove membership — this is the authoritative change.
  await prisma.brandMembership.delete({
    where: { brandId_creatorId: { brandId, creatorId } },
  });

  // Also unlink the creator's brand-linked campaigns from this brand so they
  // no longer appear in brand dashboards / leaderboards.
  await prisma.campaign.updateMany({
    where: { brandId, userId: creatorId },
    data: { brandId: null },
  });

  // Secondary cleanup — fire-and-forget, never block the response.
  (async () => {
    try {
      await Promise.all([
        removeCreatorFromBrandInspiration(brandId, creatorId),
        clearBrandInspirationForCreator(brandId, creatorId),
        prisma.creatorPayoutInfo.deleteMany({
          where: { brandId, creatorId },
        }),
      ]);
    } catch (err) {
      console.error(
        "[brand/creators/delete] Secondary cleanup failed:",
        err,
      );
    }
  })();

  return NextResponse.json({ success: true });
}
