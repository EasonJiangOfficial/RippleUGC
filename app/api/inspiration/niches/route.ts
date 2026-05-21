/**
 * GET /api/inspiration/niches — list niches for the public Inspiration page.
 * Pro-gated (PRO / ADMIN / active trial).
 */
import { NextResponse } from "next/server";
import { requireProUser } from "@/lib/plan";
import { listNiches } from "@/lib/inspiration/niches";

export async function GET() {
  const { error } = await requireProUser();
  if (error) return error;

  const niches = await listNiches();
  // Public consumers only need identity + counts for filter chips.
  return NextResponse.json({
    niches: niches.map((n) => ({
      id: n.id,
      name: n.name,
      slug: n.slug,
      popularCreatorCount: n.popularCreatorCount,
      trendingFormatCount: n.trendingFormatCount,
    })),
  });
}
