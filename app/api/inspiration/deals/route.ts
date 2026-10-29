/**
 * GET /api/inspiration/deals — the live brand UGC deals on Ripple, for the
 * Inspiration page's deal filter (lib/inspiration/brand-deals.ts). Pro-gated.
 *
 * The viewer's OWN deals still come from GET /api/campaigns (the planner's
 * authoritative list, which follows View-as); this list adds every live brand
 * deal the session user does not already hold. Session user only: under
 * View-as the page hides the filter.
 *
 * Response: { deals: [{ id, name, brandName | null }] }, sorted.
 */
import { NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
import { listLiveBrandDeals } from "@/lib/inspiration/brand-deals";

export async function GET() {
  const { userId, error } = await requireInspirationUser();
  if (error) return error;
  return NextResponse.json({ deals: await listLiveBrandDeals(userId!) });
}
