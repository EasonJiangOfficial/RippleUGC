/**
 * GET /api/finances — earnings data for the authenticated user
 *
 * Calculates earnings from ALL synced PlatformPosts on connected accounts
 * linked to campaigns with payment settings. Videos matched across platforms
 * (via UnifiedVideo) are grouped so combined views determine the bonus tier.
 *
 * Pay rates are read from the per-PlatformPost SNAPSHOT fields (locked in at
 * sync time) so changes to a campaign's payment settings only affect newly-
 * synced posts. Manual overrides on any post short-circuit the calculation.
 *
 * Returns:
 *   - summary: totalEarned, thisMonth, avgPerVideo, totalVideos
 *   - earnings: per-video breakdown with campaign, views, base pay, bonus,
 *               isManualOverride
 *   - campaigns: list of campaigns with payment info (for filters)
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import { computeCpmPay, hasCpmComponent, type CpmTier } from "@/lib/pay-cpm";
import { startOfMonth } from "date-fns";

interface ViewBonus {
  views: number;
  bonus: number;
}

/** The CPM component of a (snapshot or campaign-fallback) rate. */
interface CpmRateFields {
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[];
}

/**
 * Calculate earnings for a video (or unified group of videos).
 * Uses the HIGHEST single-platform view count for tier matching.
 * View bonus tiers REPLACE base pay (highest matching tier wins);
 * the CPM component (lib/pay-cpm.ts) rides ON TOP in both modes —
 * REPLACE only ever compares the bonus against BASE pay.
 */
function calculateEarnings(
  basePay: number,
  perPlatformViews: number[],
  viewBonuses: ViewBonus[],
  bonusMode: string = "REPLACE",
  basePayMinViews: number = 0,
  cpm?: CpmRateFields
): { base: number; bonus: number; cpm: number; total: number; tier: string | null } {
  const bestViews = Math.max(0, ...perPlatformViews);

  // Base pay requires minimum views (0 = no minimum)
  const base = basePayMinViews > 0 && bestViews < basePayMinViews ? 0 : basePay;

  // Per-video CPM on the best platform's views — NOT gated by min-views
  // (it already scales with views). Decimal math, collapsed at the boundary.
  const cpmPay = cpm
    ? toNum(
        computeCpmPay(bestViews, {
          ratePerUnit: cpm.cpmRate,
          viewUnit: cpm.cpmViewUnit,
          capViews: cpm.cpmCapViews,
          tiers: cpm.cpmTiers,
        })
      )
    : 0;

  if (!bestViews || viewBonuses.length === 0) {
    return { base, bonus: 0, cpm: cpmPay, total: roundCents(base + cpmPay), tier: null };
  }

  const sorted = [...viewBonuses].sort((a, b) => a.views - b.views);
  let matchedTier: ViewBonus | null = null;
  for (const tier of sorted) {
    if (bestViews >= tier.views) {
      matchedTier = tier;
    }
  }

  if (!matchedTier) {
    return { base, bonus: 0, cpm: cpmPay, total: roundCents(base + cpmPay), tier: null };
  }

  const bonus = matchedTier.bonus;
  // Plain-number money math — round to cents so a single earning never
  // carries float drift into the per-row / summary totals. REPLACE replaces
  // BASE only: max(base, bonus) + cpm — a bonus never erases CPM earnings.
  const total =
    bonusMode === "ADD"
      ? roundCents(base + bonus + cpmPay)
      : roundCents(Math.max(base, bonus) + cpmPay);
  return {
    base,
    bonus,
    cpm: cpmPay,
    total,
    tier: `${(matchedTier.views / 1000).toFixed(0)}K+`,
  };
}

