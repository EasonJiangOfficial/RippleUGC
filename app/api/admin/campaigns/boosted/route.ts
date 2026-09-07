/**
 * GET /api/admin/campaigns/boosted — the picker list for the admin
 * account-connect screen (app/admin/components/AdminBoostedAccountsTab.tsx).
 *
 * Every BOOSTED campaign — LIVE *AND* ARCHIVED — with just enough to pick one:
 * id, name, the owning creator's label, and whether it is archived. Admin-only.
 *
 * ⛳ IT DELIBERATELY DOES NOT USE THE MONEY PREDICATE (owner ruling 2026-09-06).
 * This list used `BOOSTED_CAMPAIGN_WHERE`, which carries `archivedAt: null`, so
 * archiving a boosted deal made it VANISH from the admin screen. Archiving hides
 * a deal from its creator; it does not hand the partner-run accounts back, and
 * staff still own those handles. The list now reads
 * {@link BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE} (`fulfilment` alone) and marks each
 * row with `archived` so an admin can tell the two apart at a glance — archived
 * rows sort LAST and never merge into a live count. Billing and entitlement keep
 * `BOOSTED_CAMPAIGN_WHERE`, unchanged.
 *
 * ⚠️ FAILS CLOSED TO EMPTY, NOT A 500. Either predicate selects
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
import { BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE } from "@/lib/plan/boosted-campaigns";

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
  /**
   * ⛳ `true` = this boosted deal is ARCHIVED (owner ruling 2026-09-06). It is no
   * longer charged and no longer eats a plan-included slot, but its partner-run
   * accounts are still attached until staff detach them — which is exactly why
   * it must stay on this list instead of disappearing. Rendered as an explicit
   * "Archived" badge; ⛔ never fold an archived row into a live count.
   */
  readonly archived: boolean;
}

export async function GET() {
  const { error } = await requireAdmin("page:boosted-accounts");
  if (error) return error;

  try {
    const campaigns = await prisma.campaign.findMany({
      where: BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE,
      select: {
        id: true,
        name: true,
        archivedAt: true,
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

    const items: BoostedCampaignListItem[] = campaigns
      .map((c) => ({
        id: c.id,
        name: c.name,
        ownerLabel: c.user.name || c.user.email,
        ownerEmail: c.user.email,
        needsAttach:
          liveAttachedCampaignIds === null ? null : !liveAttachedCampaignIds.has(c.id),
        archived: c.archivedAt != null,
      }))
      // LIVE FIRST, archived last, name order preserved inside each group
      // (Array#sort is stable). Kept in JS rather than a NULLS-FIRST `orderBy`
      // so the fake/mocked Prisma clients the route's tests drive do not have to
      // implement null ordering. ponytail: the `take: 500` above is still a flat
      // cap over both groups — if archived deals ever crowd out live ones, split
      // this into two capped queries rather than raising the take.
      .sort((a, b) => Number(a.archived) - Number(b.archived));
    return NextResponse.json({ unavailable: false, campaigns: items });
  } catch {
    return NextResponse.json({ unavailable: true, campaigns: [] });
  }
}
