/**
 * lib/admin/costs-per-user.ts — aggregation for GET /api/admin/costs/per-user
 * (the AdminCostsTab usage-based subsection). Next-side only (imports
 * next-auth-adjacent `effectivePlan`/pricing helpers) — NOT shared with the
 * worker; lib/usage/meter.ts stays the Node-only shared module.
 *
 * Candidate discovery is a small, FIXED number of bulk/grouped queries
 * (never one query per user): one UsageMonthly groupBy, one ScheduledPost
 * groupBy, one Video groupBy (current month only), one bounded paying-user
 * scan. Every per-user number (posts, storage, usage[], cost) is then
 * computed in memory from those bulk results — no N+1 round-trip per row.
 */
import { prisma } from "@/lib/prisma";
import {
  effectivePlan,
  isRealStripeSubscriptionId,
  EFFECTIVE_PLAN_SELECT,
  type DbPlan,
  type Plan,
} from "@/lib/plan";
import {
  monthlyRevenueDetail,
  type RevenueBasis,
} from "@/lib/pricing-revenue";
import {
  costUsageRows,
  storageCostCentsExact,
  sumRational,
  roundCategoryCents,
  allocatePfmFlatFee,
  type UsageQuantityRow,
} from "@/lib/usage/cost-model";
import { USAGE_METERING_COVERAGE_STARTS_AT } from "@/lib/usage/launch";
import {
  sortCostRows,
  filterCostRows,
  collectOrgNames,
  DEFAULT_SORT_KEY,
  DEFAULT_SORT_DIR,
  type SortKey,
  type SortDir,
} from "@/lib/admin/costs-per-user-sort";

export type DataQuality =
  | "metered"
  // A metered figure whose QUANTITY is an estimate (estimatedQty=true) — the
  // provider didn't report an exact count (e.g. a streamed Groq chat with no
  // usage payload), so it's still real usage but the number is approximate.
  // Distinct from "metered" so the UI never shows an estimate as authoritative.
  | "metered-estimate"
  | "derived-retained-data"
  | "snapshot-estimate"
  | "allocated-estimate"
  | "unavailable";

/**
 * WHY a user's `currentMrrCents` is what it is — lets the UI label a tier that
 * is shown but NOT backed by real money (a trial or an operator grant) so an
 * admin never reads a trial/comp as revenue.
 *   - "subscription": a real Stripe `sub_` subscription — genuine MRR.
 *   - "trial":        an active free trial (tier shown, $0 revenue).
 *   - "granted":      operator/plan grant with no real sub (admin-override
 *                     sentinel or a plan tier set without a Stripe sub) — $0.
 *   - "none":         no revenue basis at all (e.g. a FREE user surfaced by
 *                     storage/usage) — tier shown plainly, $0, no label needed.
 */
export type MrrBasis = "subscription" | "trial" | "granted" | "none";

/**
 * QUALITY of `currentMrrCents` — orthogonal to {@link MrrBasis}, which says
 * whether the money is real at all (subscription vs trial vs comp). This says
 * how well we KNOW the amount:
 *   - "billed-exact":        recorded from what Stripe actually bills.
 *   - "list-price":          the sub is on a CURRENT list price id.
 *   - "legacy-price":        a PRE-V2 subscriber, priced at the owner-set
 *                            legacy plan price (lib/pricing-legacy.ts). KNOWN,
 *                            not guessed — but a cohort default rather than a
 *                            per-row measurement.
 *   - "list-price-estimate": UNKNOWN — no recorded amount, a missing or
 *                            RETIRED price id, and not in the legacy cohort, so
 *                            the tier's CURRENT list price is a GUESS.
 *   - "unavailable":         no revenue booked ($0) — nothing to qualify.
 */
export type MrrQuality =
  | "billed-exact"
  | "list-price"
  | "legacy-price"
  | "list-price-estimate"
  | "unavailable";

/** RevenueBasis (how the figure was derived) -> MrrQuality (how well we know it). */
function mrrQualityForBasis(basis: RevenueBasis): MrrQuality {
  switch (basis) {
    case "recorded-amount":
      return "billed-exact";
    case "list-price":
      return "list-price";
    case "legacy-price":
      return "legacy-price";
    case "list-price-estimate":
      return "list-price-estimate";
    case "none":
      return "unavailable";
  }
}

export interface CostPerUserUsageEntry {
  provider: string;
  operation: string;
  model: string;
  unit: string;
  quantity: string; // BigInt as decimal string
  quality: DataQuality;
}

