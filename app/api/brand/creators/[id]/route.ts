/**
 * GET    /api/brand/creators/[id] — per-creator metrics for the brand UI
 * DELETE /api/brand/creators/[id] — remove a creator from THIS brand's roster
 *
 * GET stats use the CANONICAL brand lens (the repo standard, shared with
 * worker/creator-trend-alerts.ts and lib/brand/overview.ts): every
 * PlatformPost on the creator's currently-connected accounts that are
 * attached to THIS brand's campaign (`connectedAccount.campaignId`,
 * `disconnectedAt: null`), excluding `markedIrrelevantAt` posts. ALL synced
 * posts count — not just videos published through Ripple.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { removeCreatorFromOrg } from "@/lib/remove-creator";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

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
    platformPosts,
    payments,
  ] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: { userId: creatorId, disconnectedAt: null },
      select: { id: true, platform: true, username: true },
    }),
    // The CANONICAL brand lens (repo standard — worker/creator-trend-alerts.ts,
    // lib/brand/overview.ts): EVERY synced PlatformPost on the creator's
    // currently-connected accounts attached to THIS brand's campaign, minus
    // marked-irrelevant posts. ALL-TIME, not 90-day-windowed.
    //
    // This route previously derived videoCount/totalViews from PUBLISHED
    // ScheduledPosts (Ripple-published only) and summed the vestigial
    // PostTarget.viewCount — so a creator whose posts were feed-synced from
    // their connected accounts (the normal case since full-history sync,
    // PR #329) showed 0 videos / 0 views, and Top Videos went empty as soon
    // as their posts aged past the old 90-day window.
    prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: creatorId,
          campaignId: campaign.id,
          disconnectedAt: null,
        },
        // "Mark Irrelevant" (brand lens): disowned posts vanish from the
        // brand's totals / views-over-time / per-platform / top-videos stats.
        markedIrrelevantAt: null,
      },
      select: {
        id: true,
        platform: true,
        viewCount: true,
        mediaUrl: true,
        postedAt: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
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

  // Base stats — total reach (every platform copy counts) + de-duped video
  // count (a cross-platform UnifiedVideo group counts ONCE), matching the
  // brand overview conventions (lib/brand/overview.ts rollupPosts).
  const totalViews = platformPosts.reduce((sum, p) => sum + p.viewCount, 0);
  const videoCount = buildPlatformVideos(
    platformPosts.map((p) => ({
      platform: p.platform as DashboardPlatform,
      unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    })),
  ).totalVideosDeduped;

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

  // Views over time (last 90 days) — bucket the windowed slice of the
  // all-time post set by postedAt date.
  const recentPosts = platformPosts.filter(
    (pp) => pp.postedAt.getTime() >= ninetyDaysAgo.getTime(),
  );
  const viewsByDate = new Map<string, number>();
  for (const pp of recentPosts) {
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

  // Views per platform — ALL-TIME (consistent with the hero Total Views),
  // exhaustive over the Platform enum. The old IG/TikTok-only accumulator
  // silently dropped YouTube and Facebook views from the per-platform chart
  // even though the posts were fetched.
  const viewsPerPlatform = { instagram: 0, tiktok: 0, youtube: 0, facebook: 0 };
  for (const pp of platformPosts) {
    if (pp.platform === "INSTAGRAM") viewsPerPlatform.instagram += pp.viewCount;
    else if (pp.platform === "TIKTOK") viewsPerPlatform.tiktok += pp.viewCount;
    else if (pp.platform === "YOUTUBE") viewsPerPlatform.youtube += pp.viewCount;
    else if (pp.platform === "FACEBOOK")
      viewsPerPlatform.facebook += pp.viewCount;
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

  // Post frequency (last 90 days) — one count per VIDEO (cross-platform
  // groups de-duped, dated by the group's earliest platform postedAt), from
  // the same PlatformPost lens as everything above. Previously counted only
  // Ripple-published ScheduledPosts by their updatedAt.
  const groupFirstPosted = new Map<string, Date>();
  for (const pp of platformPosts) {
    const groupKey = pp.unifiedVideoLink?.unifiedVideoId
      ? `u:${pp.unifiedVideoLink.unifiedVideoId}`
      : `s:${pp.id}`;
    const prev = groupFirstPosted.get(groupKey);
    if (!prev || pp.postedAt.getTime() < prev.getTime()) {
      groupFirstPosted.set(groupKey, pp.postedAt);
    }
  }
  const postsByDate = new Map<string, number>();
  const ninetyBound = ninetyDaysAgo.getTime();
  for (const firstPosted of groupFirstPosted.values()) {
    if (firstPosted.getTime() < ninetyBound) continue;
    const key = toDateKey(firstPosted);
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

  // Top 10 videos — ALL-TIME PlatformPosts by views. The old 90-day window
  // (plus a Ripple-only ScheduledPost fallback) made this table go empty for
  // creators whose synced posts were older than 90 days.
  const topVideos: TopVideo[] = platformPosts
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
 * DELETE /api/brand/creators/[id] — remove a creator from THIS brand's roster.
 *
 * Authorization: `requireBrandSession` resolves the OWNER (role=BRAND,
 * brandId===userId) OR a BrandTeamMember manager and returns the `brandId` they
 * control. Both owners and managers may remove a creator. A non-brand user → 403
 * (propagated). A COMMUNITY org (role=BRAND but orgType="COMMUNITY") must use its
 * own /api/community/creators/[id] route — asserted below.
 *
 * IDOR-safe: the removal is keyed on the session-derived `brandId` (NEVER a
 * request value) via {@link removeCreatorFromOrg}, so an actor can only remove a
 * creator who is a CURRENT member of THEIR OWN brand. A creatorId that is not a
 * member of this brand → 404 "Creator not found" (no existence leak), matching
 * the DELETE /api/brand/invites/[id] convention.
 *
 * Effect (see lib/remove-creator.ts): deletes the BrandMembership row, detaches
 * the creator's ConnectedAccounts attached to this brand's campaign
 * (disconnectedAt set + campaignId nulled), unlinks their brand campaigns (clears
 * brandId), removes their CreatorPayoutInfo for this brand, and cleans the
 * bidirectional cross-creator inspiration links — all inside one transaction and
 * scoped to THIS brand — so their views/earnings stop counting WITHOUT deleting
 * the creator's User/Video/PlatformPost data. Reversible by re-inviting.
 * Idempotent + concurrent-double-remove safe (deleteMany-based).
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  // Brand-ONLY: a COMMUNITY org is also role=BRAND. Force it to its own route so
  // the community-leader authorization gate applies (mirrors the impersonate
  // routes' split).
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community endpoint for community organizations" },
      { status: 403 },
    );
  }

  const { id: creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // The brand entity is never a member of itself; reject removing self/org id.
  if (creatorId === brand.brandId || creatorId === brand.userId) {
    return NextResponse.json(
      { error: "Cannot remove yourself" },
      { status: 400 },
    );
  }

  const result = await removeCreatorFromOrg(brand.brandId, creatorId);

  // Not a member of THIS brand (another org's creator, or already removed) →
  // 404 without leaking whether the user exists elsewhere.
  if (!result.removed) {
    return NextResponse.json(
      { error: "Creator not found in your roster" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    removed: true,
    detachedAccounts: result.detachedAccounts,
  });
}
