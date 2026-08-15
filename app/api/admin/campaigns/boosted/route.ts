/**
 * GET /api/admin/campaigns/boosted — the picker list for the admin
 * account-connect screen (app/admin/components/AdminBoostedAccountsTab.tsx).
 *
 * Every live BOOSTED campaign, with just enough to pick one: id, name, and
 * the owning creator's label. Admin-only.
 *
 * ⚠️ FAILS CLOSED TO EMPTY, NOT A 500. `BOOSTED_CAMPAIGN_WHERE` selects
 * `fulfilment`, which is a WRITTEN-BUT-UNAPPLIED migration
 * (prisma/migrations/20260809120000_v2_pricing_ladder) in every environment
 * today — selecting it throws P2022 at the database. `unavailable: true` is
 * how the screen tells an admin "we can't prove any campaign is boosted yet"
 * rather than rendering an empty list that looks identical to "nobody has
 * boosted anything".
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";

export interface BoostedCampaignListItem {
  readonly id: string;
  readonly name: string;
  readonly ownerLabel: string;
}

export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  try {
    const campaigns = await prisma.campaign.findMany({
      where: BOOSTED_CAMPAIGN_WHERE,
      select: {
        id: true,
        name: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { name: "asc" },
      take: 500,
    });
    const items: BoostedCampaignListItem[] = campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      ownerLabel: c.user.name || c.user.email,
    }));
    return NextResponse.json({ unavailable: false, campaigns: items });
  } catch {
    return NextResponse.json({ unavailable: true, campaigns: [] });
  }
}
