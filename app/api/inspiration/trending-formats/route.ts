/**
 * GET /api/inspiration/trending-formats?nicheId=&campaignId= — published
 * trending formats for the public Inspiration page. Pro-gated.
 *
 * `campaignId` is the page's UGC deal filter (lib/inspiration/deal-scope.ts).
 * Formats have no deal link, so a deal's formats are its NICHE's formats
 * (`resolveCampaignNicheId`); a deal with no niche has none. The response
 * names the niche it used (`nicheId`) so the section can ask for that niche's
 * live rankings. A deal the session user does not own is a 404.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
import { listPublishedTrendingFormats } from "@/lib/inspiration/trending-formats";
import { readDealScopeParam } from "@/lib/inspiration/deal-scope";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireInspirationUser();
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const deal = await readDealScopeParam(params, userId!);
  if (deal.error) return deal.error;
  if (deal.scope) {
    const nicheId = deal.scope.nicheId;
    if (!nicheId) return NextResponse.json({ formats: [], nicheId: null });
    const formats = await listPublishedTrendingFormats(nicheId);
    return NextResponse.json({ formats, nicheId });
  }

  const nicheId = params.get("nicheId")?.trim() || undefined;
  const formats = await listPublishedTrendingFormats(nicheId);
  return NextResponse.json({ formats, nicheId: nicheId ?? null });
}
