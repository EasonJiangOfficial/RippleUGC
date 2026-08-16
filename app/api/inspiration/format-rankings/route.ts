/**
 * GET /api/inspiration/format-rankings?nicheId= — enriched-format rankings for
 * a niche, ranked by mean trendScore. Powers the trendScore / rising badges on
 * the format cards. Pro-gated.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { rankFormatsForNiche } from "@/lib/inspiration/trends";

export async function GET(req: NextRequest) {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const nicheId = req.nextUrl.searchParams.get("nicheId")?.trim();
  if (!nicheId) {
    return NextResponse.json(
      { error: "nicheId is required" },
      { status: 400 },
    );
  }

  const rankings = await rankFormatsForNiche(nicheId);
  return NextResponse.json({ rankings });
}
