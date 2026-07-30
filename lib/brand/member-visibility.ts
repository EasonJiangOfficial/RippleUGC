/**
 * ACCOUNT-VISIBILITY LENSES — the ONE place that decides which of an org
 * member's `ConnectedAccount` rows that org is allowed to read from.
 *
 * ─── What an "orphan" account actually is (measured 2026-07-29) ─────────────
 * #1155 defined orphan as `campaignId IS NULL` and dropped those accounts from
 * the creator-detail metrics. That predicate is WRONG for this database:
 * measured read-only against production, `campaignId IS NULL` matched 53 LIVE
 * accounts (50 POST_FOR_ME, 3 META_DIRECT) carrying 1,662 `PlatformPost` rows,
 * 1,190 of them belonging to creators who are CURRENT `BrandMembership`
 * members. They are not "past / unattached socials" — they are the normal
 * state of a Post-for-Me connect that was never assigned to a campaign (26 of
 * their 27 owners DO own campaigns; only 1 of 53 is flagged `needsReauthAt`;
 * their newest posts are current, not historical; 7 of the 57 accounts created
 * in the trailing week were still unassigned). Filtering on it blanked FIVE
 * real members' pages to 0 views / 0 videos / empty charts (Jeremy Breaux:
 * 355 synced posts → 0) and heavily under-reported ten more.
 *
 * ORPHAN is a TENANCY property, never a campaign-attachment property. An
 * account is an orphan to org X when, and only when:
 *   1. it is soft-disconnected (`disconnectedAt` set) — its old videos neither
 *      count nor display anywhere; or
 *   2. it is attached to ANOTHER org's campaign (`campaign.brandId` set and
 *      not X) — the hard privacy line (#244), excluded STRUCTURALLY below
 *      because no clause of the brand OR can ever match such a row; or
 *   3. its owner is not a CURRENT member of X — enforced by every caller
 *      deriving its id set from `BrandMembership`, which is also the route
 *      authorization gate. (Measured: 0 accounts in production violate this,
 *      so it is a standing invariant, not a filter with work to do.)
 * `campaignId IS NULL` is none of those three, so it is NOT excluded.
 *
 * ─── The two lenses ────────────────────────────────────────────────────────
 * DISPLAY lens ({@link orgVisibleAccountWhere} / {@link
 * memberVisibleAccountWhere}) — what a per-creator surface may SHOW:
 *   - BRAND: accounts on THIS brand's campaigns (the payable set), PLUS the
 *     member's unattached accounts, PLUS their personal-campaign accounts
 *     (`campaign.brandId IS NULL`) — the latter two as display-only data.
 *     Another brand's campaign accounts can never match any clause.
 *   - COMMUNITY: every live account of the member ("the layer above brands" —
 *     a community deliberately has no `campaign.brandId` pin).
 * The display lens PARTITIONS exactly into {@link memberPayableAccountWhere}
 * (pay math may only ever run on these) and {@link
 * memberDisplayOnlyAccountWhere} (zero-pay rows). That partition is what keeps
 * GET /api/brand/creators/[id]/videos' ledger selecting the SAME post set the
 * KPI/chart routes aggregate, instead of the two drifting apart.
 *
 * CANONICAL lens ({@link orgCanonicalAccountWhere}) — the money-adjacent
 * rollup used by org KPIs, view stats, alerts and digests. Deliberately
 * NARROWER on the brand side (`campaign.brandId` pinned, no display-only
 * accounts); identical to the display lens on the community side. Every
 * consumer must call this rather than re-typing the predicate: hand-copying
 * it into six modules is exactly how #1155's filter reached four surfaces and
 * missed three others.
 *
 * Used by: the brand creator-detail metrics routes (GET /api/brand/creators/
 * [id], .../cadence, .../latest-posts, .../top-videos) and its videos ledger;
 * the community creator-detail routes + roster;
 * lib/community/dashboard/content.ts; worker/creator-trend-alerts.ts.
 * lib/brand/overview.ts, lib/brand-view-stats.ts and
 * lib/community/dashboard/latest-posts.ts still inline the canonical predicate
 * verbatim — identical output, not yet routed through here.
 */
import type { Prisma } from "@prisma/client";

