/**
 * Tenant-scope guard for the read-only "View as" (impersonation) surface.
 *
 * THREAT MODEL: a brand/community leader L runs org A. Member M belongs to a
 * DIFFERENT brand B (and also happens to be in A). L uses read-only "View as M".
 * Because the acting id is M (see lib/community/acting-user.ts), the userId-
 * scoped personal read routes (campaigns list, finances, per-campaign earnings)
 * would serve B's confidential data to L — M legitimately owns those rows, but L
 * does not control B. The fix reconciles the DATA's tenant against the ORG the
 * impersonation session is BOUND to (`scopeOrgId` — the cookie's `leaderId`),
 * NOT the widened acting id (M) and NOT the full set of brands the session user
 * happens to manage.
 *
 * WHY scopeOrgId (not the session user's every membership): resolveActingUserId
 * already proved the live session controls `scopeOrgId` (requireBrandSession +
 * validateImpersonationClaimForSession, which require the cookie's leaderId to
 * equal the org the session controls). So a campaign is admissible under
 * impersonation iff its OWNING ORG === scopeOrgId. Enumerating BrandTeamMember
 * rows would WIDEN scope: a multi-org leader viewing M could then read an org-B
 * campaign they also happen to manage — the exact leak this guard closes.
 *
 * TENANT RESOLUTION (one canonical resolver for all three routes):
 *   - campaign.brandId present            → owning org = brandId.
 *   - brandId null + masterCampaignId set → resolve the master; owning org =
 *     master.brandId ?? master.userId (a brand-linked master's brand, else the
 *     org that owns a STANDALONE master — e.g. a community program). This is the
 *     SAME "prefer brand relation, else the master's owner" precedent the
 *     campaign-detail route uses (app/api/campaigns/[id]/route.ts:207-217).
 *     A dangling link (master deleted) fails CLOSED.
 *   - plain personal campaign (brandId null, no master) → no org owns it → DENY.
 * Admit the campaign iff its owning org === scopeOrgId.
 *
 * These helpers ONLY narrow scope; callers gate them on `impersonating === true`
 * so NON-impersonated self-access is byte-identical.
 */
import { prisma } from "@/lib/prisma";

/** The minimal campaign shape the guard reconciles (owner + tenant columns). */
export interface SessionScopeCampaign {
  userId: string;
  brandId: string | null;
  /** Set on replica rows — the master this copy was created from / grouped under. */
  masterCampaignId: string | null;
}

/** The owning-org columns of a master campaign (brand-linked OR standalone). */
interface MasterOrgRow {
  brandId: string | null;
  userId: string;
}

/**
 * The org that owns a master campaign: its brand when brand-linked, else the
 * user that owns a STANDALONE master (e.g. a community that runs the program).
 */
function masterOwningOrgId(master: MasterOrgRow): string {
  return master.brandId ?? master.userId;
}

/**
 * Batch-resolve the owning org id of each requested master campaign into a map
 * keyed by master id. Masters that no longer exist (dangling `masterCampaignId`)
 * are simply absent from the map → the caller denies (fail closed).
 */
async function resolveMasterOwningOrgIds(
  masterIds: readonly string[],
): Promise<Map<string, string>> {
  const distinct = [...new Set(masterIds)];
  if (distinct.length === 0) return new Map<string, string>();

  const rows = await prisma.campaign.findMany({
    where: { id: { in: distinct } },
    select: { id: true, brandId: true, userId: true },
  });
  const out = new Map<string, string>();
  for (const r of rows) out.set(r.id, masterOwningOrgId(r));
  return out;
}

/**
 * Whether a single campaign's OWNING ORG is `scopeOrgId`, using a pre-resolved
 * master-owner map for the brandId-null replica case (no per-campaign query).
 */
function campaignOwnedByScopeOrg(
  scopeOrgId: string,
  campaign: SessionScopeCampaign,
  masterOwners: Map<string, string>,
): boolean {
  if (campaign.brandId !== null) return campaign.brandId === scopeOrgId;
  if (campaign.masterCampaignId !== null) {
    const owner = masterOwners.get(campaign.masterCampaignId);
    return owner !== undefined && owner === scopeOrgId;
  }
  // Plain personal campaign — no org controls it.
  return false;
}

/**
 * Filter a set of the acting user's campaigns down to those OWNED by the org the
 * impersonation session is bound to (`scopeOrgId`) — for the campaigns-list and
 * finances reads under impersonation. Preserves input order. Standalone-master
 * replicas (brandId null) are resolved to their master's owning org in ONE
 * batched query — never N per campaign.
 */
export async function filterSessionControlledCampaigns<
  T extends SessionScopeCampaign,
