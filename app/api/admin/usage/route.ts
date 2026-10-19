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
import { requireAdmin } from "@/lib/admin-auth";
import { EFFECTIVE_PLAN_SELECT, effectivePlan, type EffectivePlanUser } from "@/lib/plan";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
  BOOSTED_CAMPAIGN_WHERE,
  boostedCampaignUsage,
} from "@/lib/plan/boosted-campaigns";
import { isTrialFunded } from "@/lib/trial-gate";
import { prisma } from "@/lib/prisma";

const VALID_RANGES = new Set(["7", "30", "90"]);
const AVG_VIDEO_SIZE_MB = 40;
const S3_COST_PER_GB = 0.023;
const SMTP_COST_PER_EMAIL = 0.001; // rough SES estimate

/**
 * Safety bound on the boosted-campaign roll-up below. It groups by user, so the
 * row count is "creators with at least one live BOOSTED campaign" — a handful at
 * this product's scale, since boosting is a paid add-on nobody can buy yet. The
 * cap exists so this admin page can never become a full-table scan as the fleet
 * grows; `boostedCampaigns.truncated` says so out loud rather than silently
 * under-reporting a COST figure.
 */
const BOOSTED_CAMPAIGN_ROLLUP_MAX_USERS = 2000;

/**
 * ⛳ THE BOOSTED-CAMPAIGN COST ROLL-UP — the owner's second-largest cost line,
 * and until 2026-08 the only one with no counter anywhere in the product.
 *
 * A boosted campaign runs on the partner's phone farm and costs $25/MONTH, every
 * month, for as long as it exists (lib/plan/boosted-campaigns.ts). It is sold as
 * a $49/month add-on and NO plan includes one. A NORMAL campaign is API posting
 * only, costs $0, and is unlimited on every tier — so it is not counted here at
 * all, which is the entire reason the NORMAL/BOOSTED split exists.
 *
 * ⚠️ THIS REPORTS, IT DOES NOT BILL. `unbilledMonthlyCost` is what RIPPLE PAYS
 * for boosts nobody is entitled to, never what a customer owes.
 *
 * ⚠️ EFFECTIVE PLAN, NOT THE STORED COLUMN. 135 of production's 140 MAX rows are
 * trial-created; a lapsed trial still stores MAX and would otherwise be credited
 * with a MAX entitlement, understating the true exposure.
 *
 * ⚠️ IT FAILS SOFT, ON PURPOSE, AND THIS IS NOT DEFENSIVE PADDING.
 * `Campaign.fulfilment` has a migration that is deliberately NOT APPLIED
 * (prisma/migrations/20260809120000_campaign_fulfilment_type), so against every
 * database that exists today this query throws `column does not exist`. An
 * unhandled throw here would take down the WHOLE admin usage page — S3, Stripe,
 * database and email cards included — because it is one `Promise.all`. It
 * therefore returns `available: false` with the reason, exactly like
 * `fetchStripeStats` does for a Stripe outage, and the page renders everything
 * else. Remove the catch once the migration is deployed and this becomes an
 * ordinary query.
 */
type BoostedCampaignRollup =
  | { available: false; reason: string }
  | {
      available: true;
      creatorsWithBoosts: number;
      boostedCampaigns: number;
      entitledCampaigns: number;
      overageCampaigns: number;
      /** Monthly partner cost of boosts NO entitlement covers, in whole dollars. */
      unbilledMonthlyCost: number;
      /** Monthly partner cost of EVERY boosted campaign, in whole dollars. */
      totalMonthlyCost: number;
      creatorsOverEntitled: number;
      /** What an EXTRA boosted campaign costs a customer, in credits per month.
       *  Nothing debits it yet — there is no recurring charge driver. */
      extraCampaignCredits: number;
      truncated: boolean;
    };

/**
 * Real Stripe revenue — counts ACTIVE subscriptions (paying customers, never
 * trialing/comped) and sums their month-normalized MRR. This is the source of
 * truth for the admin revenue card; counting `User.plan in (PRO,MAX)` over-counts
 * because it includes trial users, comps, and admin-granted plans who pay $0.
 */
