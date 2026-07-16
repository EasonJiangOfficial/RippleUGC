/**
 * Session-scope guard for the read-only "View as" (impersonation) surface.
 *
 * THREAT MODEL: a brand/community leader L runs org A. Member M belongs to a
 * DIFFERENT brand B (and also happens to be in A). L uses read-only "View as M".
 * Because the acting id is M (see lib/community/acting-user.ts), the userId-
 * scoped personal read routes (campaigns list, finances, per-campaign earnings)
 * would serve B's confidential data to L — M legitimately owns those rows, but L
 * does not control B. The fix reconciles the DATA's tenant against the SESSION
 * user (L, the impersonator), NOT the widened acting id (M).
 *
 * A campaign is "controlled by the session user's org" when the session user
 * owns the campaign row, IS the brand (owner login, brandId === sessionUserId),
 * or is a BrandTeamMember of the campaign's brand — the exact `sessionControls
 * Campaign` predicate the blessed program-leaderboard guard uses (#848).
 *
 * These helpers ONLY narrow scope; callers gate them on `impersonating === true`
 * so NON-impersonated self-access is byte-identical. Fail closed: a campaign
 * whose brand the session user neither owns nor manages is excluded — including
 * a brandId-null personal campaign of M's, which no org "controls".
 */
import { prisma } from "@/lib/prisma";

/** The minimal campaign shape the guard reconciles (owner + tenant columns). */
export interface SessionScopeCampaign {
  userId: string;
  brandId: string | null;
}

/**
 * Which of `brandIds` the session user's org controls: a brand the session user
 * IS (owner login, brandId === sessionUserId) or manages via a BrandTeamMember
 * row. ONE batched query for the team-membership check — never N per campaign.
 */
async function controlledBrandIds(
  sessionUserId: string,
  brandIds: readonly string[],
): Promise<Set<string>> {
  const distinct = [...new Set(brandIds)];
  if (distinct.length === 0) return new Set<string>();

  const controlled = new Set<string>();
  // Owner login: the session user id IS the brand id.
  for (const b of distinct) {
    if (b === sessionUserId) controlled.add(b);
  }
  // Team managers: a BrandTeamMember row for this session user on the brand.
  const remaining = distinct.filter((b) => !controlled.has(b));
  if (remaining.length > 0) {
    const rows = await prisma.brandTeamMember.findMany({
      where: { userId: sessionUserId, brandId: { in: remaining } },
      select: { brandId: true },
    });
    for (const r of rows) controlled.add(r.brandId);
  }
  return controlled;
}

/**
 * Filter a set of the acting user's campaigns down to those the SESSION user's
 * org controls — for the campaigns-list and finances reads under impersonation.
 * Preserves input order. Mirrors the single-campaign predicate below.
 */
export async function filterSessionControlledCampaigns<
  T extends SessionScopeCampaign,
>(sessionUserId: string, campaigns: readonly T[]): Promise<T[]> {
  const controlled = await controlledBrandIds(
    sessionUserId,
    campaigns
      .map((c) => c.brandId)
      .filter((b): b is string => b !== null),
  );
  return campaigns.filter(
    (c) =>
      c.userId === sessionUserId ||
      (c.brandId !== null && controlled.has(c.brandId)),
  );
}

/**
 * Whether the SESSION user's org controls ONE campaign — the single-campaign
 * form for the per-campaign earnings read. Mirrors the blessed program-
 * leaderboard predicate EXACTLY (owner row, brand-owner login, or a
 * BrandTeamMember row).
 */
export async function sessionControlsCampaign(
  sessionUserId: string,
  campaign: SessionScopeCampaign,
): Promise<boolean> {
  if (campaign.userId === sessionUserId) return true;
  if (campaign.brandId === null) return false;
  if (campaign.brandId === sessionUserId) return true;
  const row = await prisma.brandTeamMember.findFirst({
    where: { brandId: campaign.brandId, userId: sessionUserId },
    select: { id: true },
  });
  return row !== null;
}
