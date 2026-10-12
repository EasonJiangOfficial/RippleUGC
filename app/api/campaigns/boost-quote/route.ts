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
  // stands (the POST's accepted maximum), the shortfall that disables Boost
  // does not, and `unlimited` tells the wizard to say "Included for admins".
  return NextResponse.json(
    (await isCreditExempt(userId))
      ? { ...preview, shortfallCredits: 0, unlimited: true }
      : preview,
  );
}
