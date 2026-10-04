/**
 * GET /api/admin/campaigns/boosted — the picker list for the admin
 * account-connect screen (app/admin/components/AdminBoostedAccountsTab.tsx).
 *
 * Every BOOSTED campaign, live or archived, plus NORMAL campaigns with a
 * current partner account or a live admin binding. Admin-only. NORMAL rows
 * are for review and never change billing, fulfilment, or publishing.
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
 * If the primary Boosted query fails, unavailable=true distinguishes it from
 * an empty list. If a review source fails, Boosted rows remain visible and
 * linksUnavailable=true warns that review rows may be incomplete.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
// Opted in to the SCOPED admin layer (owner 2026-08-26): a partner admin
// holding BOOSTED_CAMPAIGNS manages this queue. Full admins are unaffected.
import { BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE } from "@/lib/plan/boosted-campaigns";
import { loadSwelloLinkStatesForAdmin } from "@/lib/swello/account-capability";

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
  /** Current fulfilment, not a claim about the attached account's history. */
  readonly boosted: boolean;
  readonly hasLivePartnerAccount: boolean;
  readonly hasAdminBinding: boolean;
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
  /**
   * A LIVE Boosted deal whose partner accounts cannot post yet (2026-10-03: five
   * deals sat like this, creators saw only "unavailable"). Same predicate as the
   * composer (`loadSwelloLinkStates`). `needs_creator_link` = no non-revoked
   * creator link; `needs_adoption` = linked, but some accounts are not adopted.
   * null = fine, archived, no partner accounts, or unreadable.
   */
  readonly swelloSetup: "needs_creator_link" | "needs_adoption" | null;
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
      take: 501,
    });

    // Each link source is independent: legacy PARTNER accounts can exist with
    // no audit row, and an audit row can outlast its linked account.
    let liveAttachedCampaignIds: Set<string> | null;
    try {
      const rows = await prisma.adminAccountConnection.findMany({
        where: { detachedAt: null },
        select: { campaignId: true },
        distinct: ["campaignId"],
      });
      liveAttachedCampaignIds = new Set(rows.map((r) => r.campaignId));
    } catch {
      liveAttachedCampaignIds = null;
    }

    let livePartnerCampaignIds: Set<string> | null;
    let livePartnerAccounts: { id: string; campaignId: string | null }[] = [];
    try {
      livePartnerAccounts = await prisma.connectedAccount.findMany({
        where: { provider: "PARTNER", disconnectedAt: null, campaignId: { not: null } },
        select: { id: true, campaignId: true },
      });
      livePartnerCampaignIds = new Set(livePartnerAccounts.flatMap(row => row.campaignId ? [row.campaignId] : []));
    } catch {
      livePartnerCampaignIds = null;
    }

    // Which live Boosted deals cannot post yet, and the missing admin step.
    const swelloSetup = new Map<string, "needs_creator_link" | "needs_adoption">();
    try {
      const liveBoosted = new Set(campaigns.filter(c => !c.archivedAt).map(c => c.id));
      const accounts = livePartnerAccounts.filter(a => a.campaignId && liveBoosted.has(a.campaignId));
      const states = await loadSwelloLinkStatesForAdmin(accounts.map(a => a.id));
      const blocked = new Set(accounts.filter(a => states.get(a.id) === "not_linked").map(a => a.campaignId!));
      if (blocked.size) {
        const linked = new Set((await prisma.swelloCreatorMapping.findMany({ where: { campaignId: { in: [...blocked] }, revokedAt: null }, select: { campaignId: true } })).map(m => m.campaignId));
        for (const id of blocked) swelloSetup.set(id, linked.has(id) ? "needs_adoption" : "needs_creator_link");
      }
    } catch {
      swelloSetup.clear();
    }

    // A live admin binding can outlast Boosted fulfilment. Keep those NORMAL
    // deals visible for staff review without changing their fulfilment or
    // opening any Boosted-only controls.
    const boostedIds = new Set(campaigns.map(c => c.id));
    const reviewIds = [...new Set([...(liveAttachedCampaignIds ?? []), ...(livePartnerCampaignIds ?? [])])]
      .filter(id => !boostedIds.has(id));
    let reviewQueryUnavailable = false;
    let normalCampaigns: typeof campaigns = [];
    if (reviewIds.length) {
      try {
        normalCampaigns = await prisma.campaign.findMany({
          where: { id: { in: reviewIds }, fulfilment: "NORMAL" },
          select: { id: true, name: true, archivedAt: true, user: { select: { name: true, email: true } } },
          orderBy: { name: "asc" },
          take: 501,
        });
      } catch {
        reviewQueryUnavailable = true;
      }
    }
    const truncated = campaigns.length > 500 || normalCampaigns.length > 500;
    const items: BoostedCampaignListItem[] = [...campaigns.slice(0, 500).map(c => ({ ...c, boosted: true })),
      ...normalCampaigns.slice(0, 500).map(c => ({ ...c, boosted: false }))]
      .map((c) => ({
        id: c.id,
        name: c.name,
        ownerLabel: c.user.name || c.user.email,
        ownerEmail: c.user.email,
        boosted: c.boosted,
        hasLivePartnerAccount: livePartnerCampaignIds?.has(c.id) ?? false,
        hasAdminBinding: liveAttachedCampaignIds?.has(c.id) ?? false,
        needsAttach: !c.boosted ? false : liveAttachedCampaignIds === null ? null : !liveAttachedCampaignIds.has(c.id),
        archived: c.archivedAt != null,
        swelloSetup: c.boosted ? swelloSetup.get(c.id) ?? null : null,
      }))
      // LIVE FIRST, archived last, name order preserved inside each group
      // (Array#sort is stable). Kept in JS rather than a NULLS-FIRST `orderBy`
      // so the fake/mocked Prisma clients the route's tests drive do not have to
      // implement null ordering. ponytail: the `take: 500` above is still a flat
      // cap over both groups — if archived deals ever crowd out live ones, split
      // this into two capped queries rather than raising the take.
      .sort((a, b) => Number(a.archived) - Number(b.archived) || Number(b.boosted) - Number(a.boosted));
    return NextResponse.json({ unavailable: false, campaigns: items, truncated, linksUnavailable: liveAttachedCampaignIds === null || livePartnerCampaignIds === null || reviewQueryUnavailable });
  } catch {
    return NextResponse.json({ unavailable: true, campaigns: [] });
  }
}
