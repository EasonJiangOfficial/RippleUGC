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
import { Prisma } from "@prisma/client";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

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
 * True when `master` is the campaign owner's OWN standalone program — a master
 * with no brand whose owner is the very user that owns the sub-campaign.
 *
 * ⚠️ THE SUB-CAMPAIGN INHERITS ITS MASTER'S ADMISSION. The master row itself
 * (masterCampaignId null, brandId null) is a plain personal campaign and is
 * admitted under a COMMUNITY scope by `admitPersonal`. Before 2026-08-24 its
 * CHILDREN were denied, because the child branch only ever compared the
 * master's owner against `scopeOrgId` — a user id never equals a community id.
 * Same campaign name, same owner, one shown and one hidden (production: the
 * creator's largest bucket, 6.35M views, vanished from the leader's View-as).
 * It is the creator's own program, so it can never BE another organisation's
 * brand-sponsored campaign — the one exclusion the owner permits.
 *
 * `brandId === null` is load-bearing: a brand-linked master whose brand happens
 * to equal the owner's id (an org-root row, `userId === brandId`) is a BRAND
 * tenant and must keep going through the `scopeOrgId` comparison.
 */
function masterIsOwnPersonalProgram(
  master: MasterOrgRow,
  campaign: SessionScopeCampaign,
): boolean {
  return master.brandId === null && master.userId === campaign.userId;
}

/**
 * Batch-resolve the owning columns of each requested master campaign into a map
 * keyed by master id. Masters that no longer exist (dangling `masterCampaignId`)
 * are simply absent from the map → the caller denies (fail closed).
 */
async function resolveMasterOrgRows(
  masterIds: readonly string[],
): Promise<Map<string, MasterOrgRow>> {
  const distinct = [...new Set(masterIds)];
  if (distinct.length === 0) return new Map<string, MasterOrgRow>();

  const rows = await prisma.campaign.findMany({
    where: { id: { in: distinct } },
    select: { id: true, brandId: true, userId: true },
  });
  const out = new Map<string, MasterOrgRow>();
  for (const r of rows) out.set(r.id, { brandId: r.brandId, userId: r.userId });
  return out;
}

/**
 * ── THE BRAND-vs-COMMUNITY RULE, STATED ONCE ────────────────────────────────
 * Owner, 2026-08-24, verbatim: *"For BrandView they can only see the brand
 * metrics of the creator but for a community they should be able to see
 * everything"*.
 *
 * So this predicate is the whole difference between the two scopes, and it is
 * DELIBERATE, not a leftover:
 *   COMMUNITY → true.  Show the creator's personal Analytics (the same
 *     posts/accounts the community roster cards already roll up).
 *   BRAND     → false. A brand sees ONLY that creator's rows for THAT brand.
 *     Campaignless/personal rows stay hidden; another org's campaigns are
 *     refused by the tenant check in `campaignOwnedByScopeOrg`, for BOTH types.
 *
 * ⛔ Do not widen the brand answer. It would leak a creator's activity for one
 * brand to another — the one exclusion the owner has held to throughout.
 * Pinned in both directions by lib/community/__tests__/scope-row-admission.test.ts.
 * The brand narrowing is DISCLOSED to the viewer, never silently subtracted:
 * see components/dashboard/HiddenCampaignDisclosure.tsx.
 *
 * Missing `prisma.user` (incomplete test mocks) is fail-closed → brand rules.
 */
export async function scopeAdmitsPersonalCampaigns(
  scopeOrgId: string,
): Promise<boolean> {
  const userDelegate = (
    prisma as { user?: { findUnique?: typeof prisma.user.findUnique } }
  ).user;
  if (typeof userDelegate?.findUnique !== "function") return false;
  const org = await userDelegate.findUnique({
    where: { id: scopeOrgId },
    select: { orgType: true },
  });
  return org?.orgType === COMMUNITY_ORG_TYPE;
}

