/**
 * GET /api/inspiration/trending-formats?nicheId= — published trending formats
 * for the public Inspiration page. Pro-gated.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { listPublishedTrendingFormats } from "@/lib/inspiration/trending-formats";

export async function GET(req: NextRequest) {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const nicheId = req.nextUrl.searchParams.get("nicheId")?.trim() || undefined;
  const formats = await listPublishedTrendingFormats(nicheId);
  return NextResponse.json({ formats });
}
