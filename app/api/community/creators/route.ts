/**
 * GET /api/community/creators
 *
 * The community LEADER's creator-list ROSTER. Each row shows the member's
 * identity, connected-account handle chips, a single portfolio link, the
 * creator-written About (headline + bio, with a marketplace fallback), and the
 * member's currently-active deal chips.
 *
 * ONE ROSTER SHAPE: every row is built by the SHARED `buildOrgRosterRow`
 * (lib/org/roster-row.ts) — the exact builder GET /api/brand/creators uses, so
 * the two payloads have the same keys by construction and both pages can
 * render the SAME roster component (components/org/OrgCreatorsRoster).
 *
 * MONEY-FREE: this path carries NO earnings/pay of any kind (CR-8) — the
 * shared row's `totalPaid` key is simply never passed here, so it is absent
 * from the response rather than zeroed. `email` is a key on both sides but the
 * community lens never fills it (null), matching the recorded decision on the
 * community creator-DETAIL route: name/handle/metrics only, never PII like
 * email; a leader who needs it uses .../[id]/info.
 *
 * Aggregation is cross-brand — grouped by member `userId`, never a single
 * `campaignId` (the "layer above brands" model). Guarded by
 * `requireCommunityLeader()`, whose `communityId` is ALWAYS session-resolved —
 * a client can never supply it, so a leader of community A can never fetch
 * community B's roster.
 *
 * Route-specific User + Campaign + BrandMembership queries build the card
 * fields; the shared `aggregateMembers` (id/name/image + views/videos) is read
 * ONLY, never widened (F9). See tmp/community-features-plan-2026-07.md §3.1.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import { getMarketplaceAbout } from "@/lib/marketplace/public-about";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";
import {
  TRACKER_MEMBERSHIP_SELECT,
  trackerFieldsFromRow,
  type TrackerFieldsPayload,
} from "@/lib/org/tracker";
import {
  latestEntryPerCreatorQuery,
  truncateBodyPreview,
  type LatestProgressLogEntryPayload,
} from "@/lib/org/progress-log";
import {
  buildOrgRosterRow,
  type OrgRosterAccount,
  type OrgRosterCreator,
  type OrgRosterDeal,
} from "@/lib/org/roster-row";
import { aggregateMembers } from "../dashboard/aggregate";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import { collapseLiveAccountCards } from "@/lib/accounts/collapse-live-cards";

/** An empty tracker payload for a member with no tracker data set. */
const EMPTY_TRACKER: TrackerFieldsPayload = {
  light: null,
  startDate: null,
  milestone: null,
  notes: null,
  phase: null,
};

/**
 * The membership `select` for the roster read: the join date, portfolio URL,
 * the org-assigned status relation, and the tracker columns + phase relation —
 * all riding ONE query (no N+1). Uses `select` (NOT `include`), so the scalar
 * tracker columns are named explicitly. Exported so a query-shape test can
 * validate it against the REAL generated Prisma client (mirror-check that this
 * side stays correct).
 *
 * `joinedAt` is here because the shared canonical RANKING breaks ties on it
 * (lib/org/creator-sort.ts). Without it this roster's equal-views/equal-videos
 * members fell back to input order and could rank differently from the brand
 * table given identical data.
 */
export const COMMUNITY_ROSTER_MEMBERSHIP_SELECT = {
  creatorId: true,
  joinedAt: true,
  portfolioUrl: true,
  // Org-assigned member status — included in the SAME membership read
  // (no extra query, no N+1).
  status: { select: { id: true, label: true, color: true } },
  // Org progress-tracker fields — ride the SAME membership read too.
  ...TRACKER_MEMBERSHIP_SELECT,
} as const;

/** One connected-account handle chip on a creator card (shared shape). */
export type CommunityCreatorAccount = OrgRosterAccount;

/** One non-archived campaign↔brand pairing surfaced as a "deal" chip. */
export type CommunityCreatorDeal = OrgRosterDeal;

/**
 * A creator-list row — the SHARED roster shape (lib/org/roster-row.ts), minus
 * MONEY: `totalPaid` is never populated on this lens (CR-8).
 */
export type CommunityCreatorRow = OrgRosterCreator;

export interface CommunityCreatorsResponse {
  communityName: string;
  creators: CommunityCreatorRow[];
  /** True when the roster exceeded {@link ROSTER_CAP} and was truncated. */
  truncated: boolean;
}

