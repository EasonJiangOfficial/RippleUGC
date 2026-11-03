/**
 * GET /api/campaigns/[id]/videos
 *
 * Returns all synced videos for this campaign's connected accounts.
 * Videos matched across platforms (via thumbnail matching) are grouped
 * into a single card with per-platform metrics. Unmatched videos appear
 * as standalone cards.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { sortVideosByMostRecentMatch } from "@/lib/matching/sort";
import { toNumOrNull } from "@/lib/money";
import { checkBudgetCapAlerts } from "@/lib/alerts/budget-cap/check";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { getSiteSettings } from "@/lib/site-settings";
import { dropCrossRailCopies } from "@/lib/finances/cross-rail-dedupe";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  // Verify campaign ownership and get its account IDs
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: {
      // brandId/userId/masterCampaignId feed the impersonation tenant guard below.
      brandId: true,
      userId: true,
      masterCampaignId: true,
      // Display surface (the campaign's video/post grid) — exclude
      // soft-disconnected accounts so a disconnected account's posts don't
      // keep showing as active campaign content forever. PlatformPost rows
      // persist across a disconnect for re-connect resync (see the dashboard
      // route's earnings-query comment), but they shouldn't render here any
      // more than they do on the dashboard's totals.
      connectedAccounts: { where: { disconnectedAt: null }, select: { id: true } },
      // Rate config + budgetCap — read-only inputs to the best-effort
      // budget-cap alert check below (lib/alerts/budget-cap/check.ts). Never
      // written here; the payout engine owns the actual pay math elsewhere.
      name: true,
      archivedAt: true,
      budgetCap: true,
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmTiers: true,
      cpmMode: true,
      cpmMinViews: true,
      // Per-campaign view-freeze override (null = inherit the site setting).
      // Resolved below and sent as `effectiveViewFreezeDays` — the campaign
      // page's "older videos / lifetime views" banner reads it.
      viewFreezeDays: true,
    },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read the synced videos + per-platform metrics of a campaign owned by ANOTHER
  // brand M belongs to. Admit iff the campaign's owning org === the bound org
  // (`scopeOrgId`). 404 (this route's not-owned style). No-op off-impersonation.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // The campaign's REAL counting window, campaign override over site setting.
  // app/campaigns/[id]/page.tsx has read this field since the banner shipped,
  // but nothing ever sent it, so the banner always fell through to its own
  // `resolveViewFreezeDays(campaign.viewFreezeDays, null)` — i.e. the hardcoded
  // 14-day default, which matches the rest of the system only while
  // `SiteSettings.viewFreezeDays` happens to equal 14. Sent on BOTH returns so
  // an empty-roster campaign still gets a truthful window.
  const effectiveViewFreezeDays = resolveViewFreezeDays(
    campaign.viewFreezeDays,
    (await getSiteSettings()).viewFreezeDays,
  );

  const accountIds = campaign.connectedAccounts.map((a) => a.id);
  if (accountIds.length === 0) {
    return NextResponse.json({ videos: [], effectiveViewFreezeDays });
  }

  // Get all platform posts for this campaign's accounts. A clip on both a
  // tracking-only handle row and the student's login row for the same account
  // is ONE video: the extra rail copy is dropped (D10, 2026-11-03).
  const allPosts = dropCrossRailCopies(await prisma.platformPost.findMany({
    where: { connectedAccountId: { in: accountIds } },
    orderBy: { postedAt: "desc" },
    select: {
      id: true,
      platform: true,
      connectedAccountId: true,
      permalinkUrl: true,
      excludeFromEarnings: true,
      markedIrrelevantAt: true,
      manualEarningsOverride: true,
      paymentPerVideoSnapshot: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      mediaType: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      connectedAccount: {
        select: { username: true, platform: true },
      },
      unifiedVideoLink: {
        select: { unifiedVideoId: true },
      },
    },
  }));

  // Group posts by UnifiedVideo ID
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

  // Build video cards
  const unsortedVideos = [
    // Matched groups
    ...[...groupedByUnified.entries()].map(([uvId, posts]) => {
      // `postedAt` on the group is the MAX across members — when a creator
      // posts to TikTok Monday and Instagram Wednesday, the card shows
      // "Wednesday" because that's the freshest platform appearance. This
      // mirrors the sort key (MAX) so the badge and the order stay in sync.
      const maxPostedAt = posts.reduce<Date | null>((acc, p) => {
        if (!p.postedAt) return acc;
        if (!acc || p.postedAt > acc) return p.postedAt;
        return acc;
      }, null);
      return {
        id: uvId,
        posts: posts.map((p) => ({
          id: p.id,
          platform: p.platform,
          platformPostId: p.platformPostId,
          caption: p.caption,
          mediaUrl: p.mediaUrl,
          viewCount: p.viewCount,
          likeCount: p.likeCount,
          commentCount: p.commentCount,
          postedAt: p.postedAt,
          username: p.connectedAccount.username,
        })),
        // A cross-posted video's figures are its BEST platform copy's, never the sum
        // (owner 2026-11-03; lib/org/video-group.ts). Field names kept for clients.
        totalViews: Math.max(0, ...posts.map((p) => p.viewCount)),
        totalLikes: Math.max(0, ...posts.map((p) => p.likeCount)),
        totalComments: Math.max(0, ...posts.map((p) => p.commentCount)),
        caption: posts.find((p) => p.caption)?.caption ?? null,
        mediaUrl: posts.find((p) => p.mediaUrl)?.mediaUrl ?? null,
        postedAt: maxPostedAt,
      };
    }),
    // Standalone singles
    ...standalonePosts.map((p) => ({
      id: p.id,
      posts: [{
        id: p.id,
        platform: p.platform,
        platformPostId: p.platformPostId,
        caption: p.caption,
        mediaUrl: p.mediaUrl,
        viewCount: p.viewCount,
        likeCount: p.likeCount,
        commentCount: p.commentCount,
        postedAt: p.postedAt,
        username: p.connectedAccount.username,
      }],
      totalViews: p.viewCount,
      totalLikes: p.likeCount,
      totalComments: p.commentCount,
      caption: p.caption,
      mediaUrl: p.mediaUrl,
      postedAt: p.postedAt,
    })),
  ];

  // Sort by MAX(member.postedAt) so the freshest cross-platform match wins
  // — see lib/matching/sort.ts for the rationale. Done in-memory after the
  // Prisma fetch; fine for typical campaign sizes (<500 cards). If a single
  // campaign ever grows beyond that, the cleaner path is a denormalized
  // `lastPostedAt` column on UnifiedVideo updated by the worker.
  const videos = sortVideosByMostRecentMatch(unsortedVideos);

  // Best-effort budget-cap spend-alert check (fail-soft — see check.ts doc).
  // Awaited so a serverless invocation doesn't get torn down mid-write, but
  // it can NEVER throw or delay the response with an error; a slow/failed
  // check only means "no alert fired this request", never a broken page.
  await checkBudgetCapAlerts(
    {
      id,
      name: campaign.name,
      brandId: campaign.brandId,
      archivedAt: campaign.archivedAt,
      budgetCap: toNumOrNull(campaign.budgetCap),
      paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonuses: (campaign.viewBonuses as { views: number; bonus: number }[] | null) ?? [],
      viewBonusMode: campaign.viewBonusMode,
      cpmRate: toNumOrNull(campaign.cpmRate),
      cpmViewUnit: campaign.cpmViewUnit,
      cpmCapViews: campaign.cpmCapViews,
      cpmTiers: (campaign.cpmTiers as { views: number; ratePerUnit: number }[] | null) ?? [],
      cpmMode: campaign.cpmMode,
      cpmMinViews: campaign.cpmMinViews,
    },
    videos.map((v) => ({
      postedAt: v.postedAt,
      posts: v.posts.map((p) => ({ platform: p.platform, viewCount: p.viewCount })),
    })),
  );

  return NextResponse.json({ videos, effectiveViewFreezeDays });
}
