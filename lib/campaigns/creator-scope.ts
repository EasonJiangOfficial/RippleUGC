/**
 * creator-scope — the ONE canonical discriminator that separates an ORG-ROOT
 * brand program campaign from a real CREATOR campaign (dual-account F1).
 *
 * WHY THIS EXISTS
 *   A brand org gets ONE auto-provisioned program campaign (lib/brand-campaign.ts
 *   `getOrCreateBrandCampaign`, and POST /api/brand/campaigns) whose `userId`
 *   equals the org owner's own user id (`userId === brandId` — the brand is both
 *   "owner" and "brand"). That row is the org's ROOT program campaign, NOT a
 *   creator's working campaign.
 *
 *   Since PR #818 a brand-side human may flip `isCreatorEnabled` and gain the
 *   creator surface under the SAME login. Their session `userId` IS the brand id,
 *   so every creator-surface query keyed purely on `userId` (GET /api/campaigns,
 *   POST /api/posts campaign authorization, etc.) would treat the org-root row as
 *   the owner's personal creator campaign — letting them schedule creator posts
 *   INTO it and (once published) mint a pay-cycle entry with creatorId === brandId
 *   (the org paying its own owner). See the F1 audit.
 *
 * THE DISCRIMINATOR
 *   A campaign is ORG-ROOT iff `brandId` is set AND `userId === brandId`.
 *     - Org-root program campaigns: userId === brandId (both = the brand id).
 *     - Personal creator campaigns:  brandId === null  → NOT org-root.
 *     - Replica campaigns (a creator joined a brand): userId === creatorId,
 *       brandId === the OTHER brand's id (≠ userId) → NOT org-root.
 *   A pure CREATOR never has a campaign where brandId === their own userId (they
 *   are not a brand), so this predicate is a no-op for pure creators and for
 *   non-enabled orgs — it only ever excludes the org's OWN program row from the
 *   creator surface.
 *
 *   `masterCampaignId === null` is deliberately NOT part of the predicate: for a
 *   MUST-EXCLUDE guard, adding a conjunct only NARROWS what is excluded, which
 *   would risk re-opening the leak if an org-root row ever carried a stray
 *   masterCampaignId. `userId === brandId` alone is the invariant that holds.
 *
 * Pure, dependency-free (no prisma / Node imports) so it is safe to import from
 * anywhere, including Edge code, and trivially unit-testable.
 */

/** The minimal campaign shape the scope predicate needs. */
export interface CampaignScopeRow {
  userId: string;
  brandId: string | null | undefined;
}

/**
 * True when `campaign` is a brand org's ROOT program campaign (userId ===
 * brandId), which must NEVER be treated as a creator campaign.
 *
 * A falsy `brandId` (null / undefined — a personal creator campaign has no
 * brand) is NEVER org-root: the guard fast-returns false so a row with no brand
 * link is always treated as a creator campaign.
 */
export function isOrgRootBrandCampaign(campaign: CampaignScopeRow): boolean {
  if (!campaign.brandId) return false;
  return campaign.userId === campaign.brandId;
}

/**
 * True when `campaign` counts as a CREATOR campaign for the creator surface —
 * i.e. anything that is NOT an org-root brand program row. Personal campaigns
 * (brandId null) and replicas (brandId ≠ userId) both qualify.
 */
export function isCreatorScopedCampaign(campaign: CampaignScopeRow): boolean {
  return !isOrgRootBrandCampaign(campaign);
}

/**
 * Thrown by `assertCreatorScopedCampaign` when a WRITE path is handed an
 * org-root program campaign. Carries a stable `code` so callers can branch
 * without string-matching the message. A distinct class (vs. a bare Error) lets
 * a per-file / per-folder catch tell an intentional scope rejection apart from a
 * genuine runtime fault and translate it into the surface's fail-closed shape
 * (API → neutral 4xx that mirrors "not found"; worker → skip + log).
 */
export class OrgRootCampaignError extends Error {
  readonly code = "ORG_ROOT_CAMPAIGN" as const;
  constructor(
    message = "Campaign is a brand org-root program campaign, not a creator campaign",
  ) {
    super(message);
    this.name = "OrgRootCampaignError";
  }
}

/** True iff `err` is the typed org-root scope rejection. */
export function isOrgRootCampaignError(
  err: unknown,
): err is OrgRootCampaignError {
  return err instanceof OrgRootCampaignError;
}

/**
 * The ONE fail-closed guard every creator-scoped WRITE path must call before
 * minting a post into — or wiring recurring auto-import onto — a campaign.
 *
 * Throws `OrgRootCampaignError` when `campaign` is a brand org's ROOT program
 * row (userId === brandId), which must NEVER accept a creator post: once
 * published it mints a pay-cycle entry with creatorId === brandId (the org
 * paying its own owner — the F1/#821 self-payment leak). A no-op for every real
 * creator campaign (personal or replica), so it is safe to call unconditionally.
 *
 * Callers translate the throw into their surface's fail-closed shape:
 *   - API routes → catch and return the SAME neutral error the not-found /
 *     archived branch returns (no enumeration oracle).
 *   - Worker / recurring paths → prefer the boolean `isOrgRootBrandCampaign`
 *     for an explicit skip-and-log so a scope rejection never routes through the
 *     error path and never crashes the poll loop.
 */
export function assertCreatorScopedCampaign(campaign: CampaignScopeRow): void {
  if (isOrgRootBrandCampaign(campaign)) {
    throw new OrgRootCampaignError();
  }
}

/**
 * THE ONE ANSWER to "which campaigns may a creator plan against?".
 *
 * ⛳ THE PICKER AND THE DOOR MUST READ THE SAME ROW SET. The creator's UGC Deal
 * pickers are built from GET /api/campaigns' active list, and four write doors
 * decide whether a chosen deal is acceptable: POST /api/posts, POST
 * /api/posts/draft, POST /api/posts/batch-plan and PATCH /api/posts/[id].
 * Until 2026-08-24 all five hand-wrote their own filter, and they had already
 * drifted: the list excluded `isMaster` rows (admin-owned group TEMPLATES,
 * excluded since the 2026-07-02 owner report) and every door forgot to, so the
 * doors accepted deals the picker never offers. One value, two questions, two
 * answers. This helper is the one answer.
 *
 * ⚠️ IT IS HALF THE DEFINITION, NOT ALL OF IT. The org-root discriminator is
 * `userId === brandId` — a comparison between two COLUMNS, which a Prisma
 * `where` cannot express — so it stays a JS post-filter. Every caller pairs
 * this where clause with `isCreatorScopedCampaign` (or
 * `assertCreatorScopedCampaign`) on the rows it returns. The pair is the
 * definition; neither half alone is.
 */
export function plannableCampaignWhere(userId: string, archived = false) {
  return {
    userId,
    isMaster: false,
    archivedAt: archived ? { not: null } : null,
  };
}
