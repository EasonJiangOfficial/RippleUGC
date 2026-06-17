/**
 * GET /api/admin/usage — Service usage metrics for the admin panel
 *
 * Query params:
 *   ?range=7|30|90  (default 30)
 *
 * Returns usage data for S3, Stripe, Database, Redis/BullMQ, Email, API calls,
 * and active user counts over the selected time range.
 */
import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

const VALID_RANGES = new Set(["7", "30", "90"]);
const AVG_VIDEO_SIZE_MB = 40;
const S3_COST_PER_GB = 0.023;
const SMTP_COST_PER_EMAIL = 0.001; // rough SES estimate

/**
 * Real Stripe revenue — counts ACTIVE subscriptions (paying customers, never
 * trialing/comped) and sums their month-normalized MRR. This is the source of
 * truth for the admin revenue card; counting `User.plan in (PRO,MAX)` over-counts
 * because it includes trial users, comps, and admin-granted plans who pay $0.
 */
async function fetchStripeStats(): Promise<{
  activeSubs: number;
  mrr: number;
  error?: string;
}> {
  try {
    const { stripe } = await import("@/lib/stripe");
    const subs = await stripe.subscriptions.list({ status: "active", limit: 100 });
    const mrr = subs.data.reduce((sum, s) => {
      const item = s.items.data[0];
      if (!item?.price?.unit_amount) return sum;
      const amount = item.price.unit_amount / 100;
      // Normalize annual plans to a monthly figure.
      if (item.price.recurring?.interval === "year") return sum + amount / 12;
      return sum + amount;
    }, 0);
    return { activeSubs: subs.data.length, mrr };
  } catch (err) {
    return {
      activeSubs: 0,
      mrr: 0,
      error: err instanceof Error ? err.message : "Stripe fetch failed",
    };
  }
}

