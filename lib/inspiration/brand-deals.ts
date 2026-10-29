/**
 * The live brand UGC deals on Ripple, for the Inspiration page's deal filter.
 *
 * Owner, 2026-10-29: *"it should show all ugc deals on ripple not just the
 * ones the user is in"*.
 *
 * "Live brand deal" = the browse-to-join predicate
 * (app/api/campaigns/joinable/route.ts and joinable/[id]/route.ts): a joinable,
 * unarchived master that is not a replica, that is a standalone master or the
 * brand org's own row, and whose brand is not a COMMUNITY. Invite-only
 * (non-joinable) masters stay out: their names are private, and their public
 * program page refuses them too. Another creator's private deal is never a
 * master, so it can never match.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { requireInspirationUser } from "@/lib/plan";
import { listCampaignInspirationSources } from "@/lib/refresh/inspiration-read";
import { resolveCampaignNicheId } from "@/lib/campaign/niche-stamp";
import { inspirationDealLabel } from "@/lib/inspiration/campaign-selector";

/** The Prisma half. The other half compares two columns, so it is JS. */
export const LIVE_BRAND_DEAL_WHERE = {
  isJoinable: true,
  archivedAt: null,
  masterCampaignId: null,
  OR: [{ isMaster: true }, { brandId: { not: null } }],
};

const LIVE_BRAND_DEAL_SELECT = {
  id: true,
  name: true,
  userId: true,
  brandId: true,
  isMaster: true,
  brand: { select: { brandName: true, name: true, orgType: true } },
} as const;

interface LiveBrandDealRow {
  id: string;
  name: string;
  userId: string;
  brandId: string | null;
  isMaster: boolean;
  brand: {
    brandName: string | null;
    name: string | null;
    orgType: string | null;
  } | null;
}

/** The JS half, same as joinable/route.ts. */
export function isLiveBrandDealRow(m: LiveBrandDealRow): boolean {
  return (
    (m.isMaster || (m.brandId !== null && m.userId === m.brandId)) &&
    m.brand?.orgType !== COMMUNITY_ORG_TYPE
  );
}

export interface BrandDealOption {
  id: string;
  name: string;
  /** null for a standalone master (no brand). */
  brandName: string | null;
}

/** One live brand deal by id, or null (missing, archived, invite-only, …). */
export async function findLiveBrandDeal(
  id: string,
): Promise<{ id: string } | null> {
  const row = (await prisma.campaign.findFirst({
    where: { id, ...LIVE_BRAND_DEAL_WHERE },
    select: LIVE_BRAND_DEAL_SELECT,
  })) as LiveBrandDealRow | null;
  return row && isLiveBrandDealRow(row) ? { id: row.id } : null;
}

/**
 * Rows the Prisma half may load. Production, 2026-10-28: 27 live deals. The
 * cap only bounds a runaway: masters first, so brand-linked creator rows (the
 * JS half drops them) can never crowd a real master out.
 * ponytail: a fixed cap, page the query if Ripple ever has 500+ live deals.
 */
const LIVE_BRAND_DEAL_CAP = 500;

/**
 * Every live brand deal, minus the ones the user already holds a replica of
 * (that deal shows once, under the user's own deals). Sorted A to Z by the
 * label the filter shows ("Brand · Deal", or the deal name), so branded and
 * standalone deals read as one alphabetical list.
 */
export async function listLiveBrandDeals(
  sessionUserId: string,
): Promise<BrandDealOption[]> {
  const [masters, mine] = await Promise.all([
    prisma.campaign.findMany({
      where: LIVE_BRAND_DEAL_WHERE,
      select: LIVE_BRAND_DEAL_SELECT,
      orderBy: [{ isMaster: "desc" }, { createdAt: "desc" }],
      take: LIVE_BRAND_DEAL_CAP,
    }) as Promise<LiveBrandDealRow[]>,
    prisma.campaign.findMany({
      where: { userId: sessionUserId, archivedAt: null },
      select: { masterCampaignId: true },
    }),
  ]);
  const held = new Set(
    mine.map((c) => c.masterCampaignId).filter(Boolean) as string[],
  );
  return masters
    .filter((m) => isLiveBrandDealRow(m) && !held.has(m.id))
    .map((m) => ({
      id: m.id,
      name: m.name,
      brandName: m.brandId
        ? m.brand?.brandName || m.brand?.name || null
        : null,
    }))
    .sort((a, b) =>
      inspirationDealLabel(a.name, a.brandName).localeCompare(
        inspirationDealLabel(b.name, b.brandName),
      ),
    );
}


/**
 * GET /api/campaigns/[id]/inspiration for a live brand deal the viewer is not
 * in. Null when `id` is not one (the route then answers its usual 404).
 *
 * Read-only, and only the deal's admin-curated popular creators: the master's
 * other links are its members' handles and manual adds. Gated like GET
 * /api/inspiration/popular-creators, which serves the same rows; without the
 * plan it is the same 404 as any other id. The gate
 * lives here, not in the route, because that route's OWN-deal read stays on
 * the software (LITE) gate (lib/agent/__tests__/ripple-agent-access-mirrors-
 * server.test.ts).
 */
export async function brandDealInspirationResponse(
  id: string,
): Promise<NextResponse | null> {
  // Plan first, and a refusal is the route's plain 404: a non-Pro session
  // must not tell "live brand deal" (403) from "not one" (404) by probing ids.
  const { error } = await requireInspirationUser();
  if (error) return null;
  if (!(await findLiveBrandDeal(id))) return null;
  return NextResponse.json({
    sources: await listCampaignInspirationSources(id, { popularOnly: true }),
    campaignNicheId: await resolveCampaignNicheId(id),
    readOnly: true,
  });
}
