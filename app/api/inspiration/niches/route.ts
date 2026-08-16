/**
 * GET /api/inspiration/niches — list niches for the public Inspiration page.
 * Pro-gated (PRO / ADMIN / active trial).
 */
import { NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { listNiches } from "@/lib/inspiration/niches";

export async function GET() {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const niches = await listNiches();
  // Public consumers only need identity + counts for filter chips. The pill
  // badges deliberately exclude EXPERIMENTAL-kind tags, so the
  // `trendingFormatCount` returned here is the CURRENT-only count — the
  // existing field name keeps the client surface stable (see
  // `InspirationCreatorsPage.tsx`). The admin route at /api/admin/niches
  // returns the full combined count for usage tracking.
  return NextResponse.json({
    niches: niches.map((n) => ({
      id: n.id,
      name: n.name,
      slug: n.slug,
      popularCreatorCount: n.popularCreatorCount,
      trendingFormatCount: n.currentTrendingFormatCount,
    })),
  });
}
