/**
 * GET /api/marketplace/saved/slugs — DISABLED (owner directive 2026-07-17).
 *
 * Hydrated the /marketplace directory's Save toggle, which has been taken down.
 * Now returns 404. The original implementation is preserved (commented) below —
 * restore by deleting the disabled GET and un-commenting the block (strip the
 * leading "// ").
 */
import { NextResponse } from "next/server";

export function GET(): NextResponse {
  return new NextResponse("Not Found", { status: 404 });
}

// ----------------------------------------------------------------------------
// ORIGINAL IMPLEMENTATION (disabled — restore by un-commenting) ---------------
// ----------------------------------------------------------------------------
// import { NextResponse } from "next/server";
// import { requireBrandSession } from "@/lib/brand-auth";
// import { getSavedCreatorSlugs } from "@/lib/marketplace/saved";
//
// export async function GET() {
//   const brand = await requireBrandSession();
//   // Not a brand (logged-out or a non-brand role) → empty, never an error. The
//   // public directory hydrates from this for EVERY viewer.
//   if (brand.error) return NextResponse.json({ slugs: [] });
//
//   const slugs = await getSavedCreatorSlugs(brand.brandId);
//   return NextResponse.json({ slugs });
// }
