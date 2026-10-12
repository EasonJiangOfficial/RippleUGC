import { NextResponse } from "next/server";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { previewCampaignBoost } from "@/lib/plan/boosted-campaign-billing";
import { isCreditExempt } from "@/lib/credits/debit";

/** Quote a new deal before joining creates its replica. No campaign writes. */
export async function GET() {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;
  const preview = await previewCampaignBoost({ userId, plan, creditMetered: !trialFunded });
  // A full admin is never debited (lib/credits/debit.ts check 0a): the price
  // stands, the shortfall that disables Boost does not.
  return NextResponse.json(
    preview.shortfallCredits > 0 && (await isCreditExempt(userId))
      ? { ...preview, shortfallCredits: 0 }
      : preview,
  );
}
