/**
 * GET /api/inspiration/popular-creators?nicheId= — admin-curated popular
 * creators for the public Inspiration page. Pro-gated.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { listPopularCreators } from "@/lib/inspiration/popular-creators";

export async function GET(req: NextRequest) {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const nicheId = req.nextUrl.searchParams.get("nicheId")?.trim() || undefined;
  const creators = await listPopularCreators(nicheId);
  return NextResponse.json({ creators });
}
