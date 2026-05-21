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

export const revalidate = 300; // cache 5 minutes — the library changes rarely

export async function GET() {
  try {
    const brands = await prisma.portfolioBrand.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, slug: true, logoPath: true, websiteUrl: true },
    });

    return NextResponse.json({
      brands: brands.map((b) => ({
        id: b.id,
        name: b.name,
        slug: b.slug,
        logoUrl: getPublicUrl(b.logoPath),
        websiteUrl: b.websiteUrl,
      })),
    });
  } catch (err) {
    console.error("[portfolio/brands] failed:", err);
    return NextResponse.json({ brands: [] }, { status: 500 });
  }
}