async function fetchStripeStats(): Promise<{
  activeSubs: number;
  mrr: number;
  /**
   * ⚠️ STRIPE HAD MORE PAGES THAN THIS ONE READ.
   *
   * `limit: 100` is Stripe's per-page maximum, and this call has never paged.
   * At 101 active subscriptions the card silently reported the first 100 —
   * "100 subscribers, $X/mo" is indistinguishable from the truth at exactly
   * the moment it stops being the truth, and it UNDER-reports, so nothing
   * looks alarming. Production's plan distribution when this was written was
   * 179 non-FREE rows, i.e. the cap is not hypothetical.
   *
   * Paging is a bigger change to a route that already has a Stripe budget, so
   * what lands here is the HONESTY: `has_more` is Stripe's own answer to "was
   * that everything", and the card renders "100+" and a caveat instead of a
   * confident wrong number. Paging can follow; a number that lies cannot wait
   * for it.
   */
  truncated: boolean;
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
    return {
      activeSubs: subs.data.length,
      mrr,
      truncated: subs.has_more === true,
    };
  } catch (err) {
    return {
      activeSubs: 0,
      mrr: 0,
      truncated: false,
      error: err instanceof Error ? err.message : "Stripe fetch failed",
    };
  }
}

async function fetchBoostedCampaignCost(): Promise<BoostedCampaignRollup> {
  try {
    const grouped = await prisma.campaign.groupBy({
      by: ["userId"],
      where: { ...BOOSTED_CAMPAIGN_WHERE },
      _count: { _all: true },
      // Prisma requires an `orderBy` alongside `take`. Ordering by the count
      // DESCENDING is also what makes the truncation defensible: if the cap ever
      // bites, the creators it drops are the CHEAPEST ones, so the reported cost
      // is a lower bound that is as tight as it can be.
      orderBy: { _count: { userId: "desc" } },
      take: BOOSTED_CAMPAIGN_ROLLUP_MAX_USERS,
    });

    const users = await prisma.user.findMany({
      where: { id: { in: grouped.map((g) => g.userId) } },
      select: { id: true, ...EFFECTIVE_PLAN_SELECT },
    });
    const planById = new Map(
      users.map((u) => [u.id, effectivePlan(u as EffectivePlanUser)] as const),
    );
    // ⚠️ NEW 2026-08-14 — a trial-funded MAX is capped at
    // TRIAL_BOOSTED_CAMPAIGN_CAP (1), not the tier's normal 3. Without this the
    // roll-up UNDER-reports exposure for exactly the population this cap was
    // added to close: a trial account with 2-3 legacy boosted campaigns would
    // read as fully "entitled" (0 unbilled cost) instead of showing the real,
    // grandfathered overage — see boosted-campaign-billing.ts's sweepOneUser
    // grandfathering note for why those campaigns are not auto-suspended.
    //
    // ⚠️ `!isTrialFunded`, NOT `isCreditMeteredUser`, SINCE 2026-08-31. This map
    // feeds `boostedCampaignUsage`'s TRIAL CAP, and the two predicates stopped
    // agreeing the day the trial went back on credits (lib/credits/plans.ts).
    // With `isCreditMeteredUser` a trialing row would be measured against MAX's
    // three instead of the trial's one, and this roll-up would UNDER-report the
    // exposure it was added to surface.
    const creditMeteredById = new Map(
      users.map(
        (u) =>
          [
            u.id,
            !isTrialFunded({
              plan: planById.get(u.id)!,
              trialEndsAt: u.trialEndsAt,
              stripeSubscriptionId: u.stripeSubscriptionId,
            }),
          ] as const,
      ),
    );

    let boostedCampaigns = 0;
    let entitledCampaigns = 0;
    let overageCampaigns = 0;
    let creatorsOverEntitled = 0;

    for (const row of grouped) {
      const plan = planById.get(row.userId);
      // A boosted campaign whose owner row vanished mid-query still COSTS money
      // at the partner, so it is counted as pure overage rather than skipped.
      const usage = plan
        ? boostedCampaignUsage(
            plan,
            row._count._all,
            0,
            creditMeteredById.get(row.userId) ?? true,
          )
        : {
            entitledCount: 0,
            overageCount: row._count._all,
            overEntitled: row._count._all > 0,
          };
      boostedCampaigns += row._count._all;
      // ⛳ CLAMPED TO WHAT THEY ACTUALLY RUN, and that is the ONLY reason this
      // total is still a number. MAX's inclusion is `Infinity` since
      // 2026-08-31, so summing the raw entitlement makes this roll-up
      // `Infinity` — which `JSON.stringify` ships as `null` and the Stats tab
      // renders as blank. This column counts CAMPAIGNS COVERED, not allowance,
      // which is also the only reading that stays comparable with
      // `boostedCampaigns` and `overageCampaigns` beside it.
      entitledCampaigns += Math.min(usage.entitledCount, row._count._all);
      overageCampaigns += usage.overageCount;
      if (usage.overEntitled) creatorsOverEntitled += 1;
    }

    const dollars = (campaigns: number) =>
      (campaigns * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH) / 100;

    return {
      available: true,
      creatorsWithBoosts: grouped.length,
      boostedCampaigns,
      entitledCampaigns,
      overageCampaigns,
      unbilledMonthlyCost: dollars(overageCampaigns),
      totalMonthlyCost: dollars(boostedCampaigns),
      creatorsOverEntitled,
      extraCampaignCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      truncated: grouped.length >= BOOSTED_CAMPAIGN_ROLLUP_MAX_USERS,
    };
  } catch (err) {
    return {
      available: false,
      reason:
        err instanceof Error
          ? `${err.message} (is 20260809120000_campaign_fulfilment_type deployed?)`
          : "boosted-campaign roll-up failed",
    };
  }
}

