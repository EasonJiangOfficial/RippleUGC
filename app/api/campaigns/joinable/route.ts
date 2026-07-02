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
  // Only hide a master whose same name is ALREADY grouped under some master.
  // An UNLINKED same-name campaign must still surface the open master so
  // joining can LINK it (join-campaign relinks a same-name active row) — the
  // common case, since a group is built FROM existing same-name campaigns.
  // (Was: any same-name campaign hid the master, so a creator who made their
  // own "Lift Off" never saw it in browse-to-join. Owner report 2026-07-02.)
  const linkedNames = new Set(
    mine.filter((c) => c.masterCampaignId).map((c) => c.name),
  );

  const campaigns = openMasters
    // Branded masters live on the brand org; standalone masters carry isMaster.
    .filter((m) => m.isMaster || (m.brandId !== null && m.userId === m.brandId))
    // Skip masters the creator already holds (exact link), already grouped a
    // same-name campaign into, or OWNS themselves (admins own standalone
    // masters — joining your own master would relink it to itself).
    .filter(
      (m) =>
        m.userId !== userId &&
        !joinedMasterIds.has(m.id) &&
        !linkedNames.has(m.name),
    )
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