export async function GET(req: NextRequest) {
  const isAdmin = await isAdminAuthenticated();
  if (!isAdmin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rangeParam = req.nextUrl.searchParams.get("range") ?? "30";
  const range = VALID_RANGES.has(rangeParam) ? Number(rangeParam) : 30;
  const rangeStart = new Date();
  rangeStart.setDate(rangeStart.getDate() - range);

  // ── Parallel queries ──────────────────────────────────────────────────────

  const [
    videoCount,
    stripeStats,
    totalUsers,
    totalPosts,
    totalVideos,
    totalCampaigns,
    totalConnectedAccounts,
    scheduledJobCount,
    failedPostUsers,
    instagramPosts,
    tiktokPosts,
    active7d,
    active30d,
    postsPerDay,
    videosPerDay,
    usersPerDay,
    totalUserCount,
  ] = await Promise.all([
    // S3 — total video count
    prisma.video.count(),

    // Stripe — REAL active-subscription revenue (excludes trials/comps, which
    // a `plan in (PRO,MAX)` count would wrongly include).
    fetchStripeStats(),

    // Database row counts
    prisma.user.count(),
    prisma.scheduledPost.count(),
    prisma.video.count(),
    prisma.campaign.count(),
    prisma.connectedAccount.count(),

    // Redis/BullMQ proxy — scheduled posts awaiting publish
    prisma.scheduledPost.count({
      where: { status: "SCHEDULED" },
    }),

    // Email proxy — distinct users with at least one failed post
    prisma.scheduledPost
      .findMany({
        where: { status: "FAILED" },
        select: { userId: true },
        distinct: ["userId"],
      })
      .then((rows) => rows.length),

    // API calls proxy — posts by platform within range
    prisma.postTarget.count({
      where: {
        connectedAccount: { platform: "INSTAGRAM" },
        scheduledPost: { createdAt: { gte: rangeStart } },
      },
    }),
    prisma.postTarget.count({
      where: {
        connectedAccount: { platform: "TIKTOK" },
        scheduledPost: { createdAt: { gte: rangeStart } },
      },
    }),

    // Active users — 7d
    prisma.user.count({
      where: { lastActiveDate: { gte: new Date(Date.now() - 7 * 86400000) } },
    }),

    // Active users — 30d
    prisma.user.count({
      where: { lastActiveDate: { gte: new Date(Date.now() - 30 * 86400000) } },
    }),

    // Posts per day over range
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT DATE("createdAt") as date, COUNT(*)::bigint as count
      FROM "ScheduledPost"
      WHERE "createdAt" >= ${rangeStart}
      GROUP BY DATE("createdAt")
      ORDER BY date ASC
    `,

    // Videos uploaded per day over range
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT DATE("createdAt") as date, COUNT(*)::bigint as count
      FROM "Video"
      WHERE "createdAt" >= ${rangeStart}
      GROUP BY DATE("createdAt")
      ORDER BY date ASC
    `,

    // New users per day over range
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT DATE("createdAt") as date, COUNT(*)::bigint as count
      FROM "User"
      WHERE "createdAt" >= ${rangeStart}
      GROUP BY DATE("createdAt")
      ORDER BY date ASC
    `,

    // Total users (for cumulative line)
    prisma.user.count(),
  ]);

  // ── Compute cost estimates ────────────────────────────────────────────────

  const estimatedStorageGB = (videoCount * AVG_VIDEO_SIZE_MB) / 1024;
  const s3Cost = parseFloat((estimatedStorageGB * S3_COST_PER_GB).toFixed(2));
  const stripeRevenue = parseFloat(stripeStats.mrr.toFixed(2));
  const smtpCost = parseFloat((failedPostUsers * SMTP_COST_PER_EMAIL).toFixed(4));

  // Supabase tier estimation
  let dbTier = "Free";
  const totalRows = totalUsers + totalPosts + totalVideos + totalCampaigns + totalConnectedAccounts;
  if (totalRows > 500000) dbTier = "Pro ($25/mo)";
  else if (totalRows > 50000) dbTier = "Starter ($0)";

  const dbCost = totalRows > 500000 ? 25 : 0;
  const redisCost = 0; // typically bundled or free tier
  const totalMonthlyCost = parseFloat((s3Cost + dbCost + redisCost + smtpCost).toFixed(2));

  // ── Build daily series (fill missing days with zero) ─────────────────────

  const buildDailySeries = (
    raw: { date: string; count: bigint }[]
  ): { date: string; count: number }[] => {
    const map = new Map<string, number>();
    for (const row of raw) {
      const key = typeof row.date === "string"
        ? row.date.slice(0, 10)
        : new Date(row.date).toISOString().slice(0, 10);
      map.set(key, Number(row.count));
    }

    const result: { date: string; count: number }[] = [];
    const cursor = new Date(rangeStart);
    const today = new Date();
    while (cursor <= today) {
      const key = cursor.toISOString().slice(0, 10);
      result.push({ date: key, count: map.get(key) ?? 0 });
      cursor.setDate(cursor.getDate() + 1);
    }
    return result;
  };

  const postsSeries = buildDailySeries(postsPerDay);
  const videosSeries = buildDailySeries(videosPerDay);
  const usersSeries = buildDailySeries(usersPerDay);

  // Merge posts + videos into a single usage series
  const usageOverTime = postsSeries.map((p, i) => ({
    date: p.date,
    posts: p.count,
    videos: videosSeries[i]?.count ?? 0,
  }));

  // Build cumulative user growth
  let cumulative = totalUserCount - usersSeries.reduce((s, d) => s + d.count, 0);
  const userGrowth = usersSeries.map((d) => {
    cumulative += d.count;
    return { date: d.date, newUsers: d.count, totalUsers: cumulative };
  });

  return NextResponse.json({
    range,
    services: {
      s3: {
        videoCount,
        estimatedStorageGB: parseFloat(estimatedStorageGB.toFixed(2)),
        estimatedCost: s3Cost,
      },
      stripe: {
        // Active paying subscribers (NOT plan-tier count — that includes trials).
        proUsers: stripeStats.activeSubs,
        estimatedRevenue: stripeRevenue,
        ...(stripeStats.error ? { error: stripeStats.error } : {}),
      },
      database: {
        totalRows,
        breakdown: {
          users: totalUsers,
          posts: totalPosts,
          videos: totalVideos,
          campaigns: totalCampaigns,
          connectedAccounts: totalConnectedAccounts,
        },
        estimatedTier: dbTier,
        estimatedCost: dbCost,
      },
      redis: {
        queuedJobs: scheduledJobCount,
        estimatedCost: redisCost,
      },
      email: {
        usersWithFailedPosts: failedPostUsers,
        estimatedCost: smtpCost,
      },
    },
    apiCalls: {
      instagram: instagramPosts,
      tiktok: tiktokPosts,
      total: instagramPosts + tiktokPosts,
    },
    activeUsers: {
      last7d: active7d,
      last30d: active30d,
    },
    totalMonthlyCost,
    stripeRevenue,
    usageOverTime,
    platformBreakdown: [
      { platform: "Instagram", posts: instagramPosts },
      { platform: "TikTok", posts: tiktokPosts },
    ],
    userGrowth,
  });
}