export interface CostPerUserRow {
  userId: string;
  name: string | null;
  email: string;
  currentTier: Plan;
  /**
   * Org names this creator belongs to (BrandMembership → the org User's
   * brandName), split by `OrgType` and each sorted A→Z so the FIRST entry is a
   * stable "primary" for the cell and the sort. Empty = unaffiliated.
   * COMMUNITY (metrics-only leader org) and BRAND (pays creators) are kept
   * apart because "what is this community costing me" and "what is this brand
   * costing me" are two different questions the admin asks separately.
   */
  communities: string[];
  brands: string[];
  posts: { qty: number; quality: DataQuality };
  storage: { bytes: string; quality: DataQuality }; // BigInt as decimal string
  usage: CostPerUserUsageEntry[];
  /**
   * The AI/API slice of estCostCents on its own. Exposed because "usage" and
   * "cost" are different questions: raw metered quantities are in mixed units
   * (tokens, seconds, requests) and cannot be summed into one comparable
   * number, so the costed value is the only honest way to rank API usage.
   */
  usageCostCents: number;
  estCostCents: number;
  currentMrrCents: number;
  /** Why currentMrrCents is what it is — see MrrBasis. Drives the tier label. */
  mrrBasis: MrrBasis;
  /** How well the AMOUNT is known — see MrrQuality. Drives the MRR badge. */
  mrrQuality: MrrQuality;
  marginCents: number;
  /** `User.lastActiveDate` as ISO, or null when the user has never been active. */
  lastActiveAt: string | null;
}

export interface CostsByCategoryCents {
  usageCents: number;
  storageCents: number;
  pfmCents: number;
}

export interface TierAverage {
  count: number;
  avgCostCents: number;
  avgMarginCents: number;
  /**
   * How many of this tier's `count` rows had their revenue ESTIMATED from the
   * tier list price rather than known (mrrQuality "list-price-estimate").
   *
   * `avgMarginCents` is computed from per-row margin, which is
   * `currentMrrCents - estCostCents` — so every estimated row propagates its
   * revenue uncertainty straight into this average. A tier whose grandfathered
   * subscribers are all priced at the CURRENT list price shows an average
   * margin that is wrong by the same amount. Surfacing the count is what stops
   * the aggregate from laundering per-row estimates into a confident total.
   */
  estimatedRevenueCount: number;
  /**
   * How many of this tier's `count` rows were priced at the LEGACY plan price
   * (mrrQuality "legacy-price") rather than from a per-row measurement.
   *
   * Distinct from `estimatedRevenueCount` on purpose: a legacy row is a KNOWN
   * price (the owner's pre-V2 figure), so it is not an estimate — but it is
   * still a COHORT default, and an admin reading an average margin deserves to
   * know how much of the tier is carried by it. Today this is expected to be
   * nearly 100% of PRO/MAX; after the Stripe backfill runs it should fall as
   * rows gain real recorded amounts.
   */
  legacyPricedCount: number;
}

export interface CostsPerUserResult {
  month: string; // YYYY-MM, echoes the (validated) requested month
  coverageStartsAt: string;
  rows: CostPerUserRow[];
  page: number;
  limit: number;
  /** Rows matching the current filter (the full table when unfiltered). */
  totalUsers: number;
  unallocatedCents: number;
  byCategory: CostsByCategoryCents;
  totalsCents: number;
  tierAverages: Record<string, TierAverage>;
  /**
   * Every org name in the UNFILTERED set, for the filter menus — so picking a
   * community never empties the brand menu, and so the menus list orgs that
   * are not on the current page.
   */
  orgs: { communities: string[]; brands: string[] };
  /**
   * Σ estimated cost and Σ MRR over the CURRENT SELECTION (all matching rows,
   * not just the returned page). This is the "what is this community/brand
   * costing me" number: filter to an org, read one line.
   */
  selectionCostCents: number;
  selectionMrrCents: number;
}

/** "YYYY-MM" — strict, no other separators/lengths accepted. */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidMonthParam(month: string): boolean {
  if (!MONTH_RE.test(month)) return false;
  const [yearStr] = month.split("-");
  const year = Number(yearStr);
  // Sane bound — rejects garbage like "0000-01" or "9999-12" without
  // hardcoding a moving "current year" ceiling that would need maintenance.
  return year >= 2000 && year <= 2999;
}

/** First-of-month UTC Date for a validated "YYYY-MM" string. */
export function monthParamToDate(month: string): Date {
  const [year, mon] = month.split("-").map(Number);
  return new Date(Date.UTC(year, mon - 1, 1));
}

function nextMonthUtc(monthStart: Date): Date {
  return new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
}