/**
 * Hard cap on the roster size read + rendered (CR-12 / §11 CONCERN). Enforced
 * IN the DB query (`take`), not a post-fetch JS slice, so a >cap roster never
 * triggers an unbounded read. A truncated roster surfaces `truncated: true` and
 * logs an ops warning. Rosters are far below this pre-launch.
 */
const ROSTER_CAP = 500;

export async function GET() {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const communityName = leader.communityName ?? "Community";

  // Route-specific, DETERMINISTIC, DB-CAPPED member fan-out. Ordered by
  // creatorId so a >cap roster truncates the SAME way every request; the cap
  // lives in the query (`take`), never a JS slice on an unbounded read.
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: leader.communityId },
    select: { creatorId: true },
    orderBy: { creatorId: "asc" },
    take: ROSTER_CAP + 1,
  });
  const truncated = memberships.length > ROSTER_CAP;
  if (truncated) {
    console.warn(
      `[community/creators] roster for community ${leader.communityId} exceeds ${ROSTER_CAP} members; truncating to ${ROSTER_CAP}`,
    );
  }
  const memberIds = memberships.slice(0, ROSTER_CAP).map((m) => m.creatorId);

  if (memberIds.length === 0) {
    const empty: CommunityCreatorsResponse = {
      communityName,
      creators: [],
      truncated: false,
    };
    return NextResponse.json(empty);
  }

  // Phase 1: everything that only needs the member id set. `aggregateMembers`
  // stays READ-ONLY (id/name/image + views/videos/brands/campaigns); the card
  // fields come from SEPARATE route-specific selects (F9).
  const [
    rows,
    creatorFields,
    dealCampaigns,
    connectedAccounts,
    marketplaceAbout,
    memberPortfolios,
    latestEntries,
    profileUrls,
  ] = await Promise.all([
      aggregateMembers(memberIds, "all", leader.communityId),
      // Route-specific creator About + canonical-URL inputs (NOT via aggregate).
      prisma.user.findMany({
        where: { id: { in: memberIds } },
        select: {
          id: true,
          creatorHeadline: true,
          creatorBio: true,
          marketplaceSlug: true,
          role: true,
          marketplaceHidden: true,
        },
      }),
      // Route-specific UGC DEALS query — MUST select `userId` (Campaign is
      // userId-keyed; without it rows can't be assigned to a creator, F9).
      // Non-archived, brand-linked campaigns whose brand is a real BRAND org.
      //
      // `brand.orgType: "BRAND"` is the whole predicate, and it REPLACES the
      // narrower `NOT: { brandId: leader.communityId }` this query used to
      // carry. Excluding only the VIEWING community was not enough: every
      // community auto-creates one membership campaign per member (named
      // "<Community> UGC Program", brandId = the community), so a member who
      // also belongs to a SECOND community had that community's membership
      // vehicle rendered as a deal chip on this roster — e.g. "Creator
      // Catalyst UGC Program — Creator Catalyst" (owner, 2026-08-20: the
      // community a creator is in is not a deal they are in). A community's
      // own program campaign is never a UGC deal on any lens, so the rule is
      // stated once, positively, on the brand's org type.
      prisma.campaign.findMany({
        where: {
          userId: { in: memberIds },
          brandId: { not: null },
          archivedAt: null,
          brand: { orgType: "BRAND" },
        },
        select: {
          userId: true,
          name: true,
          brand: { select: { brandName: true, name: true } },
        },
      }),
      // Handle chips + per-member platform set. The SHARED community lens
      // (lib/brand/member-visibility.ts), which is also what GET
      // /api/community/creators/[id] reads — hand-copying the predicate here
      // is how the roster came to advertise an Instagram chip for a member
      // whose detail page then rendered no glyph and 0 videos (#1155).
      prisma.connectedAccount.findMany({
        where: orgVisibleAccountWhere(memberIds, {
          id: leader.communityId,
          orgType: "COMMUNITY",
        }),
        select: {
          id: true,
          userId: true,
          platform: true,
          username: true,
          platformUserId: true,
          // Credential fields so collapseLiveAccountCards can keep the
          // usable row when Outstand + Post for Me share a handle.
          provider: true,
          tokenExpiresAt: true,
          needsReauthAt: true,
        },
      }),
      getMarketplaceAbout(memberIds),
      prisma.brandMembership.findMany({
        where: { brandId: leader.communityId, creatorId: { in: memberIds } },
        select: COMMUNITY_ROSTER_MEMBERSHIP_SELECT,
      }),
      // Latest progress-log entry PER member (no unbounded fetch of the
      // whole append-only history) — shared query-shape builder, see
      // lib/org/progress-log.ts's own doc comment.
      prisma.progressLogEntry.findMany(
        latestEntryPerCreatorQuery(leader.communityId, memberIds),
      ),
      // Public marketplace profile links — the same batched, listed-only read
      // the brand roster uses for its "View profile" action. Money-free.
      getPublicProfileUrls(memberIds),
    ]);

  // Collapse duplicate live rows (same platform + handle) to the usable
  // credential before resolving profile URLs or painting chips.
  const uniqueAccounts = collapseLiveAccountCards(connectedAccounts);

  // Phase 2: resolve working profile URLs from the accounts fetched above
  // (consumes step-4's result; a SECOND phase, not the same Promise.all).
  const profileUrlByAccount = await buildProfileUrlMap(uniqueAccounts);

  // Connected accounts → per-member handle chips.
  const accountsByMember = new Map<string, OrgRosterAccount[]>();
  for (const acc of uniqueAccounts) {
    const list = accountsByMember.get(acc.userId) ?? [];
    list.push({
      platform: acc.platform,
      username: acc.username ?? "",
      profileUrl: profileUrlByAccount.get(acc.id) ?? null,
    });
    accountsByMember.set(acc.userId, list);
  }

  // Deals → per-member chips. Keyed by `userId` (the F9 join): a row without
  // its owning userId could not be assigned to the right creator.
  const dealsByMember = new Map<string, OrgRosterDeal[]>();
  for (const c of dealCampaigns) {
    const brandName = c.brand?.brandName ?? c.brand?.name ?? "Brand";
    const list = dealsByMember.get(c.userId) ?? [];
    list.push({ campaignName: c.name, brandName });
    dealsByMember.set(c.userId, list);
  }

  const creatorFieldsById = new Map(creatorFields.map((u) => [u.id, u]));
  const membershipByMember = new Map(
    memberPortfolios.map((m) => [m.creatorId, m]),
  );
  const latestEntryByMember = new Map<string, LatestProgressLogEntryPayload>(
    latestEntries.map((e) => [
      e.creatorId,
      {
        authorRole: e.authorRole,
        entryDate: e.entryDate.toISOString(),
        bodyPreview: truncateBodyPreview(e.body),
      },
    ]),
  );

  const creators: CommunityCreatorRow[] = rows.map((row) => {
    const cf = creatorFieldsById.get(row.creatorId);
    const market = marketplaceAbout.get(row.creatorId) ?? null;
    const membership = membershipByMember.get(row.creatorId);

    return buildOrgRosterRow({
      creatorId: row.creatorId,
      name: row.name,
      // The COMMUNITY lens exposes NO member PII — same rule the community
      // creator-detail route states. Structurally present, never populated.
      email: null,
      image: row.image,
      joinedAt: membership?.joinedAt ?? null,
      totalViews: row.totalViews,
      videoCount: row.videoCount,
      accounts: accountsByMember.get(row.creatorId) ?? [],
      // About precedence: creator-owned field first, marketplace fallback
      // second — identical to the brand lens.
      about: {
        headline: cf?.creatorHeadline ?? market?.headline ?? null,
        bio: cf?.creatorBio ?? market?.bio ?? null,
      },
      // Canonical portfolio URL: the leader-typed BrandMembership.portfolioUrl
      // takes priority; otherwise derive the marketplace profile from the
      // creator's OWN marketplaceSlug when they are a non-hidden CREATOR (NOT
      // conditioned on a listed portfolio — that's only the legacy fallback,
      // profile.ts:735). Every candidate is re-validated http(s)/relative-only
      // inside the shared builder.
      portfolioUrlCandidates: [
        membership?.portfolioUrl ?? null,
        cf && cf.role === "CREATOR" && !cf.marketplaceHidden && cf.marketplaceSlug
          ? `/creators/${cf.marketplaceSlug}`
          : null,
      ],
      publicProfileUrl: profileUrls.get(row.creatorId) ?? null,
      deals: dealsByMember.get(row.creatorId) ?? [],
      status: membership?.status ?? null,
      tracker: membership ? trackerFieldsFromRow(membership) : EMPTY_TRACKER,
      latestEntry: latestEntryByMember.get(row.creatorId) ?? null,
      // NO `totalPaid`: money never reaches this lens (CR-8), so the key is
      // absent from the emitted row entirely.
    });
  });

  const response: CommunityCreatorsResponse = {
    communityName,
    creators,
    truncated,
  };
  return NextResponse.json(response);
}