export async function GET(req: NextRequest) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignFilter = searchParams.get("campaignId");
  const startDate = searchParams.get("start");
  const endDate = searchParams.get("end");

  if (startDate && isNaN(new Date(startDate).getTime())) {
    return NextResponse.json({ error: "Invalid start date" }, { status: 400 });
  }
  if (endDate && isNaN(new Date(endDate).getTime())) {
    return NextResponse.json({ error: "Invalid end date" }, { status: 400 });
  }

  // Get all campaigns with payment settings for this user. The campaign data
  // is now used ONLY for the campaigns list (filter dropdown) and as a
  // fallback for legacy posts that have no snapshot recorded — earnings calc
  // pulls rates from the PlatformPost snapshot fields.
  const campaigns = await prisma.campaign.findMany({
    where: {
      userId: userId!,
      ...(campaignFilter ? { id: campaignFilter } : {}),
    },
    select: {
      id: true,
      name: true,
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmTiers: true,
      connectedAccounts: { select: { id: true } },
    },
    orderBy: { name: "asc" },
  });

  // Build a map of connectedAccountId → campaign metadata. The pay fields
  // here are used as a FALLBACK when a PlatformPost has no snapshot
  // (legacy data) — primary source is the snapshot on each post.
  const accountToCampaign = new Map<
    string,
    {
      id: string;
      name: string;
      paymentPerVideo: number | null;
      basePayMinViews: number;
      viewBonuses: ViewBonus[];
      viewBonusMode: string;
    } & CpmRateFields
  >();
  for (const c of campaigns) {
    const bonuses = (c.viewBonuses as ViewBonus[] | null) ?? [];
    for (const acc of c.connectedAccounts) {
      accountToCampaign.set(acc.id, {
        id: c.id,
        name: c.name,
        // paymentPerVideo / cpmRate are Decimal money columns — collapse at
        // the boundary.
        paymentPerVideo: toNumOrNull(c.paymentPerVideo),
        basePayMinViews: c.basePayMinViews,
        viewBonuses: bonuses,
        viewBonusMode: c.viewBonusMode,
        cpmRate: toNumOrNull(c.cpmRate),
        cpmViewUnit: c.cpmViewUnit ?? 1000,
        cpmCapViews: c.cpmCapViews ?? null,
        cpmTiers: (c.cpmTiers as CpmTier[] | null) ?? [],
      });
    }
  }

  const accountIds = [...accountToCampaign.keys()];
  if (accountIds.length === 0) {
    return NextResponse.json({
      summary: { totalEarned: 0, thisMonth: 0, avgPerVideo: 0, totalVideos: 0 },
      earnings: [],
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
    });
  }

  // Get ALL synced PlatformPosts for those accounts (these are the real posted videos)
  const allPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      // Only count video types (not images/carousels)
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      ...(startDate || endDate
        ? {
            postedAt: {
              ...(startDate ? { gte: new Date(startDate) } : {}),
              ...(endDate ? { lte: new Date(endDate) } : {}),
            },
          }
        : {}),
    },
    orderBy: { postedAt: "desc" },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      excludeFromEarnings: true,
      connectedAccountId: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      manualEarningsOverride: true,
      connectedAccount: {
        select: { platform: true, username: true },
      },
      unifiedVideoLink: {
        select: { unifiedVideoId: true },
      },
    },
  });

  // Group posts by UnifiedVideo (matched cross-platform) or standalone
  const groupedByUnified = new Map<string, typeof allPosts>();
  const standalonePosts: typeof allPosts = [];

  for (const post of allPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId) {
      const group = groupedByUnified.get(uvId) ?? [];
      group.push(post);
      groupedByUnified.set(uvId, group);
    } else {
      standalonePosts.push(post);
    }
  }

  // Build earnings rows — one per video (or unified group)
  const earnings: {
    id: string;
    description: string;
    postedAt: string;
    campaignId: string | null;
    campaignName: string;
    videoFilename: string;
    totalViews: number;
    basePay: number;
    bonus: number;
    /** Per-video CPM earnings (lib/pay-cpm.ts) — 0 when no CPM component. */
    cpm: number;
    totalEarned: number;
    /** Campaign-computed pay, ignoring any override or ignore flag. */
    computedAmount: number;
    excluded: boolean;
    tier: string | null;
    isManualOverride: boolean;
    /** Raw override dollar amount, or null when none is set. */
    paymentOverride: number | null;
    scheduledPostId: string | null;
    targets: {
      platform: string;
      username: string;
      viewCount: number | null;
      platformPostId: string | null;
    }[];
  }[] = [];

  type Post = (typeof allPosts)[number];

  /**
   * Resolve the snapshot to use for a post. If the snapshot is missing
   * (legacy row pre-snapshot), fall back to the campaign's CURRENT values
   * so legacy posts still get reasonable earnings.
   */
  function resolveSnapshot(post: Post): {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonuses: ViewBonus[];
    viewBonusMode: string;
  } & CpmRateFields {
    const fallback = accountToCampaign.get(post.connectedAccountId);
    const snapshotBonuses =
      (post.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
    const snapshotCpmTiers =
      (post.cpmTiersSnapshot as CpmTier[] | null) ?? null;
    // `?? null`: row shapes minted before the CPM columns read undefined —
    // that must mean "no CPM snapshot", never "has a snapshot".
    const snapshotCpmRate = post.cpmRateSnapshot ?? null;

    // "Has a snapshot" = ANY pay component captured at sync time (base pay,
    // bonuses, OR CPM) — a CPM-only deal must not fall back to current rate.
    const hasSnapshot =
      post.paymentPerVideoSnapshot !== null ||
      snapshotBonuses !== null ||
      snapshotCpmRate !== null ||
      snapshotCpmTiers !== null;

    if (hasSnapshot) {
      return {
        // paymentPerVideoSnapshot / cpmRateSnapshot are Decimal money
        // columns (audit P1-8).
        paymentPerVideo: toNum(post.paymentPerVideoSnapshot),
        basePayMinViews: post.basePayMinViewsSnapshot,
        viewBonuses: snapshotBonuses ?? [],
        viewBonusMode: post.viewBonusModeSnapshot,
        cpmRate: toNumOrNull(snapshotCpmRate),
        cpmViewUnit: post.cpmViewUnitSnapshot ?? 1000,
        cpmCapViews: post.cpmCapViewsSnapshot ?? null,
        cpmTiers: snapshotCpmTiers ?? [],
      };
    }

    return {
      paymentPerVideo: fallback?.paymentPerVideo ?? 0,
      basePayMinViews: fallback?.basePayMinViews ?? 0,
      viewBonuses: fallback?.viewBonuses ?? [],
      viewBonusMode: fallback?.viewBonusMode ?? "REPLACE",
      cpmRate: fallback?.cpmRate ?? null,
      cpmViewUnit: fallback?.cpmViewUnit ?? 1000,
      cpmCapViews: fallback?.cpmCapViews ?? null,
      cpmTiers: fallback?.cpmTiers ?? [],
    };
  }

  /**
   * Pick the override amount to use for a group of posts. If multiple posts
   * carry an override (e.g. one was set on each platform of a unified group)
   * we use the FIRST non-null override in stable order — matches how the
   * override API writes the same value to every linked post anyway.
   */
  function pickGroupOverride(posts: Post[]): number | null {
    for (const p of posts) {
      if (p.manualEarningsOverride !== null && p.manualEarningsOverride !== undefined) {
        // manualEarningsOverride is a Decimal money column (audit P1-8).
        return toNumOrNull(p.manualEarningsOverride);
      }
    }
    return null;
  }

  // Process unified groups (cross-platform matched videos)
  for (const [uvId, posts] of groupedByUnified) {
    if (posts.length === 0) continue; // empty group safety: Math.max() with no args returns -Infinity
    const totalViews = Math.max(0, ...posts.map((p) => p.viewCount));
    const firstPost = posts[0];
    const campaign = accountToCampaign.get(firstPost.connectedAccountId);
    if (!campaign) continue;

    const snapshot = resolveSnapshot(firstPost);
    const override = pickGroupOverride(posts);

    // Skip rows that have no payment AND no override AND no bonuses AND no
    // CPM component configured.
    if (
      override === null &&
      snapshot.paymentPerVideo === 0 &&
      snapshot.viewBonuses.length === 0 &&
      !hasCpmComponent({ ratePerUnit: snapshot.cpmRate, tiers: snapshot.cpmTiers })
    ) {
      continue;
    }

    const excluded = posts.some((p) => p.excludeFromEarnings);

    // Always compute the campaign-default earning so the UI can show what
    // the post would pay if the override were cleared.
    const computed = calculateEarnings(
      snapshot.paymentPerVideo,
      posts.map((p) => p.viewCount),
      snapshot.viewBonuses,
      snapshot.viewBonusMode,
      snapshot.basePayMinViews,
      snapshot
    );

    let basePay = 0;
    let bonus = 0;
    let cpm = 0;
    let totalEarned = 0;
    let tier: string | null = null;
    let isManualOverride = false;

    if (override !== null) {
      // Manual override — bypass all base/bonus/CPM calc.
      basePay = override;
      bonus = 0;
      totalEarned = excluded ? 0 : override;
      tier = "Manual";
      isManualOverride = true;
    } else {
      basePay = computed.base;
      bonus = computed.bonus;
      cpm = computed.cpm;
      totalEarned = excluded ? 0 : computed.total;
      tier = computed.tier;
    }

    earnings.push({
      id: uvId,
      description: firstPost.caption ?? "Untitled video",
      postedAt: firstPost.postedAt.toISOString(),
      campaignId: campaign.id,
      campaignName: campaign.name,
      videoFilename: "",
      totalViews,
      basePay,
      bonus,
      cpm,
      totalEarned,
      computedAmount: computed.total,
      excluded,
      tier,
      isManualOverride,
      paymentOverride: override,
      scheduledPostId: null,
      targets: posts.map((p) => ({
        platform: p.connectedAccount.platform,
        username: p.connectedAccount.username,
        viewCount: p.viewCount,
        platformPostId: p.platformPostId,
      })),
    });
  }

  // Process standalone posts (single-platform videos)
  for (const post of standalonePosts) {
    const campaign = accountToCampaign.get(post.connectedAccountId);
    if (!campaign) continue;

    const snapshot = resolveSnapshot(post);
    const override = pickGroupOverride([post]);

    if (
      override === null &&
      snapshot.paymentPerVideo === 0 &&
      snapshot.viewBonuses.length === 0 &&
      !hasCpmComponent({ ratePerUnit: snapshot.cpmRate, tiers: snapshot.cpmTiers })
    ) {
      continue;
    }

    // Campaign-default earning, regardless of override / ignore flag.
    const computed = calculateEarnings(
      snapshot.paymentPerVideo,
      [post.viewCount],
      snapshot.viewBonuses,
      snapshot.viewBonusMode,
      snapshot.basePayMinViews,
      snapshot
    );

    let basePay = 0;
    let bonus = 0;
    let cpm = 0;
    let totalEarned = 0;
    let tier: string | null = null;
    let isManualOverride = false;

    if (override !== null) {
      basePay = override;
      bonus = 0;
      totalEarned = post.excludeFromEarnings ? 0 : override;
      tier = "Manual";
      isManualOverride = true;
    } else {
      basePay = computed.base;
      bonus = computed.bonus;
      cpm = computed.cpm;
      totalEarned = post.excludeFromEarnings ? 0 : computed.total;
      tier = computed.tier;
    }

    earnings.push({
      id: post.id,
      description: post.caption ?? "Untitled video",
      postedAt: post.postedAt.toISOString(),
      campaignId: campaign.id,
      campaignName: campaign.name,
      videoFilename: "",
      totalViews: post.viewCount,
      basePay,
      bonus,
      cpm,
      totalEarned,
      computedAmount: computed.total,
      excluded: post.excludeFromEarnings,
      tier,
      isManualOverride,
      paymentOverride: override,
      scheduledPostId: null,
      targets: [
        {
          platform: post.connectedAccount.platform,
          username: post.connectedAccount.username,
          viewCount: post.viewCount,
          platformPostId: post.platformPostId,
        },
      ],
    });
  }

  // Look up scheduledPostId for each earning via PostTarget
  const postTargets = await prisma.postTarget.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      platformPostId: { not: null },
    },
    select: {
      connectedAccountId: true,
      platformPostId: true,
      scheduledPostId: true,
    },
  });

  // Build lookup: "connectedAccountId:platformPostId" → scheduledPostId
  const targetToScheduledPost = new Map<string, string>();
  for (const t of postTargets) {
    if (t.platformPostId) {
      targetToScheduledPost.set(`${t.connectedAccountId}:${t.platformPostId}`, t.scheduledPostId);
    }
  }

  // Attach scheduledPostId to each earning row
  for (const earning of earnings) {
    for (const target of earning.targets) {
      const matchingPost = allPosts.find(
        (p) => p.platformPostId === target.platformPostId && p.connectedAccount.platform === target.platform
      );
      if (matchingPost) {
        const key = `${matchingPost.connectedAccountId}:${matchingPost.platformPostId}`;
        const spId = targetToScheduledPost.get(key);
        if (spId) {
          earning.scheduledPostId = spId;
          break;
        }
      }
    }
  }

  // Sort by postedAt desc
  earnings.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
  );

  // Summary calculations. Earnings are plain numbers here (collapsed from
  // Decimal at the read boundary), so `reduce` accumulates binary-float
  // drift — round each aggregate to whole cents before returning so the UI
  // never shows values like `$0.30000000000000004` (audit codex review).
  const totalEarned = roundCents(earnings.reduce((s, e) => s + e.totalEarned, 0));
  const thisMonthStart = startOfMonth(new Date());
  const thisMonth = roundCents(
    earnings
      .filter((e) => new Date(e.postedAt) >= thisMonthStart)
      .reduce((s, e) => s + e.totalEarned, 0),
  );
  const totalVideos = earnings.length;
  const avgPerVideo = totalVideos > 0 ? roundCents(totalEarned / totalVideos) : 0;

  return NextResponse.json({
    summary: { totalEarned, thisMonth, avgPerVideo, totalVideos },
    earnings,
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
  });
}
