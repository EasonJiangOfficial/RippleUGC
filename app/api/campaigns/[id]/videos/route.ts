/**
 * GET /api/campaigns/[id]/videos
 *
 * Returns all synced videos for this campaign's connected accounts.
 * Posts of one video are grouped into a single card with per-platform
 * metrics, by `groupSameVideo` (lib/org/video-group.ts): the SAME grouping
 * the coach Videos card uses. Unmatched videos appear as standalone cards.
 *
 * Pay is not touched here. The budget-cap alert at the bottom still reads the
 * UnifiedVideo-only groups it always read (`budgetVideos`), so a grouping
 * change on the card can never move a spend figure or fire an alert.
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
import { SAME_VIDEO_SELECT, groupSameVideoRows } from "@/lib/org/same-video-rows";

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
      // Every grouping edge groupSameVideo joins on (clip, post id, UnifiedVideo,
      // scheduled post); the explicit keys below only add what the card shows.
      ...SAME_VIDEO_SELECT,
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
        select: { username: true, platform: true, userId: true, campaignId: true },
      },
    },
  }));

  // One card per VIDEO, grouped by groupSameVideo (the coach card's grouper).
  // A card's figures are its best platform copy's (max, never a sum); `posts`
  // lists one row per platform copy, in the read order. The id stays what the
  // [videoId] route resolves: the UnifiedVideo id when a member has one, else
  // the representative post id.
  const readOrder = new Map(allPosts.map((p, i) => [p.id, i]));
  const unifiedIdOf = new Map(
    allPosts.flatMap((p) => (p.unifiedVideoLink ? [[p.id, p.unifiedVideoLink.unifiedVideoId] as const] : [])),
  );
  const unsortedVideos = groupSameVideoRows(allPosts).map((g) => {
    const members = g.clips
      .map((c) => c.raw)
      .sort((a, b) => readOrder.get(a.id)! - readOrder.get(b.id)!);
    const unifiedIds = g.memberIds.flatMap((id) => unifiedIdOf.get(id) ?? []).sort();
    // `postedAt` on the card is the MAX across members: a creator who posts to
    // TikTok Monday and Instagram Wednesday sees "Wednesday", the freshest
    // platform appearance. It mirrors the sort key (MAX) so badge and order agree.
    const maxPostedAt = g.memberPostedAt.reduce<Date | null>(
      (acc, d) => (!acc || d > acc ? d : acc),
      null,
    );
    return {
      id: unifiedIds[0] ?? g.representative.id,
      posts: members.map((p) => ({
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
      totalViews: g.totals.views,
      totalLikes: g.totals.likes,
      totalComments: g.totals.comments,
      caption: members.find((p) => p.caption)?.caption ?? null,
      mediaUrl: members.find((p) => p.mediaUrl)?.mediaUrl ?? null,
      postedAt: maxPostedAt,
    };
  });

  // PAY-ADJACENT, UNCHANGED: the groups the budget-cap spend check has always
  // read (UnifiedVideo only; a lone post is its own group). Do not feed it the
  // card groups above: that would move spend figures when grouping changes.
  const budgetGroups = new Map<string, { postedAt: Date | null; posts: { platform: string; viewCount: number }[] }>();
  for (const p of allPosts) {
    const key = p.unifiedVideoLink ? `uv:${p.unifiedVideoLink.unifiedVideoId}` : `post:${p.id}`;
    const g = budgetGroups.get(key) ?? { postedAt: null, posts: [] };
    if (p.postedAt && (!g.postedAt || p.postedAt > g.postedAt)) g.postedAt = p.postedAt;
    g.posts.push({ platform: p.platform, viewCount: p.viewCount });
    budgetGroups.set(key, g);
  }
  const budgetVideos = [...budgetGroups.values()];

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
    budgetVideos,
  );

  return NextResponse.json({ videos, effectiveViewFreezeDays });
}