/** Org types that carry a member roster. `orgType` is nullable on User. */
export type OrgLensType = "BRAND" | "COMMUNITY" | string | null;

/** The acting org, as the lens builders need to see it. */
export interface OrgLens {
  /** The org's user id (`BrandMembership.brandId` / `Campaign.brandId`). */
  id: string;
  /** BRAND pins to its own campaigns; anything else uses the community lens. */
  orgType: OrgLensType;
}

/**
 * The brand DISPLAY lens' OR clauses, in a FIXED order the partition below
 * depends on: index 0 is the payable clause, the rest are display-only.
 *
 * Both null-side clauses are needed and neither is redundant: a NULL
 * `campaignId` does not match the `campaign` relation filter (Prisma cannot
 * traverse a null relation), so `{ campaign: { brandId: null } }` alone
 * silently drops every unattached account — the #1155 defect.
 */
function brandVisibleClauses(
  brandId: string,
): Prisma.ConnectedAccountWhereInput[] {
  return [
    { campaign: { brandId } },
    { campaignId: null },
    { campaign: { brandId: null } },
  ];
}

/** `userId` clause for one creator (scalar) or many (`in`). */
function userIdClause(
  creators: string | readonly string[],
): Prisma.ConnectedAccountWhereInput {
  return typeof creators === "string"
    ? { userId: creators }
    : { userId: { in: [...creators] } };
}

/**
 * The DISPLAY lens for one or more members of `org` — see the module doc.
 * A single creator id yields a scalar `userId`; an array yields `{ in: [...] }`.
 */
export function orgVisibleAccountWhere(
  creators: string | readonly string[],
  org: OrgLens,
): Prisma.ConnectedAccountWhereInput {
  return {
    ...userIdClause(creators),
    disconnectedAt: null,
    ...(org.orgType === "BRAND" ? { OR: brandVisibleClauses(org.id) } : {}),
  };
}

/**
 * The brand DISPLAY lens for ONE member — the metrics-route entry point.
 * Equivalent to `orgVisibleAccountWhere(creatorId, { id: brandId, orgType:
 * "BRAND" })`; kept as a named export because four routes read as "the
 * member-visible lens" at the call site.
 */
export function memberVisibleAccountWhere(
  creatorId: string,
  brandId: string,
): Prisma.ConnectedAccountWhereInput {
  return orgVisibleAccountWhere(creatorId, { id: brandId, orgType: "BRAND" });
}

/**
 * The PAYABLE half of the brand display lens: accounts on THIS brand's own
 * campaigns. Pay math may only ever run on posts selected by this.
 */
export function memberPayableAccountWhere(
  creatorId: string,
  brandId: string,
): Prisma.ConnectedAccountWhereInput {
  return {
    userId: creatorId,
    disconnectedAt: null,
    campaign: { brandId },
  };
}

/**
 * The DISPLAY-ONLY half of the brand display lens: the member's unattached
 * and personal-campaign accounts. Derived from {@link brandVisibleClauses} by
 * dropping the payable clause, so the two halves provably partition the
 * visible lens and cannot drift apart. Rows selected by this are $0 /
 * `onCampaign: false` and never enter any total.
 */
export function memberDisplayOnlyAccountWhere(
  creatorId: string,
  brandId: string,
): Prisma.ConnectedAccountWhereInput {
  return {
    userId: creatorId,
    disconnectedAt: null,
    OR: brandVisibleClauses(brandId).slice(1),
  };
}

/**
 * The CANONICAL org lens — org KPIs, view stats, trend alerts, digests.
 *
 * `scopeBrandId` set → only accounts on that brand's own campaigns (#244, the
 * money-adjacent lens: no display-only accounts). Omitted → the community
 * lens: every live account of the given members, unattached ones included.
 * This is the exact predicate lib/brand/overview.ts, lib/brand-view-stats.ts,
 * lib/community/dashboard/{content,latest-posts}.ts and
 * worker/creator-trend-alerts.ts each built by hand; new consumers must call
 * this instead of re-typing it.
 */
export function orgCanonicalAccountWhere(
  creators: string | readonly string[],
  scopeBrandId?: string,
): Prisma.ConnectedAccountWhereInput {
  return {
    ...userIdClause(creators),
    disconnectedAt: null,
    ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
  };
}