>(scopeOrgId: string, campaigns: readonly T[]): Promise<T[]> {
  const masterOwners = await resolveMasterOwningOrgIds(
    campaigns
      .filter((c) => c.brandId === null && c.masterCampaignId !== null)
      .map((c) => c.masterCampaignId as string),
  );
  return campaigns.filter((c) =>
    campaignOwnedByScopeOrg(scopeOrgId, c, masterOwners),
  );
}

/**
 * Whether ONE campaign is OWNED by the org the impersonation session is bound to
 * (`scopeOrgId`) — the single-campaign form for the per-campaign earnings read.
 * Mirrors the list filter exactly (brand tenant, else standalone-master owner).
 */
export async function sessionControlsCampaign(
  scopeOrgId: string,
  campaign: SessionScopeCampaign,
): Promise<boolean> {
  if (campaign.brandId !== null) return campaign.brandId === scopeOrgId;
  if (campaign.masterCampaignId === null) return false;
  const master = await prisma.campaign.findUnique({
    where: { id: campaign.masterCampaignId },
    select: { brandId: true, userId: true },
  });
  if (!master) return false;
  return masterOwningOrgId(master) === scopeOrgId;
}

/**
 * Resolve which of the given campaign ids are OWNED by `scopeOrgId` — for the
 * impersonation-scoped posts / videos / graph read surfaces, where a row (post,
 * target, connected account) is admissible iff its CAMPAIGN passes the canonical
 * tenant guard.
 *
 * Fetches the requested campaigns' tenant columns in ONE batched query, then
 * reuses `filterSessionControlledCampaigns` (brand tenant, else standalone-master
 * owner) so the admission rule is identical to the list/single forms — never a
 * forked copy. Campaign ids that no longer exist are simply absent from the
 * returned set, so the caller denies (fail closed). Callers gate this on
 * `impersonating === true`, so non-impersonated self-access never runs it and is
 * byte-identical.
 */
export async function scopeControlledCampaignIds(
  scopeOrgId: string,
  campaignIds: readonly string[],
): Promise<Set<string>> {
  const distinct = [...new Set(campaignIds)];
  if (distinct.length === 0) return new Set<string>();
  const rows = await prisma.campaign.findMany({
    where: { id: { in: distinct } },
    select: { id: true, userId: true, brandId: true, masterCampaignId: true },
  });
  const allowed = await filterSessionControlledCampaigns(scopeOrgId, rows);
  return new Set(allowed.map((c) => c.id));
}

/**
 * Resolve the ACTING user's connected-account ids that are in scope under
 * impersonation: an account is admissible iff its CURRENT campaign is OWNED by
 * `scopeOrgId`. Built ONCE per request so callers can apply it as a query-time
 * predicate (`connectedAccountId: { in: [...] }`) at EVERY relation boundary that
 * serializes a connected-account-bearing child (post targets, engagement
 * sessions, per-target PlatformPost metrics).
 *
 * WHY the connected-account id set (not just the campaign set): a PostTarget /
 * EngagementSession references a connectedAccount by id, and that account's
 * `campaignId` can be REASSIGNED to another org AFTER the parent campaign/post
 * tenant guard has already passed. Filtering the child rows to the account's
 * PARENT campaign is not enough — the account itself may have since moved. So we
 * resolve the acting user's accounts whose CURRENT `campaignId` is owned by the
 * bound org and admit only those; a reassigned account (campaignId now a foreign
 * campaign) or a detached one (campaignId null) is excluded — fail-closed.
 *
 * Reuses `filterSessionControlledCampaigns` (brand tenant, else standalone-master
 * owner) so the admission rule is byte-identical to the list/single/ids forms —
 * never a forked copy of the tenant logic. Callers gate this on
 * `impersonating === true`, so non-impersonated self-access never runs it and is
 * byte-identical. Mirrors the inline computation the dashboard route (r1) already
 * performs, extracted here so every relation boundary shares one implementation.
 */
export async function scopeControlledConnectedAccountIdSet(
  scopeOrgId: string,
  actingUserId: string,
): Promise<Set<string>> {
  const allCampaigns = await prisma.campaign.findMany({
    where: { userId: actingUserId },
    select: { id: true, userId: true, brandId: true, masterCampaignId: true },
  });
  const owned = await filterSessionControlledCampaigns(scopeOrgId, allCampaigns);
  const ownedIds = owned.map((c) => c.id);
  if (ownedIds.length === 0) return new Set<string>();
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: actingUserId, campaignId: { in: ownedIds } },
    select: { id: true },
  });
  return new Set(accounts.map((a) => a.id));
}
