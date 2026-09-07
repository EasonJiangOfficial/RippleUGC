/**
 * GET /api/portfolio/brands
 *
 * Public, no-auth. Returns the active admin-managed brand-logo library so the
 * form's brand step can offer logo autocomplete. Starts empty by design —
 * unknown brands fall back to a creator-uploaded logo.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";

/**
 * Never prerendered — cached at the edge instead.
 *
 * This used to be `export const revalidate = 300`, which made Next PRERENDER
 * the handler during `next build`: the `portfolioBrand.findMany()` below ran at
 * BUILD time, failing on Vercel Preview (no `DATABASE_URL`) and querying the
 * live database from a build box on Production. The failure was invisible
 * because the `catch` turned it into a 200-shaped 500 — which ISR then froze
 * into the build output, so every caller got `{ brands: [] }` for the first 5
 * minutes of the deployment.
 *
 * `force-dynamic` + an explicit `Cache-Control` keeps the identical 5-minute
 * cache (the CDN holds it, not the build), while the DB is only ever read in
 * response to a real request. Errors are no longer cached at all.
 */
export const dynamic = "force-dynamic";

/** Same 5 minutes the old `revalidate` gave, served from the CDN. */
const CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=600";

export async function GET() {
  try {
    const brands = await prisma.portfolioBrand.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, slug: true, logoPath: true, websiteUrl: true },
    });

    return NextResponse.json(
      {
        brands: brands.map((b) => ({
          id: b.id,
          name: b.name,
          slug: b.slug,
          logoUrl: getPublicUrl(b.logoPath),
          websiteUrl: b.websiteUrl,
        })),
      },
      { headers: { "Cache-Control": CACHE_CONTROL } },
    );
  } catch (err) {
    console.error("[portfolio/brands] failed:", err);
    return NextResponse.json({ brands: [] }, { status: 500 });
  }
}
