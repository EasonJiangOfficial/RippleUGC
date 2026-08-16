/**
 * GET /api/inspiration/trending?nicheId=&recencyDays=&limit= — the velocity-
 * ranked "Trending Now" feed of discovered UGC videos. Pro-gated.
 *
 * Uses lib/inspiration/trending-feed.ts, NOT lib/inspiration/search.ts's
 * getTrendingFeed — see that module's doc comment for why (the fixed
 * primary+pad ranking lives there now; search.ts's copy is unedited/dead).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { getTrendingFeed } from "@/lib/inspiration/trending-feed";

export async function GET(req: NextRequest) {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const nicheId = params.get("nicheId")?.trim() || undefined;

  const recencyRaw = Number(params.get("recencyDays"));
  const recencyDays =
    Number.isFinite(recencyRaw) && recencyRaw > 0 ? Math.min(recencyRaw, 90) : undefined;

  const limitRaw = Number(params.get("limit"));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 60) : undefined;

  const items = await getTrendingFeed({ nicheId, recencyDays, limit });
  return NextResponse.json({ items });
}