export async function GET(req: NextRequest) {
  // Was `isAdminAuthenticated()` — a hand-rolled full-admin check that
  // `requireAdmin` could never gate (owner 2026-08-27: admins need per-page
  // permissions). Same surface as the Stats tab that reads it.
  const { error } = await requireAdmin("page:stats");
  if (error) return error;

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
    facebookPosts,
    snapchatPosts,
    active7d,
    active30d,
    postsPerDay,
    videosPerDay,
    usersPerDay,
    totalUserCount,
    boostedCampaigns,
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
    // Facebook and Snapchat (Boosted-only) posts, so the breakdown misses no platform.
    prisma.postTarget.count({
      where: {
        connectedAccount: { platform: "FACEBOOK" },
        scheduledPost: { createdAt: { gte: rangeStart } },
      },
    }),
    prisma.postTarget.count({
      where: {
        connectedAccount: { platform: "SNAPCHAT" },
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

    // Boosted campaigns — a $25/month-each recurring partner cost. See
    // fetchBoostedCampaignCost above; it never throws.
    fetchBoostedCampaignCost(),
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
  // ⚠️ `totalMonthlyCost` is INFRASTRUCTURE ONLY and stays that way. The partner
  // campaign bill is a COST OF GOODS (so are the partner's per-post fee and the
  // editors' $3.50/job), and folding it into a line the admin page labels as
  // hosting spend would make both numbers unreadable. It is reported beside it,
  // under its own key, with its own total.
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
        /**
         * EVERY active subscription on the account (NOT a plan-tier count —
         * that includes trials).
         *
         * ⚠️ THE KEY IS `proUsers` AND THAT NAME IS A LIE THE UI USED TO
         * REPEAT. `subscriptions.list({status:"active"})` does not filter by
         * tier, so this counts LITE, PRO, MAX, boosted-campaign subscriptions
         * and anything else billed on the account — yet AdminStatsTab printed
         * it as "N active PRO subscriber(s)". The key is kept (renaming it is
         * a shape change for a card that already reads it) and the CAPTION is
         * corrected at the render site.
         */
        proUsers: stripeStats.activeSubs,
        estimatedRevenue: stripeRevenue,
        /** True when Stripe said `has_more` — the two figures above are a floor. */
        truncated: stripeStats.truncated,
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
    boostedCampaigns,
    apiCalls: {
      instagram: instagramPosts,
      tiktok: tiktokPosts,
      facebook: facebookPosts,
      snapchat: snapchatPosts,
      total: instagramPosts + tiktokPosts + facebookPosts + snapchatPosts,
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
      { platform: "Facebook", posts: facebookPosts },
      { platform: "Snapchat", posts: snapchatPosts },
    ],
    userGrowth,
  });
}
