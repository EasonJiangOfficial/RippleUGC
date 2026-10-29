/**
 * GET /api/inspiration/popular-creators?nicheId=&campaignId= — admin-curated
 * popular creators for the public Inspiration page. Pro-gated.
 *
 * `campaignId` is the page's UGC deal filter (lib/inspiration/deal-scope.ts):
 * only creators attached to that deal or its master. Strict, and it overrides
 * the niche. A deal the session user does not own is a 404.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
import { listPopularCreators } from "@/lib/inspiration/popular-creators";
import { readDealScopeParam } from "@/lib/inspiration/deal-scope";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireInspirationUser();
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const deal = await readDealScopeParam(params, userId!);
  if (deal.error) return deal.error;
  if (deal.scope) {
    const creators = await listPopularCreators(undefined, {
      campaignIds: deal.scope.campaignIds,
    });
    return NextResponse.json({ creators });
  }

  const nicheId = params.get("nicheId")?.trim() || undefined;
  const creators = await listPopularCreators(nicheId);
  return NextResponse.json({ creators });
}
