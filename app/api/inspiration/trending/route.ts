/**
 * GET /api/inspiration/trending?nicheId=&campaignId=&recencyDays=&limit= — the
 * velocity-ranked "Trending Now" feed of discovered UGC videos. Pro-gated.
 *
 * `campaignId` is the page's UGC deal filter (lib/inspiration/deal-scope.ts):
 * only popular creators attached to that deal or its master. The deal
 * overrides the niche. A deal the session user does not own is a 404.
 *
 * Uses lib/inspiration/trending-feed.ts, NOT lib/inspiration/search.ts's
 * getTrendingFeed — see that module's doc comment for why (the fixed
 * primary+pad ranking lives there now; search.ts's copy is unedited/dead).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
import { getTrendingFeed } from "@/lib/inspiration/trending-feed";
import { readDealScopeParam } from "@/lib/inspiration/deal-scope";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireInspirationUser();
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const deal = await readDealScopeParam(params, userId!);
  if (deal.error) return deal.error;
  const nicheId = deal.scope
    ? undefined
    : params.get("nicheId")?.trim() || undefined;

  const recencyRaw = Number(params.get("recencyDays"));
  const recencyDays =
    Number.isFinite(recencyRaw) && recencyRaw > 0
      ? Math.min(recencyRaw, 90)
      : undefined;

  const limitRaw = Number(params.get("limit"));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(limitRaw, 60)
      : undefined;

  const items = await getTrendingFeed({
    nicheId,
    recencyDays,
    limit,
    ...(deal.scope ? { campaignIds: deal.scope.campaignIds } : {}),
  });
  return NextResponse.json({ items });
}
