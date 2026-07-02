/**
 * GET /api/campaigns/joinable — open campaigns a creator can browse and join
 * (campaign overhaul Phase 2; plan: docs/plans/admin-campaigns-and-join.md).
 *
 * Returns MASTER campaigns flagged `isJoinable` (admin's OPEN join mode — no
 * invite code needed), minus any the creator already holds (exact
 * masterCampaignId link or active same-name campaign). Private brand
 * campaigns keep the existing CODE path (/api/campaigns/connect).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNumOrNull } from "@/lib/money";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const me = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!me || me.role !== "CREATOR") {
    // Brands/communities don't join campaigns — empty list, not an error.
    return NextResponse.json({ campaigns: [] });
  }

  const [openMasters, mine] = await Promise.all([
    prisma.campaign.findMany({
      where: {
        isJoinable: true,
        archivedAt: null,
        OR: [{ brandId: { not: null } }, { isMaster: true }],
      },
      select: {
        id: true,
        userId: true,
        brandId: true,
        isMaster: true,
        name: true,
        description: true,
        color: true,
        paymentPerVideo: true,
        cpmRate: true,
        cpmViewUnit: true,
        niche: { select: { id: true, name: true } },
        brand: { select: { brandName: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.campaign.findMany({
      where: { userId: userId!, archivedAt: null },
      select: { name: true, masterCampaignId: true },
    }),
  ]);

  const joinedMasterIds = new Set(
    mine.map((c) => c.masterCampaignId).filter(Boolean) as string[],
  );
  const myNames = new Set(mine.map((c) => c.name));

  const campaigns = openMasters
    // Branded masters live on the brand org; standalone masters carry isMaster.
    .filter((m) => m.isMaster || (m.brandId !== null && m.userId === m.brandId))
    // Skip ones the creator already holds (exact link or same-name active row
    // — joining again would just relink, confusing UX).
    .filter((m) => !joinedMasterIds.has(m.id) && !myNames.has(m.name))
    .map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      color: m.color,
      brandLabel: m.brand?.brandName || m.brand?.name || "Ripple campaign",
      niche: m.niche?.name ?? null,
      // Pay summary for the picker card (Decimal → number at the boundary).
      paymentPerVideo: toNumOrNull(m.paymentPerVideo),
      cpmRate: toNumOrNull(m.cpmRate),
      cpmViewUnit: m.cpmViewUnit,
    }));

  return NextResponse.json({ campaigns });
}