function isCurrentMonth(monthStart: Date): boolean {
  const now = new Date();
  return (
    monthStart.getUTCFullYear() === now.getUTCFullYear() &&
    monthStart.getUTCMonth() === now.getUTCMonth()
  );
}

/**
 * A "PFM-accepted target" — a PostTarget PFM confirmed by assigning a
 * providerPostId, on a connected account routed through Post for Me,
 * created within the requested month. This is the unit the flat PFM fee is
 * allocated against (see lib/usage/cost-model.ts allocatePfmFlatFee).
 */
async function countPfmAcceptedTargetsByUser(
  monthStart: Date,
  monthEnd: Date,
): Promise<Map<string, number>> {
  const rows = await prisma.postTarget.findMany({
    where: {
      providerPostId: { not: null },
      createdAt: { gte: monthStart, lt: monthEnd },
      connectedAccount: { provider: "POST_FOR_ME" },
    },
    select: { scheduledPost: { select: { userId: true } } },
  });
  const byUser = new Map<string, number>();
  for (const row of rows) {
    const userId = row.scheduledPost.userId;
    byUser.set(userId, (byUser.get(userId) ?? 0) + 1);
  }
  return byUser;
}

/** Candidate userIds with any UsageMonthly usage row (user:* attribution) this month. */
async function usersWithUsage(monthStart: Date): Promise<Set<string>> {
  const rows = await prisma.usageMonthly.groupBy({
    by: ["userId"],
    where: { month: monthStart, userId: { not: null } },
  });
  return new Set(rows.map((r) => r.userId).filter((id): id is string => !!id));
}

/** Candidate userIds with any ScheduledPost created this month (surviving rows only). */
async function usersWithPosts(monthStart: Date, monthEnd: Date): Promise<Map<string, number>> {
  const rows = await prisma.scheduledPost.groupBy({
    by: ["userId"],
    where: { createdAt: { gte: monthStart, lt: monthEnd } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.userId, r._count._all]));
}

/** Candidate userIds with current stored video bytes > 0 (live snapshot). */
async function usersWithStorage(): Promise<Map<string, bigint>> {
  const rows = await prisma.video.groupBy({
    by: ["userId"],
    _sum: { sizeBytes: true },
  });
  const byUser = new Map<string, bigint>();
  for (const r of rows) {
    const sum = r._sum.sizeBytes ?? BigInt(0);
    if (sum > BigInt(0)) byUser.set(r.userId, sum);
  }
  return byUser;
}

/**
 * Bounded candidate set of users who MIGHT have current revenue — narrows to
 * an active-subscription-shaped WHERE (paid plan tier or a real Stripe sub)
 * so this stays proportional to the paying-user count, not the whole table.
 * `effectivePlan`/`monthlyRevenueForSubscription` (exact tier/$) are then
 * computed in memory per candidate.
 */
async function candidatePayingUsers(): Promise<
  Array<{
    id: string;
    name: string | null;
    email: string;
    plan: DbPlan;
    trialEndsAt: Date | null;
    stripeSubscriptionId: string | null;
    stripePriceId: string | null;
    stripePriceAmountCents: number | null;
    stripePriceInterval: string | null;
    createdAt: Date;
    trialDecisionMade: boolean;
    lastActiveDate: Date | null;
    role: string;
    adminRole: string;
  }>
> {
  return prisma.user.findMany({
    where: {
      role: "CREATOR",
      adminRole: { not: "ADMIN" },
      OR: [
        { plan: { in: ["PRO", "MAX", "ADMIN"] } },
        { stripeSubscriptionId: { not: null } },
      ],
    },
    select: {
      id: true,
      name: true,
      email: true,
      ...EFFECTIVE_PLAN_SELECT,
      stripePriceId: true,
      // The REAL billed amount — what actually prices a grandfathered
      // subscriber. Without it every legacy row falls back to list price.
      stripePriceAmountCents: true,
      stripePriceInterval: true,
      // Best available "subscriber since" evidence — the ONLY thing that will
      // distinguish a pre-V2 legacy subscriber from a NEW V2 subscriber once
      // the V2 list prices go live. See lib/pricing-legacy.ts.
      createdAt: true,
      lastActiveDate: true,
      role: true,
      adminRole: true,
    },
  });
}

/** Fetch identity + plan fields for an arbitrary set of candidate userIds. */
async function fetchUserIdentities(userIds: readonly string[]): Promise<
  Map<
    string,
    {
      id: string;
      name: string | null;
      email: string;
      plan: DbPlan;
      trialEndsAt: Date | null;
      stripeSubscriptionId: string | null;
      stripePriceId: string | null;
      stripePriceAmountCents: number | null;
      stripePriceInterval: string | null;
      createdAt: Date;
      trialDecisionMade: boolean;
      lastActiveDate: Date | null;
    }
  >
> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.user.findMany({
    where: { id: { in: [...userIds] }, role: "CREATOR", adminRole: { not: "ADMIN" } },
    select: {
      id: true,
      name: true,
      email: true,
      ...EFFECTIVE_PLAN_SELECT,
      stripePriceId: true,
      // The REAL billed amount — what actually prices a grandfathered
      // subscriber. Without it every legacy row falls back to list price.
      stripePriceAmountCents: true,
      stripePriceInterval: true,
      // Best available "subscriber since" evidence — the ONLY thing that will
      // distinguish a pre-V2 legacy subscriber from a NEW V2 subscriber once
      // the V2 list prices go live. See lib/pricing-legacy.ts.
      createdAt: true,
      lastActiveDate: true,
    },
  });
  return new Map(rows.map((r) => [r.id, r]));
}

interface UsageRowLite {
  userId: string | null;
  provider: string;
  operation: string;
  model: string;
  unit: string;
  quantity: bigint;
  estimatedQty: boolean;
}

/** Every candidate's raw metered usage rows for the month, in ONE query. */
async function fetchUsageRows(
  monthStart: Date,
  userIds: readonly string[],
): Promise<UsageRowLite[]> {
  if (userIds.length === 0) return [];
  return prisma.usageMonthly.findMany({
    where: { month: monthStart, userId: { in: [...userIds] } },
    select: {
      userId: true,
      provider: true,
      operation: true,
      model: true,
      unit: true,
      quantity: true,
      estimatedQty: true,
    },
  });
}

interface UserOrgs {
  communities: string[];
  brands: string[];
}

/** Same label `filterCostRows` compares against — never a raw untrimmed name. */
function orgDisplayName(brand: {
  brandName: string | null;
  name: string | null;
  email: string;
}): string {
  return brand.brandName?.trim() || brand.name?.trim() || brand.email;
}

/**
 * Org affiliations for every candidate, in ONE query (never per-row), split by
 * `OrgType`. A creator can sit on several rosters, so each side is a list; both
 * are sorted A→Z so the primary used by the community/brand sort is
 * deterministic rather than insertion-ordered.
 */
async function fetchOrgsByUser(userIds: readonly string[]): Promise<Map<string, UserOrgs>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.brandMembership.findMany({
    where: { creatorId: { in: [...userIds] } },
    select: {
      creatorId: true,
      brand: { select: { brandName: true, name: true, email: true, orgType: true } },
    },
  });
  const byUser = new Map<string, UserOrgs>();
  for (const row of rows) {
    // brandName is the org's own display name; fall back through the account
    // name to the email so an unnamed org is still identifiable (admin-only
    // surface) instead of collapsing every unnamed org into one bucket.
    const label = orgDisplayName(row.brand);
    const orgs = byUser.get(row.creatorId) ?? { communities: [], brands: [] };
    if (row.brand.orgType === "COMMUNITY") orgs.communities.push(label);
    else orgs.brands.push(label);
    byUser.set(row.creatorId, orgs);
  }
  for (const orgs of byUser.values()) {
    orgs.communities.sort((a, b) => a.localeCompare(b));
    orgs.brands.sort((a, b) => a.localeCompare(b));
  }
  return byUser;
}

/**
 * Every BrandMembership creator on the filtered community and/or brand — the
 * full roster, not the activity subset.
 *
 * Candidate discovery is usage/posts/storage/revenue. Filtering that set by
 * org name silently drops students who did nothing in the selected month
 * (Credit Catalyst Community showed 35 activity rows; the roster is larger).
 * When a filter is on, union the roster in so the table paginates the real
 * membership list. No query when both filters are empty.
 */
async function fetchRosterCreatorIds(
  community: string | null,
  brand: string | null,
): Promise<Set<string>> {
  if (!community && !brand) return new Set();

  const types: Array<"COMMUNITY" | "BRAND"> = [];
  if (community) types.push("COMMUNITY");
  if (brand) types.push("BRAND");

  const nameOr: Array<{ brandName: string } | { name: string } | { email: string }> = [];
  if (community) {
    nameOr.push({ brandName: community }, { name: community }, { email: community });
  }
  if (brand) {
    nameOr.push({ brandName: brand }, { name: brand }, { email: brand });
  }

  const rows = await prisma.brandMembership.findMany({
    where: { brand: { orgType: { in: types }, OR: nameOr } },
    select: {
      creatorId: true,
      brand: { select: { brandName: true, name: true, email: true, orgType: true } },
    },
  });

  const communityIds = new Set<string>();
  const brandIds = new Set<string>();
  for (const row of rows) {
    const label = orgDisplayName(row.brand);
    if (community && row.brand.orgType === "COMMUNITY" && label === community) {
      communityIds.add(row.creatorId);
    }
    if (brand && row.brand.orgType === "BRAND" && label === brand) {
      brandIds.add(row.creatorId);
    }
  }
  if (community && brand) {
    return new Set([...communityIds].filter((id) => brandIds.has(id)));
  }
  return community ? communityIds : brandIds;
}

