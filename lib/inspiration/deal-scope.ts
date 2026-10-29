/**
 * The Inspiration page's UGC deal filter: one resolver for the three discovery
 * routes (`/api/inspiration/{trending,popular-creators,trending-formats}`).
 *
 * Owner, 2026-10-28: *"for sorting videos on the inspiration page, allow it to
 * be per UGC deal. Same with the creators section."* "Sort" is a deal FILTER,
 * the 2026-07-28 precedent (components/dashboard/RangeControls.tsx
 * `CampaignFilterSelect`).
 *
 * ─── Who may scope to which deal ───────────────────────────────────────────
 * The deal is looked up on the SESSION user (the `userId` that
 * `requireInspirationUser` returns), never through `resolveActingUserId`. That
 * keeps all three routes in their registry class, "exempt: inspiration library
 * (session; not view-as lane)" (lib/community/impersonation-route-classes.ts).
 * Under View-as the page hides the deal select, so nobody asks for an
 * impersonated creator's deal here. A missing, archived or foreign id is a 404
 * with no enumeration oracle: the same answer for all three.
 *
 * ─── Why the set includes the master ──────────────────────────────────────
 * A popular creator's deal is recorded on `PublicCreator.popularCampaignId`
 * against the MASTER deal, while the creator who asks owns a replica of it.
 * Production evidence: app/api/inspiration/ask/route.ts `resolveAskCampaign`
 * (all 15 creators attached to "Phrasly" carry the master's id). Scoping to the
 * replica alone would make every brand deal read as empty.
 *
 * ─── The niche ────────────────────────────────────────────────────────────
 * Trending formats have no deal link, so a deal's formats follow the deal's
 * niche, resolved by the one definition of it: `resolveCampaignNicheId`
 * (own `nicheId`, else the master's, else the brand's same-name master).
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveCampaignNicheId } from "@/lib/campaign/niche-stamp";
import { findLiveBrandDeal } from "@/lib/inspiration/brand-deals";

export interface DealInspirationScope {
  /** The deal the caller picked. */
  campaignId: string;
  /** The picked deal plus its master, when it is a replica. Never empty. */
  campaignIds: string[];
  /** The deal's niche, or null when neither it nor its master has one. */
  nicheId: string | null;
}

/**
 * Resolve the session user's own live deal, or a live brand deal on Ripple
 * (owner, 2026-10-29: *"it should show all ugc deals on ripple"*), into the ids
 * and niche the discovery queries filter on. Null when the id is missing,
 * archived, invite-only, or another creator's private deal.
 *
 * A brand deal the user is not in scopes to the master alone. These routes
 * only return public popular-creator, trend and format rows, which the
 * unscoped library already shows, so read access needs no membership.
 */
export async function resolveDealInspirationScope(
  sessionUserId: string,
  campaignId: string,
): Promise<DealInspirationScope | null> {
  const deal = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: sessionUserId, archivedAt: null },
    select: { id: true, masterCampaignId: true },
  });
  if (!deal) {
    const brandDeal = await findLiveBrandDeal(campaignId);
    if (!brandDeal) return null;
    return {
      campaignId: brandDeal.id,
      campaignIds: [brandDeal.id],
      nicheId: await resolveCampaignNicheId(brandDeal.id),
    };
  }
  const campaignIds = [deal.id];
  if (deal.masterCampaignId && deal.masterCampaignId !== deal.id) {
    campaignIds.push(deal.masterCampaignId);
  }
  return {
    campaignId: deal.id,
    campaignIds,
    nicheId: await resolveCampaignNicheId(deal.id),
  };
}

/** The one 404 all three routes answer with. */
export function dealNotFound(): NextResponse {
  return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
}

/**
 * Read `?campaignId=` and resolve it. No param: `{ scope: null }`, and the
 * route serves its niche-scoped listing exactly as before. A param that does
 * not resolve: the 404.
 */
export async function readDealScopeParam(
  params: URLSearchParams,
  sessionUserId: string,
): Promise<
  | { scope: DealInspirationScope | null; error: null }
  | { scope: null; error: NextResponse }
> {
  const campaignId = params.get("campaignId")?.trim();
  if (!campaignId) return { scope: null, error: null };
  const scope = await resolveDealInspirationScope(sessionUserId, campaignId);
  if (!scope) return { scope: null, error: dealNotFound() };
  return { scope, error: null };
}
