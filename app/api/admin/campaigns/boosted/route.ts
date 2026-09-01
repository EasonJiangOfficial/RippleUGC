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
// Opted in to the SCOPED admin layer (owner 2026-08-26): a partner admin
// holding BOOSTED_CAMPAIGNS manages this queue. Full admins are unaffected.
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";

export interface BoostedCampaignListItem {
  readonly id: string;
  readonly name: string;
  /** Display name, falling back to the email when the creator never set one. */
  readonly ownerLabel: string;
  /**
   * ⛳ THE EMAIL, ALWAYS, AND SEPARATE FROM {@link ownerLabel}. Owner
   * 2026-08-31: *"for each boosted campaigns it should list the creator who
   * owns it"*. `ownerLabel` alone could not answer that — it collapses to the
   * email only when a name is MISSING, so a named creator rendered as a
   * display name with no way to reach or disambiguate them. This is the field
   * that makes a boosted row actionable.
   */
  readonly ownerEmail: string;
  /**
   * `true` = boosted AND zero LIVE `AdminAccountConnection` rows — the "needs
   * attach" signal audit 2.4 asks for. `false` = at least one live
   * admin-attached account exists. `null` = the attach state could NOT be
   * read (⚠️ `AdminAccountConnection` is a written-but-UNAPPLIED migration in
   * every environment today — see admin-connect.ts) — this must render as
   * "cannot tell" and MUST NOT be treated as `false`. Reporting "nothing
   * needs attention" when the truth is "unreadable" is exactly the failure
   * mode this field exists to avoid.
   */
  readonly needsAttach: boolean | null;
}

export async function GET() {
  const { error } = await requireAdmin("page:boosted-accounts");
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

    // A SEPARATE try/catch from the campaigns query above: AdminAccountConnection
    // being unreadable must not turn a working boosted-campaign list into a
    // 500, and a working campaign list must not turn AdminAccountConnection's
    // absence into a silent "nobody needs attaching" — see needsAttach's
    // doc comment. `null` here is load-bearing.
    let liveAttachedCampaignIds: Set<string> | null;
    try {
      const rows = await prisma.adminAccountConnection.findMany({
        where: { campaignId: { in: campaigns.map((c) => c.id) }, detachedAt: null },
        select: { campaignId: true },
        distinct: ["campaignId"],
      });
      liveAttachedCampaignIds = new Set(rows.map((r) => r.campaignId));
    } catch {
      liveAttachedCampaignIds = null;
    }

    const items: BoostedCampaignListItem[] = campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      ownerLabel: c.user.name || c.user.email,
      ownerEmail: c.user.email,
      needsAttach:
        liveAttachedCampaignIds === null ? null : !liveAttachedCampaignIds.has(c.id),
    }));
    return NextResponse.json({ unavailable: false, campaigns: items });
  } catch {
    return NextResponse.json({ unavailable: true, campaigns: [] });
  }
}
