import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { readCampaignIdParam } from "@/lib/community/dashboard/campaign-filter";
import { getCreatorPipeline } from "@/lib/dashboard/pipeline";
import { PIPELINE_NO_DEAL_ID } from "@/lib/dashboard/pipeline-types";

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

  const campaignId = readCampaignIdParam(req.nextUrl.searchParams);
  const pipeline = await getCreatorPipeline(userId!, {
    scopeOrgId,
    impersonating,
    // "none" is this route's own sentinel for campaignless rows.
    campaignId: campaignId === PIPELINE_NO_DEAL_ID ? null : campaignId,
  });
  return NextResponse.json(pipeline, {
    headers: { "Cache-Control": "no-store" },
  });
}
