/**
 * GET /api/portfolio/connected/brands
 *
 * Session-authed. Auto-detects the brands the signed-in creator works with
 * (brand-sponsored campaigns their accounts belong to + BrandMemberships) so
 * the portfolio form's Brands step can pre-fill them.
 *
 * Returns only display-safe fields: name + whether a logo exists. The logo
 * itself is NEVER served from here — the form calls
 * `POST /api/portfolio/connected/brand-logo` which copies it into the
 * portfolio's own public asset space (the deployed static site must not
 * reference any private Ripple endpoint).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { detectCreatorBrands } from "@/lib/portfolio/detected-brands";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  try {
    const brands = await detectCreatorBrands(userId!);
    return NextResponse.json({
      brands: brands.map((b) => ({
        brandUserId: b.brandUserId,
        name: b.name,
        hasLogo: b.brandLogo != null,
      })),
    });
  } catch (err) {
    console.error("[portfolio/connected/brands] failed:", err);
    return NextResponse.json(
      { error: "Could not detect your brands." },
      { status: 500 },
    );
  }
}
