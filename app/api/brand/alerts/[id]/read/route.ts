/**
 * POST /api/brand/alerts/[id]/read — mark one creator trend alert read.
 *
 * Idempotent: a second POST still returns `{ success: true }` and leaves the
 * original `readAt` untouched. A row belonging to another org (or no row at
 * all) is a 404 — foreign ids must look exactly like missing ones (no
 * existence leak). COMMUNITY orgs are rejected 403 (their surface is
 * /api/community/alerts).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community/gating";
import { markOrgTrendAlertRead } from "@/lib/alerts/org-trend-feed";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const blocked = await blockIfCommunityOrg(brand.brandId);
  if (blocked) return blocked;

  const { id } = await params;
  const result = await markOrgTrendAlertRead(brand.brandId, id);
  if (result === "not-found") {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}

export const POST = withJsonErrorBoundary("brand/alerts/[id]/read POST", postHandler);
