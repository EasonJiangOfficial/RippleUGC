import { NextResponse } from "next/server";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { previewCampaignBoost } from "@/lib/plan/boosted-campaign-billing";
import { isCreditExempt } from "@/lib/credits/debit";
import { resolveActingUserId } from "@/lib/community";

/** Quote a new deal before joining creates its replica. No campaign writes. */
export async function GET() {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;
  const preview = await previewCampaignBoost({ userId, plan, creditMetered: !trialFunded });
  // A full admin is never debited (lib/credits/debit.ts check 0a): the price
  // stands (the POST's accepted maximum), the shortfall that disables Boost
  // does not, and `unlimited` tells the wizard to say "Included for admins".
  return NextResponse.json(
    // Under a leader's "View as" this is the viewer's own exemption, not the
    // viewed creator's: never paint it onto their screens (same rule as
    // /api/credits/balance).
    (await isCreditExempt(userId)) && !(await resolveActingUserId(userId)).impersonating
      ? { ...preview, shortfallCredits: 0, unlimited: true }
      : preview,
  );
}
