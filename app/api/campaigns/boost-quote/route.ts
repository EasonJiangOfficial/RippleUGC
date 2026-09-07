import { NextResponse } from "next/server";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { previewCampaignBoost } from "@/lib/plan/boosted-campaign-billing";

/** Quote a new deal before joining creates its replica. No campaign writes. */
export async function GET() {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;
  return NextResponse.json(await previewCampaignBoost({ userId, plan, creditMetered: !trialFunded }));
}
