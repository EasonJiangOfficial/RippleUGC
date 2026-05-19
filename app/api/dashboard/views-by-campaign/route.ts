/**
 * GET /api/dashboard/views-by-campaign
 * Returns view count data grouped by campaign and date for line chart rendering.
 *
 * Query params:
 *   range - 7 | 30 | 90 (days, default 30)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

dayjs.extend(utc);

const VALID_RANGES = new Set([7, 30, 90]);
const UNCATEGORIZED_ID = "uncategorized";
const UNCATEGORIZED_CAMPAIGN = {
  id: UNCATEGORIZED_ID,
  name: "Uncategorized",
  color: "#6b7280",
} as const;

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rangeParam = Number(req.nextUrl.searchParams.get("range") ?? "30");
  const range = VALID_RANGES.has(rangeParam) ? rangeParam : 30;

  const startDate = dayjs.utc().subtract(range, "day").startOf("day").toDate();

  // Fetch all platform posts within the date range for this user,
  // joining through ConnectedAccount to get campaign info.
  const posts = await prisma.platformPost.findMany({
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

    const dateKey = dayjs.utc(post.postedAt).format("YYYY-MM-DD");
    const aggKey = `${dateKey}|${campaignId}`;
    viewsAgg.set(aggKey, (viewsAgg.get(aggKey) ?? 0) + post.viewCount);
  }

  // Build the full date range (fill zeros for missing days)
  const campaignIds = [...campaignMap.keys()];
  const data: Record<string, string | number>[] = [];

  for (let i = range; i >= 0; i--) {
    const day = dayjs.utc().subtract(i, "day");
    const dateKey = day.format("YYYY-MM-DD");
    const label = day.format("MMM D");

    const row: Record<string, string | number> = { date: label };
    for (const cid of campaignIds) {
      row[cid] = viewsAgg.get(`${dateKey}|${cid}`) ?? 0;
    }
    data.push(row);
  }

  const campaigns = campaignIds.map((id) => campaignMap.get(id)!);

  return NextResponse.json({ campaigns, data });
}