function campaignOwnedByScopeOrg(
  scopeOrgId: string,
  campaign: SessionScopeCampaign,
  masterOwners: Map<string, MasterOrgRow>,
  admitPersonal: boolean,
): boolean {
  if (campaign.brandId !== null) return campaign.brandId === scopeOrgId;
  if (campaign.masterCampaignId !== null) {
    const master = masterOwners.get(campaign.masterCampaignId);
    if (master === undefined) return false;
    // The creator's own standalone program — same answer its master row gets.
    if (masterIsOwnPersonalProgram(master, campaign)) return admitPersonal;
    return masterOwningOrgId(master) === scopeOrgId;
  }
  // Plain personal campaign — no org controls it. Community View-as admits
  // these so Analytics is not all zeros; Brand View-as still denies.
  return admitPersonal;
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
  const [masterOwners, admitPersonal] = await Promise.all([
    resolveMasterOrgRows(
      campaigns
        .filter((c) => c.brandId === null && c.masterCampaignId !== null)
        .map((c) => c.masterCampaignId as string),
    ),
    scopeAdmitsPersonalCampaigns(scopeOrgId),
  ]);
  return campaigns.filter((c) =>
    campaignOwnedByScopeOrg(scopeOrgId, c, masterOwners, admitPersonal),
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
  if (campaign.masterCampaignId === null) {
    return scopeAdmitsPersonalCampaigns(scopeOrgId);
  }
  const master = await prisma.campaign.findUnique({
    where: { id: campaign.masterCampaignId },
    select: { brandId: true, userId: true },
  });
  if (!master) return false;
  // The creator's own standalone program — same answer its master row gets.
  if (masterIsOwnPersonalProgram(master, campaign)) {
    return scopeAdmitsPersonalCampaigns(scopeOrgId);
  }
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
 * RELATION-FILTER form of the canonical tenant guard: a Prisma
 * `CampaignWhereInput` that matches iff a campaign is OWNED by `scopeOrgId`.
 *
 * WHY (r4 / codex F3-r4): the prior guard materialized a SNAPSHOT set of the
 * acting user's in-scope connected-account ids and filtered children with
 * `connectedAccountId: { in: <snapshot> }`. That is a check/use race — an account
 * reassigned to a FOREIGN org's campaign AFTER the snapshot still carries a stale
 * id that passes `in`, so a child read (a decrypt-and-Graph-call at
 * posts/[id]/insights, a handle serialization elsewhere) could leak foreign data.
 * Embedding THIS predicate on a child's `connectedAccount.campaign` relation makes
 * the account's CURRENT campaign read ATOMICALLY with the row it authorizes — a
 * reassigned account can't survive the live JOIN to its now-foreign campaign.
 *
 * The direct-brand branch (`brandId === scopeOrgId`) is fully relational — no
 * pre-resolution, so even a campaign-brandId reassignment is caught atomically.
 * The standalone-master branch CANNOT be a pure relation traversal:
 * `masterCampaignId` carries NO Prisma relation (schema: "No FK — a deleted master
 * must never cascade into creators' rows"), so the scope-owned master ids are
 * resolved up front (`resolveScopeOwnedMasterIds`) and matched by id. A brandId-
 * null campaign with no owned master (empty `in`) matches nothing → fail-closed,
 * identical to the set-based guard's deny for plain-personal / dangling rows.
 */
export function campaignOwnedByScopeOrgWhere(
  scopeOrgId: string,
  ownedMasterIds: readonly string[],
  options?: { admitPersonal?: boolean },
): Prisma.CampaignWhereInput {
  const or: Prisma.CampaignWhereInput[] = [
    { brandId: scopeOrgId },
    { brandId: null, masterCampaignId: { in: [...ownedMasterIds] } },
  ];
  if (options?.admitPersonal) {
    or.push({ brandId: null, masterCampaignId: null });
  }
  return { OR: or };
}

/**
 * Resolve the STANDALONE-master campaign ids (referenced by the acting user's
 * brandId-null replica campaigns) whose owning org === `scopeOrgId` — the only
 * non-relational input `campaignOwnedByScopeOrgWhere` needs (the direct-brand
 * branch is fully relational). Uses the SAME `masterOwningOrgId` (brand tenant,
 * else standalone-master owner) as every other form so the admission rule never
 * forks. Empty when the acting user references no scope-owned standalone masters.
 */
export async function resolveScopeOwnedMasterIds(
  scopeOrgId: string,
  actingUserId: string,
  options?: { admitPersonal?: boolean },
): Promise<string[]> {
  const replicas = await prisma.campaign.findMany({
    where: { userId: actingUserId, brandId: null, masterCampaignId: { not: null } },
    select: { masterCampaignId: true },
  });
  const masterIds = [
    ...new Set(
      replicas
        .map((r) => r.masterCampaignId)
        .filter((id): id is string => id !== null),
    ),
  ];
  if (masterIds.length === 0) return [];
  const masters = await prisma.campaign.findMany({
    where: { id: { in: masterIds } },
    select: { id: true, brandId: true, userId: true },
  });
  return masters
    .filter(
      (m) =>
        masterOwningOrgId(m) === scopeOrgId ||
        // The acting creator's OWN standalone program, admitted exactly as the
        // set-based guard admits it (COMMUNITY only — `admitPersonal`).
        (options?.admitPersonal === true &&
          masterIsOwnPersonalProgram(m, { userId: actingUserId, brandId: null, masterCampaignId: null })),
    )
    .map((m) => m.id);
}

/**
 * Prisma `ConnectedAccountWhereInput` admitting an acting-user account iff its
 * CURRENT campaign is OWNED by `scopeOrgId`. Embed on a child's `connectedAccount`
 * relation (`where: { connectedAccount: <this> }`) so the account→campaign JOIN is
 * evaluated ATOMICALLY with the child read — the r4 replacement for the
 * materialized account-id snapshot (kills the reassignment TOCTOU / codex F3-r4).
 *
 * A reassigned account (campaign now foreign) or a detached one (campaign null)
 * fails the relation predicate and is excluded — fail-closed. Callers gate this on
 * `impersonating === true`, so non-impersonated self-access never builds it and
 * stays byte-identical (the caller spreads `{}` off-impersonation).
 */
export async function connectedAccountScopeWhere(
  scopeOrgId: string,
  actingUserId: string,
): Promise<Prisma.ConnectedAccountWhereInput> {
  // Sequenced, not Promise.all: the master resolution needs the COMMUNITY/BRAND
  // answer to decide whether the acting user's own standalone masters count.
  const admitPersonal = await scopeAdmitsPersonalCampaigns(scopeOrgId);
  const ownedMasterIds = await resolveScopeOwnedMasterIds(scopeOrgId, actingUserId, {
    admitPersonal,
  });
  const campaignWhere = campaignOwnedByScopeOrgWhere(scopeOrgId, ownedMasterIds, {
    admitPersonal,
  });
  if (!admitPersonal) {
    return {
      userId: actingUserId,
      campaign: campaignWhere,
    };
  }
  // Community View-as: personal-campaign accounts AND campaignless accounts
  // (Prisma cannot traverse a null campaign relation — #1155).
  return {
    userId: actingUserId,
    OR: [{ campaign: campaignWhere }, { campaignId: null }],
  };
}

/**
 * ── THE CAMPAIGNLESS RULE, IN ONE PLACE ──────────────────────────────────────
 *
 * Admission for a ROW that carries a campaign id which may be `null` (a post, a
 * platform post, a connected account with no campaign). Returned as a predicate
 * so the caller cannot express the rule any other way.
 *
 * WHY THIS EXISTS. Six read routes each wrote the post-filter by hand as
 * `campaignId !== null && allowed.has(campaignId)`. That leading clause DENIES
 * every campaignless row unconditionally — while `connectedAccountScopeWhere`,
 * ten lines up in this same file, deliberately ADMITS `campaignId: null` under a
 * COMMUNITY scope (#1155, so Analytics is not all zeros). Two guards for one
 * rule, disagreeing: a community leader viewing their own member saw the
 * member's "Uncategorized" posts vanish from every tile, chart and heatmap
 * (owner, 2026-08-24: Posted 367 → 164, Earnings $7,805 → $850, and the
 * "Uncategorized" series missing from Views by UGC Deal entirely).
 *
 * A campaignless post belongs to NO community and NO brand campaign, so it can
 * never be another organisation's brand-sponsored campaign — the single
 * exclusion the owner permits. Hiding it was never protecting anything.
 *
 * The BRAND-scope answer is unchanged and still fail-closed on campaignless
 * rows: `scopeAdmitsPersonalCampaigns` is COMMUNITY-only, and a brand View-as
 * must not surface a member's unrelated personal posting. That asymmetry is
 * deliberate — the owner ruled on it explicitly (2026-08-24); the rule itself
 * is stated in ONE place, on `scopeAdmitsPersonalCampaigns` above.
 */
export interface ScopeRowAdmission {
  /** True iff a row carrying this campaign id is visible to the bound org. */
  admits(campaignId: string | null): boolean;
  /** True iff campaignless rows are admitted at all (COMMUNITY scope only). */
  readonly admitsCampaignless: boolean;
}

/**
 * Build the admission predicate for a batch of rows under "View as".
 *
 * Resolves the owned-campaign set with the SAME canonical guard every other
 * form uses (`scopeControlledCampaignIds`) and pairs it with the campaignless
 * answer, so a caller gets one object that decides every row. Callers gate this
 * on `impersonating === true`; non-impersonated self-access never builds it and
 * stays byte-identical.
 */
export async function scopeRowAdmission(
  scopeOrgId: string,
  campaignIds: readonly (string | null)[],
): Promise<ScopeRowAdmission> {
  const [allowed, admitsCampaignless] = await Promise.all([
    scopeControlledCampaignIds(
      scopeOrgId,
      campaignIds.filter((c): c is string => c !== null),
    ),
    scopeAdmitsPersonalCampaigns(scopeOrgId),
  ]);
  return {
    admitsCampaignless,
    admits: (campaignId: string | null) =>
      campaignId === null ? admitsCampaignless : allowed.has(campaignId),
  };
}
