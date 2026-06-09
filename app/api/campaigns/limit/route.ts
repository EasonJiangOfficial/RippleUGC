/**
 * GET /api/campaigns/limit — the signed-in user's campaign usage + plan cap.
 *
 * Returns { used, limit } where `limit` is null for unlimited (ADMIN). The
 * campaigns page uses this to render an accurate "{used}/{limit} campaigns
 * used" and to disable the create button at the cap — the previous UI
 * hardcoded a limit of 5, which was wrong for every plan (Free 1, Pro 3,
 * Max 10).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getCampaignLimit } from "@/lib/plan";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { used, limit } = await getCampaignLimit(userId!);
  return NextResponse.json({ used, limit });
}
