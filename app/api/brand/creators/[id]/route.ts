/**
 * GET    /api/brand/creators/[id] — per-creator metrics for the brand UI
 * DELETE /api/brand/creators/[id] — remove a creator from THIS brand's roster
 *
 * GET stats aggregate over the MEMBER-VISIBILITY brand lens — the SAME post
 * set the creator-detail Videos ledger displays (GET .../videos): every
 * PlatformPost on the creator's currently-connected accounts that are
 * attached to THIS brand's campaign PLUS the member's personal-campaign /
 * no-campaign accounts (display data), with another brand's campaign
 * accounts excluded STRUCTURALLY (#244), `disconnectedAt: null`, and
 * `markedIrrelevantAt` posts dropped from every stat. ALL synced posts
 * count — not just videos published through Ripple.
 *
 * (Previously the stats were campaign-scope ONLY, so a member whose accounts
 * sat on their personal campaign showed videos in the ledger but EMPTY
 * hero numbers and charts here — the owner's "no data populated" report.)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";
import { memberVisibleAccountWhere } from "@/lib/brand/member-visibility";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { removeCreatorFromOrg } from "@/lib/remove-creator";
import { RemoveCreatorConflictError } from "@/lib/remove-creator-errors";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";
import { routeHandler } from "@/lib/api/json-boundary";
import { loadCreatorNowFacts } from "@/lib/org/creator-now";
import { TRACKER_PHASE_INCLUDE } from "@/lib/org/tracker";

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
  platformPostId: string;
  thumbnail: string | null;
  views: number;
  platform: string;
  publishedAt: string;
  permalinkUrl: string | null;
  username: string | null;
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
  // READ: any team member (owner OR manager) of the brand. Membership,
  // campaign and payment lookups all scope on the resolved brandId — NOT the
  // caller's userId (a team member's own id matches zero brand rows).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const { id: creatorId } = await params;

  // Must be a member of this brand
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    include: {
      creator: {
        select: { id: true, name: true, email: true, image: true },
      },
      // "Now" facts: status pill + tracker columns (scalars ride the include).
      status: { select: { id: true, label: true, color: true } },
      ...TRACKER_PHASE_INCLUDE,
    },
  });

  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your program" },
      { status: 404 },
    );
  }

  // Time windows
  const now = new Date();
  const ninetyDaysAgo = new Date(now);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
  const twelveMonthsAgo = new Date(now);
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

  // The MEMBER-VISIBILITY lens (shared where-builder): this brand's campaign
  // accounts + the member's UNATTACHED accounts + their personal-campaign
  // accounts. Another brand's campaign accounts are excluded structurally
  // (#244); disconnected accounts dropped. An account with no campaign is a
  // normal live connect, NOT an orphan — see lib/brand/member-visibility.ts.
  const visibleAccountWhere = memberVisibleAccountWhere(creatorId, brandId);

  const [
    connectedAccounts,
    platformPosts,
    payments,
    profileUrls,
  ] = await Promise.all([
    // Header accounts block + platform glyphs — the same visibility rule as
    // the stats below (an account on another brand's campaign must not even
    // reveal its existence here).
    prisma.connectedAccount.findMany({
      where: visibleAccountWhere,
      select: {
        id: true,
        platform: true,
        username: true,
        platformUserId: true,
        campaignId: true,
        needsReauthAt: true,
        campaign: { select: { id: true, name: true } },
      },
    }),
    // EVERY synced PlatformPost visible under the member rule, minus
    // marked-irrelevant posts. ALL-TIME, not 90-day-windowed.
    //
    // This route previously derived videoCount/totalViews from PUBLISHED
    // ScheduledPosts (Ripple-published only) and summed the vestigial
    // PostTarget.viewCount — so a creator whose posts were feed-synced from
    // their connected accounts (the normal case since full-history sync,
    // PR #329) showed 0 videos / 0 views. After that it scoped to the brand
    // campaign ONLY, so a member whose accounts live on their personal
    // campaign still charted empty even though the ledger listed their
    // videos (member visibility) — now both surfaces read the same lens.
    prisma.platformPost.findMany({
      where: {
        connectedAccount: visibleAccountWhere,
        // "Mark Irrelevant" (brand lens): disowned posts vanish from the
        // brand's totals / views-over-time / per-platform / top-videos stats.
        markedIrrelevantAt: null,
      },
      select: {
        id: true,
        platformPostId: true,
        platform: true,
        viewCount: true,
        mediaUrl: true,
        permalinkUrl: true,
        postedAt: true,
        mediaType: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
        connectedAccount: { select: { username: true } },
      },
    }),
    prisma.payment.findMany({
      where: {
        brandId,
        creatorId,
        status: { in: ["SENT", "CONFIRMED"] },
        createdAt: { gte: twelveMonthsAgo },
      },
      select: { amount: true, createdAt: true, sentAt: true, confirmedAt: true },
    }),
    // PUBLIC marketplace portfolio link for the header's "View portfolio ↗"
    // button — the same batch helper the brand ROSTER (GET /api/brand/creators)
    // and the community creator-detail route already use. Resolves to null
    // unless the creator is a non-hidden CREATOR with a marketplaceSlug.
    getPublicProfileUrls([creatorId]),
  ]);

  // Same post population as the roster chips/numbers: display-lens posts,
  // with the same cross-provider collapse the roster applies (PR #1496).
  // Without this, a dual-provider duplicate inflated the hero while the
  // roster (and the chips) counted the media once. Scope: THIS payload's
  // hero, chart and topVideos. The page's Top Videos grid (/top-videos ->
  // aggregateTopVideos) already collapses the same way; /latest-posts is a
  // raw, DB-paginated feed by design; /cadence and the /videos pay ledger do
  // not collapse duplicates yet.
  const uniquePosts = dedupePlatformPosts(platformPosts);

  // Base stats — total reach (every platform copy counts) + de-duped video
  // count (a cross-platform UnifiedVideo group counts ONCE), matching the
  // brand overview conventions (lib/brand/overview.ts rollupPosts).
  const totalViews = uniquePosts.reduce((sum, p) => sum + p.viewCount, 0);
  const videoCount = buildPlatformVideos(
    uniquePosts.map((p) => ({
      platform: p.platform as DashboardPlatform,
      unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    })),
  ).totalVideosDeduped;

  const allPaymentsAgg = await prisma.payment.aggregate({
    where: {
      brandId,
      creatorId,
      status: { in: ["SENT", "CONFIRMED"] },
    },
    _sum: { amount: true },
  });
  const totalPaid = toNum(allPaymentsAgg._sum.amount);

  const platformSet = new Set(connectedAccounts.map((a) => a.platform));

  // Views over time (last 90 days) — bucket the windowed slice of the
  // all-time post set by postedAt date.
  const recentPosts = uniquePosts.filter(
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
  for (const pp of uniquePosts) {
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
  for (const pp of uniquePosts) {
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
  const topVideos: TopVideo[] = uniquePosts
    .slice()
    .sort((a, b) => b.viewCount - a.viewCount)
    .slice(0, 10)
    .map((pp) => ({
      postId: pp.id,
      platformPostId: pp.platformPostId,
      // Self-healing (B4 residual-class fix): the RAW mediaUrl was served
      // here unwrapped — a signed IG/TikTok CDN thumbnail expires within
      // hours and this grid then rendered a permanently-broken image with NO
      // heal path at all (the community twin of this route already wraps
      // with selfHealingThumbUrl; this brand route did not). /api/thumbnail
      // re-fetches + persists a fresh URL on view, matching every other
      // Top-Videos surface in the app.
      thumbnail: selfHealingThumbUrl(pp.id, "PLATFORM_POST", pp.mediaUrl),
      views: pp.viewCount,
      platform: pp.platform,
      publishedAt: pp.postedAt.toISOString(),
      permalinkUrl: pp.permalinkUrl ?? null,
      username: pp.connectedAccount?.username ?? null,
    }));

  const resolvedImage = await resolveDisplayImage(membership.creator.image);
  // Working profile URL per account (YouTube channel id / TikTok permalink
  // handle) — the stored username 404s for YT/TikTok on its own.
  const accountProfileUrls = await buildProfileUrlMap(connectedAccounts);

  // Distinct campaigns this creator's visible accounts are attached to —
  // feeds the Top Videos / Latest Posts campaign filter on the detail page.
  const campaignOptions = Array.from(
    new Map(
      connectedAccounts
        .filter((a) => a.campaign)
        .map((a) => [a.campaign!.id, { id: a.campaign!.id, name: a.campaign!.name }]),
    ).values(),
  ).sort((a, b) => a.name.localeCompare(b.name));

  // "Now" facts (status, tracker, day N, roadmap, MEMBER check-in, 7d videos).
  // The 7d videos are the daily target calendar's own count, not this post set.
  const nowFacts = await loadCreatorNowFacts({
    orgId: brandId,
    creatorId,
    membership,
    orgKind: "BRAND",
    now,
  });
  const reauthHandles = new Set(
    connectedAccounts
      .filter((a) => a.needsReauthAt)
      .map((a) => `${a.platform}:${a.username}`),
  );

  return NextResponse.json({
    now: nowFacts,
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
      // Public marketplace profile (/creators/[slug]) when the creator is
      // listed, else null — mirrors the community creator-detail payload.
      publicProfileUrl: profileUrls.get(creatorId) ?? null,
      // Per-account handles (platform + username) so the page can render
      // clickable links to each connected social profile, not just glyphs.
      // Same visibility lens as the glyphs (visibleAccountWhere); deduped on
      // platform:username so a creator with two IG accounts shows both but a
      // dupe row doesn't double up.
      accounts: Array.from(
        new Map(
          connectedAccounts
            .filter((a) => a.username)
            .map((a) => [
              `${a.platform}:${a.username}`,
              {
                platform: a.platform,
                username: a.username as string,
                profileUrl: accountProfileUrls.get(a.id) ?? null,
                needsReauth: reauthHandles.has(`${a.platform}:${a.username}`),
              },
            ]),
        ).values(),
      ),
    },
    viewsOverTime,
    viewsPerPlatform,
    earningsPerMonth,
    postFrequency,
    topVideos,
    campaignOptions,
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
async function deleteHandler(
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

  // (J10-2) The removal tx holds the creator-lifecycle advisory lock for up to
  // 60s and can block behind a concurrent account-delete of the same creator. A
  // terminal interactive-transaction timeout is translated by the engine into a
  // typed RemoveCreatorConflictError — map it to a retryable 409 (mirrors the
  // reassign route's P2028→409) instead of letting routeHandler 500 it.
  let result;
  try {
    result = await removeCreatorFromOrg(brand.brandId, creatorId, brand.userId);
  } catch (err) {
    if (err instanceof RemoveCreatorConflictError) {
      return NextResponse.json(
        { error: "That removal timed out, please try again" },
        { status: 409 },
      );
    }
    throw err;
  }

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

export const DELETE = routeHandler("brand/creators/[id] DELETE", deleteHandler);