const NO_ORGS: UserOrgs = { communities: [], brands: [] };

export interface GetCostsPerUserOptions {
  month: string; // pre-validated "YYYY-MM"
  page: number;
  limit: number;
  /** Pre-validated against the SORT_KEYS allow-list by the route. */
  sortKey?: SortKey;
  sortDir?: SortDir;
  /**
   * Narrow to one community and/or one brand. Free-text org NAMES, compared by
   * equality in memory (never interpolated into a query); an unknown name
   * simply matches no rows.
   */
  community?: string | null;
  brand?: string | null;
}

export async function getCostsPerUser(opts: GetCostsPerUserOptions): Promise<CostsPerUserResult> {
  const monthStart = monthParamToDate(opts.month);
  const monthEnd = nextMonthUtc(monthStart);
  const showStorage = isCurrentMonth(monthStart);

  const communityFilter = opts.community || null;
  const brandFilter = opts.brand || null;

  const [usageUserIds, postsByUser, storageByUser, payingCandidates, pfmTargetsByUser, rosterIds] =
    await Promise.all([
      usersWithUsage(monthStart),
      usersWithPosts(monthStart, monthEnd),
      showStorage ? usersWithStorage() : Promise.resolve(new Map<string, bigint>()),
      candidatePayingUsers(),
      countPfmAcceptedTargetsByUser(monthStart, monthEnd),
      fetchRosterCreatorIds(communityFilter, brandFilter),
    ]);

  // Union every candidate source, then resolve identities for the ones NOT
  // already covered by candidatePayingUsers (usage/posts/storage activity).
  const payingIds = new Set(payingCandidates.map((u) => u.id));
  const needsIdentity = new Set<string>();
  for (const id of usageUserIds) if (!payingIds.has(id)) needsIdentity.add(id);
  for (const id of postsByUser.keys()) if (!payingIds.has(id)) needsIdentity.add(id);
  for (const id of storageByUser.keys()) if (!payingIds.has(id)) needsIdentity.add(id);
  // Filtered view: quiet roster members have no usage/posts/revenue, so they
  // never enter the union above. Add them here or the community filter only
  // lists the activity subset (the 35-student bug).
  for (const id of rosterIds) if (!payingIds.has(id)) needsIdentity.add(id);
  // PFM-target owners are ALSO candidates: a user whose ONLY activity this month
  // is owning a PFM-accepted target (its ScheduledPost may have been created in
  // an EARLIER month, so it never surfaces via usersWithPosts) would otherwise
  // be missing from the union — their allocated $50 share would then fold into
  // unallocatedCents instead of appearing on their own row. fetchUserIdentities
  // still applies the creator-class scope (role=CREATOR, adminRole≠ADMIN), so
  // admin/brand-owned targets resolve to nothing here and correctly fall through
  // to the excluded-owner fold-back below — the creator-scope rule is preserved.
  for (const id of pfmTargetsByUser.keys()) if (!payingIds.has(id)) needsIdentity.add(id);

  const extraIdentities = await fetchUserIdentities([...needsIdentity]);

  interface Candidate {
    id: string;
    name: string | null;
    email: string;
    plan: DbPlan;
    trialEndsAt: Date | null;
    stripeSubscriptionId: string | null;
    stripePriceId: string | null;
    stripePriceAmountCents: number | null;
    stripePriceInterval: string | null;
    createdAt: Date;
    trialDecisionMade: boolean;
    lastActiveDate: Date | null;
  }
  const allCandidates = new Map<string, Candidate>();
  for (const u of payingCandidates) allCandidates.set(u.id, u);
  for (const [id, u] of extraIdentities) allCandidates.set(id, u);

  // Raw usage rows (already scoped to user:* attribution + this month) and org
  // affiliations for every candidate — one bulk query each, never per-row.
  const candidateIds = [...allCandidates.keys()];
  const [usageRows, orgsByUser] = await Promise.all([
    fetchUsageRows(monthStart, candidateIds),
    fetchOrgsByUser(candidateIds),
  ]);
  const usageByUser = new Map<string, UsageRowLite[]>();
  for (const row of usageRows) {
    if (!row.userId) continue;
    const list = usageByUser.get(row.userId) ?? [];
    list.push(row);
    usageByUser.set(row.userId, list);
  }

  const pfmAllocation = allocatePfmFlatFee(pfmTargetsByUser);

  const rows: CostPerUserRow[] = [];
  // Full-set category/tier accumulators — updated inline as each row is
  // built so the rollup never needs a second pass or a re-derivation of the
  // per-row cost split (estCostCents alone doesn't carry usage/storage/pfm
  // separately, so this is the only point that has all three at once).
  let usageCentsTotal = 0;
  let storageCentsTotal = 0;
  let pfmCentsTotal = 0;
  const tierBuckets = new Map<
    string,
    {
      count: number;
      costSum: number;
      marginSum: number;
      estimatedRevenue: number;
      legacyRevenue: number;
    }
  >();
  // currentMrrCents is a CURRENT-STATE figure (matches the design doc + the
  // admin MRR query) — captured once, applied to every row regardless of the
  // requested month.
  const nowMs = Date.now();

  for (const [userId, u] of allCandidates) {
    const tier = effectivePlan({
      plan: u.plan,
      trialEndsAt: u.trialEndsAt,
      stripeSubscriptionId: u.stripeSubscriptionId,
      trialDecisionMade: u.trialDecisionMade,
    });

    // Revenue must reflect REAL money (PR #898 S1, overrides the design doc's
    // "use effectivePlan()" line). currentMrrCents is gated on the SAME predicate
    // the admin MRR query uses (app/api/admin/route.ts:233 — plan in [PRO,MAX] +
    // a real `sub_` id + NOT inside an active free trial), so a trial or an
    // operator comp is never booked as margin-inflating revenue. Using
    // effectivePlan() (which returns MAX during a trial) booked phantom $99 MRR —
    // that was the bug. A canceled-but-paid-through sub (still `sub_`, plan still
    // PRO/MAX, trial ended) is counted here EXACTLY as the admin query counts it.
    const hasRealSub = isRealStripeSubscriptionId(u.stripeSubscriptionId);
    const inActiveTrial = u.trialEndsAt !== null && u.trialEndsAt.getTime() > nowMs;
    const isRevenueSubscriber =
      hasRealSub && (u.plan === "PRO" || u.plan === "MAX") && !inActiveTrial;
    // The AMOUNT and its PROVENANCE together. A grandfathered subscriber
    // (spec P4 — retired Stripe price, no recorded amount) is priced at the
    // owner-set LEGACY plan price, and `revenue.basis` says so, so the table
    // renders "Legacy" rather than a confident current-list figure. Reporting a
    // legacy MAX subscriber as $349/mo against a ~$345 cost — the absurd margin
    // in the owner's screenshot — is the defect this replaces. Anything the
    // legacy rule does NOT cover still falls back to a LABELLED estimate.
    const revenue = monthlyRevenueDetail({
      plan: u.plan,
      stripePriceId: u.stripePriceId,
      stripePriceAmountCents: u.stripePriceAmountCents,
      stripePriceInterval: u.stripePriceInterval,
      // Account creation is the best "subscriber since" evidence this schema
      // has (there is no subscription-start column, and the 110 null-price MAX
      // rows have no subscription object to read one off). It is consulted
      // ONLY after the exact sources fail, and only to decide pre/post-V2.
      subscriberSince: u.createdAt,
    });
    const currentMrrCents = isRevenueSubscriber
      ? Math.round(revenue.amount * 100)
      : 0;
    // No revenue booked ⇒ nothing to qualify, whatever the basis would say.
    const mrrQuality: MrrQuality = isRevenueSubscriber
      ? mrrQualityForBasis(revenue.basis)
      : "unavailable";
    // Label the tier when it is shown but NOT backed by real money.
    const paidTierShown =
      tier === "PRO" || tier === "MAX" || tier === "ADMIN";
    let mrrBasis: MrrBasis;
    if (isRevenueSubscriber) mrrBasis = "subscription";
    // Any active trial is a "trial", INCLUDING a Stripe-native trial (its
    // stripeSubscriptionId already starts with "sub_"): isRevenueSubscriber is
    // false whenever the trial is active, so a real sub id here still means a
    // trial, not a grant. (Guarding this on !hasRealSub mislabeled Stripe-native
    // trials as "granted" — codex re-gate finding.)
    else if (inActiveTrial) mrrBasis = "trial";
    else if (paidTierShown || (u.stripeSubscriptionId !== null && !hasRealSub)) mrrBasis = "granted";
    else mrrBasis = "none";

    const postsQty = postsByUser.get(userId) ?? 0;
    const storageBytes = showStorage ? (storageByUser.get(userId) ?? BigInt(0)) : BigInt(0);
    const hasUsage = usageByUser.has(userId);
    const hasRevenue = currentMrrCents > 0;
    const pfmCostCents = pfmAllocation.allocated.get(userId) ?? 0;

    // "zero-usage users included only when they have revenue" — a candidate with
    // nothing to show at all is dropped rather than padding the table. Three
    // things still count as "something to show":
    //   - a PFM allocation (PR #898 S5): a PFM-only creator (only monthly
    //     activity is owning a PFM-accepted target, whose ScheduledPost may have
    //     been created in an earlier month) must get their own row so their $50
    //     is attributed to them, not folded into unallocatedCents;
    //   - a trial/granted paid tier (PR #898 S1): now that a trial/comp books
    //     $0 revenue, a zero-activity trial/granted user would otherwise vanish —
    //     but the whole point of labeling the tier is that the admin SEES these
    //     users are NOT paying, so keep them and let the "(trial)"/"(granted)"
    //     label carry the meaning.
    const showAsTierRow = mrrBasis === "trial" || mrrBasis === "granted";
    const onFilteredRoster = rosterIds.has(userId);
    if (
      postsQty === 0 &&
      storageBytes === BigInt(0) &&
      !hasUsage &&
      !hasRevenue &&
      pfmCostCents === 0 &&
      !showAsTierRow &&
      !onFilteredRoster
    ) {
      continue;
    }

    const usageEntries = (usageByUser.get(userId) ?? []).map((r) => ({
      provider: r.provider,
      operation: r.operation,
      model: r.model,
      unit: r.unit,
      quantity: r.quantity.toString(),
      // PR #898 S4: an estimated quantity (provider didn't report an exact count)
      // must NOT be shown as authoritative "Metered" — reflect estimatedQty.
      quality: (r.estimatedQty ? "metered-estimate" : "metered") as DataQuality,
    }));

    const usageQuantityRows: UsageQuantityRow[] = (usageByUser.get(userId) ?? []).map((r) => ({
      provider: r.provider,
      operation: r.operation,
      model: r.model,
      unit: r.unit,
      quantity: r.quantity,
    }));
    const costedUsage = costUsageRows(usageQuantityRows);
    const usageCostExact = sumRational(costedUsage.map((c) => c.costCents));
    const usageCostCents = roundCategoryCents(usageCostExact);

    const storageCostCents = roundCategoryCents(storageCostCentsExact(storageBytes));

    const estCostCents = usageCostCents + storageCostCents + pfmCostCents;
    const marginCents = currentMrrCents - estCostCents;

    rows.push({
      userId,
      name: u.name,
      email: u.email,
      currentTier: tier,
      communities: (orgsByUser.get(userId) ?? NO_ORGS).communities,
      brands: (orgsByUser.get(userId) ?? NO_ORGS).brands,
      posts: { qty: postsQty, quality: "derived-retained-data" },
      storage: {
        bytes: storageBytes.toString(),
        quality: showStorage ? "snapshot-estimate" : "unavailable",
      },
      usage: usageEntries,
      usageCostCents,
      estCostCents,
      currentMrrCents,
      mrrBasis,
      mrrQuality,
      marginCents,
      lastActiveAt: u.lastActiveDate?.toISOString() ?? null,
    });

    // Quiet roster-only rows exist so a community filter lists every student.
    // They are $0 and must not change platform-wide rollups / tier averages
    // (those stay activity-based, same as the unfiltered table).
    const isQuietRosterOnly =
      onFilteredRoster &&
      postsQty === 0 &&
      storageBytes === BigInt(0) &&
      !hasUsage &&
      !hasRevenue &&
      pfmCostCents === 0 &&
      !showAsTierRow;
    if (!isQuietRosterOnly) {
      usageCentsTotal += usageCostCents;
      storageCentsTotal += storageCostCents;
      pfmCentsTotal += pfmCostCents;
      const bucket = tierBuckets.get(tier) ?? {
        count: 0,
        costSum: 0,
        marginSum: 0,
        estimatedRevenue: 0,
        legacyRevenue: 0,
      };
      bucket.count += 1;
      bucket.costSum += estCostCents;
      bucket.marginSum += marginCents;
      if (mrrQuality === "list-price-estimate") bucket.estimatedRevenue += 1;
      // Counted SEPARATELY from the estimate count — a legacy row is a known
      // price, so folding it into `estimatedRevenue` would overstate how much of
      // this tier's average margin is a guess, and dropping it entirely would
      // hide that the average rests on a cohort default.
      if (mrrQuality === "legacy-price") bucket.legacyRevenue += 1;
      tierBuckets.set(tier, bucket);
    }
  }

  // The filter menus list every org across the UNFILTERED set, so choosing a
  // community never empties the brand menu (and both list orgs that are not on
  // the current page).
  const orgs = collectOrgNames(rows);

  // FILTER, then SORT, then page — in that order, and all three on the FULL
  // candidate set. Sorting or filtering a truncated page (client-side or
  // otherwise) would show "the top spender on page 1" and silently mislabel it
  // as the top spender overall. Key/direction are pre-validated against the
  // SORT_KEYS allow-list at the route boundary; defaults preserve the
  // historical estCost-desc ordering. See lib/admin/costs-per-user-sort.ts
  // (incl. its NULLS-LAST rule).
  const selectedRows = filterCostRows(rows, {
    community: opts.community,
    brand: opts.brand,
  });
  const sortedRows = sortCostRows(
    selectedRows,
    opts.sortKey ?? DEFAULT_SORT_KEY,
    opts.sortDir ?? DEFAULT_SORT_DIR,
  );

  // The "what is this community/brand costing me" line: summed over every
  // matching row, never just the page.
  let selectionCostCents = 0;
  let selectionMrrCents = 0;
  for (const row of selectedRows) {
    selectionCostCents += row.estCostCents;
    selectionMrrCents += row.currentMrrCents;
  }

  // PFM invariant guard. allocatePfmFlatFee spreads the flat $50 across EVERY
  // PFM-accepted-target owner (countPfmAcceptedTargetsByUser is intentionally
  // un-creator-scoped so no PFM spend is missed), but some of those owners are
  // excluded from the reported rows — an adminRole:"ADMIN" creator dogfooding
  // via PFM, a non-CREATOR poster (both dropped by the creator-scope filter in
  // fetchUserIdentities/candidatePayingUsers), or a candidate removed by the
  // zero-everything filter above. Their allocated share is accumulated into
  // NEITHER pfmCentsTotal (survivors only) NOR the allocator's unallocatedCents
  // (which is 0 the moment any target exists), so it would silently vanish and
  // break the design invariant Σ byCategory.pfmCents + unallocatedCents === 5000
  // at the API/rollup level (allocatePfmFlatFee only guarantees it internally).
  // Fold every excluded owner's share back into unallocatedCents to restore it.
  const reportedUserIds = new Set(rows.map((r) => r.userId));
  let pfmFoldedBackCents = 0;
  for (const [userId, cents] of pfmAllocation.allocated) {
    if (!reportedUserIds.has(userId)) pfmFoldedBackCents += cents;
  }
  const unallocatedCents = pfmAllocation.unallocatedCents + pfmFoldedBackCents;

  // Selection size BEFORE pagination. byCategory/totalsCents/tierAverages stay
  // deliberately PLATFORM-WIDE (the accumulators above cover every candidate):
  // the PFM $50 flat-fee allocation line must not appear to shrink just because
  // the admin filtered to one org. Filtered money is reported separately, in
  // selectionCostCents/selectionMrrCents.
  const totalUsers = sortedRows.length;

  const tierAverages: Record<string, TierAverage> = {};
  for (const [tier, bucket] of tierBuckets) {
    tierAverages[tier] = {
      count: bucket.count,
      avgCostCents: Math.round(bucket.costSum / bucket.count),
      avgMarginCents: Math.round(bucket.marginSum / bucket.count),
      estimatedRevenueCount: bucket.estimatedRevenue,
      legacyPricedCount: bucket.legacyRevenue,
    };
  }

  const paged = sortedRows.slice(
    (opts.page - 1) * opts.limit,
    (opts.page - 1) * opts.limit + opts.limit,
  );

  return {
    month: opts.month,
    coverageStartsAt: USAGE_METERING_COVERAGE_STARTS_AT,
    rows: paged,
    page: opts.page,
    limit: opts.limit,
    totalUsers,
    unallocatedCents,
    byCategory: {
      usageCents: usageCentsTotal,
      storageCents: storageCentsTotal,
      pfmCents: pfmCentsTotal,
    },
    totalsCents: usageCentsTotal + storageCentsTotal + pfmCentsTotal,
    tierAverages,
    orgs,
    selectionCostCents,
    selectionMrrCents,
  };
}
