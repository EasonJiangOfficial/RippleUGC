import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { readCampaignIdParam } from "@/lib/community/dashboard/campaign-filter";
import { getCreatorPipeline } from "@/lib/dashboard/pipeline";

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) {
    error.headers.set("Cache-Control", "no-store");
    return error;
  }

  const pipeline = await getCreatorPipeline(userId!, {
    scopeOrgId,
    impersonating,
    campaignId: readCampaignIdParam(req.nextUrl.searchParams),
  });
  return NextResponse.json(pipeline, {
    headers: { "Cache-Control": "no-store" },
  });
}
