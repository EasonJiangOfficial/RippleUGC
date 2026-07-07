/**
 * GET /api/admin/ultra/brand-suggestions?creatorId= — ranked brand matches.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { rankBrandSuggestions } from "@/lib/ultra/brand-suggestions";

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const creatorId = new URL(req.url).searchParams.get("creatorId")?.trim();
  if (!creatorId) {
    return NextResponse.json({ error: "creatorId is required" }, { status: 400 });
  }

  const [creatorCampaigns, brandOrgs, brandCampaigns] = await Promise.all([
    prisma.campaign.findMany({
      where: { userId: creatorId, archivedAt: null },
      select: { name: true },
    }),
    prisma.user.findMany({
      where: { role: "BRAND", orgType: "BRAND" },
      select: { id: true, email: true, brandName: true },
    }),
    prisma.campaign.findMany({
      where: {
        brandId: { not: null },
        archivedAt: null,
        brand: { role: "BRAND", orgType: "BRAND" },
      },
      select: { brandId: true, name: true },
    }),
  ]);

  const campaignsByBrand = new Map<string, string[]>();
  for (const c of brandCampaigns) {
    if (!c.brandId) continue;
    const list = campaignsByBrand.get(c.brandId) ?? [];
    list.push(c.name);
    campaignsByBrand.set(c.brandId, list);
  }

  const suggestions = rankBrandSuggestions(
    creatorCampaigns.map((c) => c.name),
    brandOrgs.map((b) => ({
      brandId: b.id,
      brandName: b.brandName,
      email: b.email,
      campaignNames: campaignsByBrand.get(b.id) ?? [],
    })),
  );

  return NextResponse.json({ suggestions });
}
