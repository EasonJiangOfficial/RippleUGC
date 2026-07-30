/**
 * GET /api/community/creators
 *
 * The community LEADER's creator-list ROSTER, rendered as a card grid
 * (Feature 1). Each card shows the member's identity, connected-account handle
 * chips, a single portfolio link, the creator-written About (headline + bio,
 * with a marketplace fallback), and the member's currently-active deal chips.
 *
 * MONEY-FREE: this path carries NO earnings/pay of any kind (CR-8). Aggregation
 * is cross-brand — grouped by member `userId`, never a single `campaignId` (the
 * "layer above brands" model). Guarded by `requireCommunityLeader()`, whose
 * `communityId` is ALWAYS session-resolved — a client can never supply it, so a
 * leader of community A can never fetch community B's roster.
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
import type { CommunityMemberRow } from "@/lib/community/types";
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
import { aggregateMembers } from "../dashboard/aggregate";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";

/** An empty tracker payload for a member with no tracker data set. */
const EMPTY_TRACKER: TrackerFieldsPayload = {
  light: null,
  startDate: null,
  milestone: null,
  notes: null,
  phase: null,
};

/**
 * The membership `select` for the roster read: portfolio URL, the org-assigned
 * status relation, and the tracker columns + phase relation — all riding ONE
 * query (no N+1). Uses `select` (NOT `include`), so the scalar tracker columns
 * are named explicitly. Exported so a query-shape test can validate it against
 * the REAL generated Prisma client (mirror-check that this side stays correct).
 */
export const COMMUNITY_ROSTER_MEMBERSHIP_SELECT = {
  creatorId: true,
  portfolioUrl: true,
  // Org-assigned member status — included in the SAME membership read
  // (no extra query, no N+1).
  status: { select: { id: true, label: true, color: true } },
  // Org progress-tracker fields — ride the SAME membership read too.
  ...TRACKER_MEMBERSHIP_SELECT,
} as const;

/** One connected-account handle chip on a creator card. */
export interface CommunityCreatorAccount {
  platform: string;
  username: string;
  /** Server-resolved public profile link (new tab), or null when none is safe. */
  profileUrl: string | null;
}

/** One non-archived campaign↔brand pairing surfaced as a "deal" chip. */
export interface CommunityCreatorDeal {
  campaignName: string;
  brandName: string;
}

/**
 * A creator-list card row: the money-FREE cross-brand rollup plus the card
 * fields (About, connected accounts, portfolio link, active deals). Extends the
 * money-free {@link CommunityMemberRow} — NOT the `*WithEarnings` shape.
 */
export interface CommunityCreatorRow extends CommunityMemberRow {
  /** Distinct connected platforms (e.g. INSTAGRAM, TIKTOK), sorted. */
  platforms: string[];
  connectedAccountCount: number;
  /** Creator-written headline/bio (marketplace fallback). */
  about: { headline: string | null; bio: string | null };
  /** Connected-account handle chips (platform + username + profile link). */
  accounts: CommunityCreatorAccount[];
  /** Single portfolio link: BrandMembership.portfolioUrl, else canonical slug. */
  portfolioUrl: string | null;
  /** Currently-active campaign↔brand deal chips (community-as-brand excluded). */
  deals: CommunityCreatorDeal[];
  /** Org-assigned member status (BrandMembership.statusId), or null. */
  status: { id: string; label: string; color: string } | null;
  /** Org progress-tracker fields (traffic light, dates, milestone, notes, phase). */
  tracker: TrackerFieldsPayload;
  /** Most recent progress-log entry (member self-report or leader note), or
   *  null when the member has never posted. Powers the card freshness chip. */
  latestEntry: LatestProgressLogEntryPayload | null;
}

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

/**
 * Reject a stored URL that is not a safe outbound link at READ time. Legacy
 * rows may hold `javascript:`/`data:` values; those are dropped (returned as
 * null), never emitted as a live href. Accepts:
 *   - a same-origin relative path (single leading "/", not protocol-relative
 *     "//" or a "/\" backslash trick), e.g. the canonical `/creators/<slug>`;
 *   - an absolute http(s) URL.
 * Everything else → null.
 */
function safeOutboundUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith("/")) {
    // Reject protocol-relative ("//host") and backslash ("/\") tricks.
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    return trimmed;
  }
  try {
    const proto = new URL(trimmed).protocol;
    return proto === "https:" || proto === "http:" ? trimmed : null;
  } catch {
    return null;
  }
}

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
  const [rows, creatorFields, dealCampaigns, connectedAccounts, marketplaceAbout, memberPortfolios, latestEntries] =
    await Promise.all([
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
      // Route-specific DEALS query — MUST select `userId` (Campaign is
      // userId-keyed; without it rows can't be assigned to a creator, F9).
      // Non-archived, brand-linked campaigns, EXCLUDING the community-as-brand.
      prisma.campaign.findMany({
        where: {
          userId: { in: memberIds },
          brandId: { not: null },
          archivedAt: null,
          NOT: { brandId: leader.communityId },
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
    ]);

  // Phase 2: resolve working profile URLs from the accounts fetched above
  // (consumes step-4's result; a SECOND phase, not the same Promise.all).
  const profileUrlByAccount = await buildProfileUrlMap(connectedAccounts);

  // Connected accounts → per-member handle chips + platform set/count.
  const accountsByMember = new Map<string, CommunityCreatorAccount[]>();
  const platformsByMember = new Map<string, Set<string>>();
  for (const acc of connectedAccounts) {
    const list = accountsByMember.get(acc.userId) ?? [];
    list.push({
      platform: acc.platform,
      username: acc.username ?? "",
      profileUrl: safeOutboundUrl(profileUrlByAccount.get(acc.id) ?? null),
    });
    accountsByMember.set(acc.userId, list);
    const set = platformsByMember.get(acc.userId) ?? new Set<string>();
    set.add(acc.platform);
    platformsByMember.set(acc.userId, set);
  }

  // Deals → per-member chips. Keyed by `userId` (the F9 join): a row without
  // its owning userId could not be assigned to the right creator.
  const dealsByMember = new Map<string, CommunityCreatorDeal[]>();
  for (const c of dealCampaigns) {
    const brandName = c.brand?.brandName ?? c.brand?.name ?? "Brand";
    const list = dealsByMember.get(c.userId) ?? [];
    list.push({ campaignName: c.name, brandName });
    dealsByMember.set(c.userId, list);
  }

  const creatorFieldsById = new Map(creatorFields.map((u) => [u.id, u]));
  const portfolioUrlByMember = new Map(
    memberPortfolios.map((m) => [m.creatorId, m.portfolioUrl]),
  );
  const statusByMember = new Map(
    memberPortfolios.map((m) => [m.creatorId, m.status ?? null]),
  );
  const trackerByMember = new Map(
    memberPortfolios.map((m) => [m.creatorId, trackerFieldsFromRow(m)]),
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

    // About precedence: creator-owned field first, marketplace fallback second.
    const about = {
      headline: cf?.creatorHeadline ?? market?.headline ?? null,
      bio: cf?.creatorBio ?? market?.bio ?? null,
    };

    // Canonical portfolio URL: the leader-typed BrandMembership.portfolioUrl
    // takes priority; otherwise derive the marketplace profile from the
    // creator's OWN marketplaceSlug when they are a non-hidden CREATOR (NOT
    // conditioned on a listed portfolio — that's only the legacy fallback,
    // profile.ts:735). Every candidate is re-validated http(s)/relative-only.
    const membershipUrl = safeOutboundUrl(portfolioUrlByMember.get(row.creatorId) ?? null);
    const canonicalSlugUrl =
      cf && cf.role === "CREATOR" && !cf.marketplaceHidden && cf.marketplaceSlug
        ? safeOutboundUrl(`/creators/${cf.marketplaceSlug}`)
        : null;

    const platformSet = platformsByMember.get(row.creatorId);
    const accounts = accountsByMember.get(row.creatorId) ?? [];

    return {
      ...row,
      platforms: platformSet ? Array.from(platformSet).sort() : [],
      connectedAccountCount: accounts.length,
      about,
      accounts,
      portfolioUrl: membershipUrl ?? canonicalSlugUrl,
      deals: dealsByMember.get(row.creatorId) ?? [],
      status: statusByMember.get(row.creatorId) ?? null,
      tracker: trackerByMember.get(row.creatorId) ?? EMPTY_TRACKER,
      latestEntry: latestEntryByMember.get(row.creatorId) ?? null,
    };
  });

  const response: CommunityCreatorsResponse = {
    communityName,
    creators,
    truncated,
  };
  return NextResponse.json(response);
}
