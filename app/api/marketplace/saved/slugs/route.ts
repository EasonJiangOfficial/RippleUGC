/**
 * GET /api/marketplace/saved/slugs — the set of creator slugs the current brand
 * has shortlisted, for hydrating the directory's Save toggle (which cards show
 * as "Saved" on load).
 *
 * Returns `{ slugs: [] }` with a 200 for a logged-out / non-brand viewer (NOT a
 * 401): the public directory calls this on mount for every visitor, so a
 * non-brand viewer simply gets an empty set and renders no active state — the
 * endpoint never errors the public page. Only an authenticated brand gets its
 * real shortlist slugs.
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { getSavedCreatorSlugs } from "@/lib/marketplace/saved";

export async function GET() {
  const brand = await requireBrandSession();
  // Not a brand (logged-out or a non-brand role) → empty, never an error. The
  // public directory hydrates from this for EVERY viewer.
  if (brand.error) return NextResponse.json({ slugs: [] });

  const slugs = await getSavedCreatorSlugs(brand.brandId);
  return NextResponse.json({ slugs });
}
