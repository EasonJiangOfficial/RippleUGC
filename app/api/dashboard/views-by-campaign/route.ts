/**
 * GET /api/dashboard/views-by-campaign
 * Returns view count data grouped by campaign and date for line chart rendering.
 *
 * Query params:
 *   range - 7 | 30 | 90 (days, default 30)
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { scopeControlledCampaignIds } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import {
  utcDateKey,
  utcShortLabel,
  utcStartOfDayNDaysAgo,
} from "@/lib/date-utc";

const VALID_RANGES = new Set([7, 30, 90]);
const UNCATEGORIZED_ID = "uncategorized";
const UNCATEGORIZED_CAMPAIGN = {
  id: UNCATEGORIZED_ID,
  name: "Uncategorized",
  color: "#6b7280",
} as const;

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const rangeParam = Number(req.nextUrl.searchParams.get("range") ?? "30");
  const range = VALID_RANGES.has(rangeParam) ? rangeParam : 30;

  const startDate = utcStartOfDayNDaysAgo(range);

  // Fetch all platform posts within the date range for this user,
  // joining through ConnectedAccount to get campaign info.
  const allPosts = await prisma.platformPost.findMany({
    where: {
      // Exclude soft-disconnected accounts so their historical view
      // counts don't leak into the views-by-campaign chart.
      connectedAccount: { userId: userId!, disconnectedAt: null },
      postedAt: { gte: startDate },
    },
    select: {
      viewCount: true,
      postedAt: true,
      connectedAccount: {
        select: {
          campaign: {
            select: { id: true, name: true, color: true },
          },
        },
      },
    },
  });

  // Impersonation scope (TENANT-BOUND): under "View as" the chart must include
  // ONLY posts whose CAMPAIGN is owned by the bound org (`scopeOrgId`) — never
  // M's other-brand campaigns. Uncategorized (campaignless) posts have no owning
  // org, so they are dropped under impersonation (fail-closed). No-op /
  // byte-identical when not impersonating.
  const scopedCampaignIds = impersonating
    ? await scopeControlledCampaignIds(
        scopeOrgId!,
        allPosts
          .map((p) => p.connectedAccount.campaign?.id)
          .filter((c): c is string => c != null),
      )
    : null;
  const posts = scopedCampaignIds
    ? allPosts.filter(
        (p) =>
          p.connectedAccount.campaign != null &&
          scopedCampaignIds.has(p.connectedAccount.campaign.id),
      )
    : allPosts;

  // Build a map of campaign id -> campaign metadata
  const campaignMap = new Map<string, { id: string; name: string; color: string }>();

  // Aggregate views: key = "date|campaignId" -> sum of viewCount
  const viewsAgg = new Map<string, number>();

  for (const post of posts) {
    const campaign = post.connectedAccount.campaign;
    const campaignId = campaign?.id ?? UNCATEGORIZED_ID;

    if (!campaignMap.has(campaignId)) {
      campaignMap.set(
        campaignId,
        campaign ?? { ...UNCATEGORIZED_CAMPAIGN },
      );
    }

    const dateKey = utcDateKey(post.postedAt);
    const aggKey = `${dateKey}|${campaignId}`;
    viewsAgg.set(aggKey, (viewsAgg.get(aggKey) ?? 0) + post.viewCount);
  }

  // Build the full date range (fill zeros for missing days)
  const campaignIds = [...campaignMap.keys()];
  const data: Record<string, string | number>[] = [];

  for (let i = range; i >= 0; i--) {
    const day = utcStartOfDayNDaysAgo(i);
    const dateKey = utcDateKey(day);
    const label = utcShortLabel(day);

    const row: Record<string, string | number> = { date: label };
    for (const cid of campaignIds) {
      row[cid] = viewsAgg.get(`${dateKey}|${cid}`) ?? 0;
    }
    data.push(row);
  }

  const campaigns = campaignIds.map((id) => campaignMap.get(id)!);

  return NextResponse.json({ campaigns, data });
}
