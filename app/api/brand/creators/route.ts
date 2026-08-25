/**
 * GET /api/brand/creators
 * Lists all creators who are members of the brand's UGC program, with
 * aggregated per-creator stats (views, videos, earnings, platforms).
 *
 * ONE ROSTER SHAPE: every row is built by the SHARED `buildOrgRosterRow`
 * (lib/org/roster-row.ts) — the exact builder GET /api/community/creators uses.
 * The two payloads used to be mirror images (this side had email/username/
 * joinedAt/totalPaid/publicProfileUrl and no about/handles/portfolio/deals;
 * the community side had exactly the inverse), which is what kept the two
 * roster CONTAINERS forked. MONEY (`totalPaid`) is the only key this lens adds
 * that the community lens must never carry (CR-8).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";
import { getMarketplaceAbout } from "@/lib/marketplace/public-about";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import {
  TRACKER_PHASE_INCLUDE,
  trackerFieldsFromRow,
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
import { collapseLiveAccountCards } from "@/lib/accounts/collapse-live-cards";

/**
 * The membership `include` for the roster read: the creator basics + the
 * marketplace About/canonical-slug inputs, the org-assigned status relation,
 * and the org progress-tracker phase relation — all riding ONE query (no N+1).
 * `BrandMembership.portfolioUrl` comes back free: `include` returns every
 * scalar column of the model. Exported so a query-shape test can validate it
 * against the REAL generated Prisma client (an `include` accepts relations
 * only; a scalar key here throws PrismaClientValidationError at runtime, which
 * tsc + fully-mocked route tests both miss). The tracker uses the RELATION-only
 * include fragment — the tracker* scalar columns come back automatically with
 * `include`, so trackerFieldsFromRow still receives them.
 */
export const BRAND_ROSTER_MEMBERSHIP_INCLUDE = {
  creator: {
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      // About + canonical marketplace link inputs — the SAME fields the
      // community roster reads, on the SAME membership read (no extra query).
      creatorHeadline: true,
      creatorBio: true,
      marketplaceSlug: true,
      role: true,
      marketplaceHidden: true,
    },
  },
  // Org-assigned member status — same membership read (no N+1).
  status: { select: { id: true, label: true, color: true } },
  // Org progress-tracker phase relation — same membership read (no N+1);
  // the tracker* scalar columns come free with `include`.
  ...TRACKER_PHASE_INCLUDE,
} as const;

/** The brand roster row — the shared shape, plus MONEY (brand-only, CR-8). */
export type CreatorSummary = OrgRosterCreator;

export async function GET(_req: NextRequest) {
  // READ: any team member (owner OR manager) of the brand may list the
  // roster. Every query scopes on the resolved brandId — NOT the caller's
  // userId (a team member's own id matches zero memberships/payments).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // Load memberships with creator basic info
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId },
    orderBy: { joinedAt: "desc" },
    include: BRAND_ROSTER_MEMBERSHIP_INCLUDE,
  });

  if (memberships.length === 0) {
    return NextResponse.json({ creators: [] });
  }

  const creatorIds = memberships.map((m) => m.creatorId);

  // ONE population for chips AND videos/views: the brand DISPLAY lens.
  // `aggregateMemberViewStats(..., brandId)` is the CANONICAL (campaign.brandId)
  // pin — Prisma cannot traverse a NULL campaignId, so campaignless accounts
  // painted as chips while contributing 0 videos / 0 views (Jeremy Breaux:
  // 355 posts → 0). Detail already reads this same where.
  const displayAccountWhere = orgVisibleAccountWhere(creatorIds, {
    id: brandId,
    orgType: "BRAND",
  });

  // Fetch per-creator aggregates in parallel
  const [
    connectedAccounts,
    displayPosts,
    paidAggs,
    latestEntries,
    dealCampaigns,
    marketplaceAbout,
    profileUrls,
  ] = await Promise.all([
      // Handle chips + per-member platform set, through the SHARED brand
      // DISPLAY lens (lib/brand/member-visibility.ts) — the same predicate the
      // brand creator-DETAIL routes read. This route used to hand-copy the
      // narrower canonical predicate, so the roster and the detail page could
      // disagree about which accounts a member has (the #1155 class of bug the
      // community roster already routes through the shared lens to avoid).
      prisma.connectedAccount.findMany({
        where: displayAccountWhere,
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
      // Per-creator views/videos from PlatformPost (the real metrics store),
      // across the SAME display-lens accounts the chips show — NOT the
      // canonical campaign.brandId pin, NOT PostTarget.viewCount.
      prisma.platformPost.findMany({
        where: {
          connectedAccount: displayAccountWhere,
          markedIrrelevantAt: null,
        },
        select: {
          viewCount: true,
          platform: true,
          platformPostId: true,
          connectedAccount: { select: { userId: true } },
          unifiedVideoLink: { select: { unifiedVideoId: true } },
        },
      }),
      prisma.payment.groupBy({
        by: ["creatorId"],
        _sum: { amount: true },
        where: {
          brandId,
          creatorId: { in: creatorIds },
          status: { in: ["SENT", "CONFIRMED"] },
        },
      }),
      // Latest progress-log entry PER creator (no unbounded fetch of the
      // whole append-only history) — shared query-shape builder, see
      // lib/org/progress-log.ts's own doc comment.
      prisma.progressLogEntry.findMany(
        latestEntryPerCreatorQuery(brandId, creatorIds),
      ),
      // DEAL chips — the brand-lens analogue of the community roster's deals:
      // THIS brand's own non-archived campaigns the member is on. Scoped to
      // `brandId`, so another brand's campaigns can never appear here (#244,
      // the hard cross-org privacy line); the community lens, being the layer
      // ABOVE brands, is the one that shows external brand deals.
      prisma.campaign.findMany({
        where: { userId: { in: creatorIds }, brandId, archivedAt: null },
        select: {
          userId: true,
          name: true,
          brand: { select: { brandName: true, name: true } },
        },
      }),
      getMarketplaceAbout(creatorIds),
      getPublicProfileUrls(creatorIds),
    ]);

  // Collapse duplicate live rows (same platform + handle) to the usable
  // credential before resolving profile URLs or painting chips.
  const uniqueAccounts = collapseLiveAccountCards(connectedAccounts);

  // Phase 2: resolve working profile URLs from the accounts fetched above
  // (consumes the accounts query's result — a SECOND phase, not the same
  // Promise.all). One batched permalink read, never per-account.
  const profileUrlByAccount = await buildProfileUrlMap(uniqueAccounts);

  // Connected accounts → per-member handle chips.
  const accountsByCreator = new Map<string, OrgRosterAccount[]>();
  for (const acc of uniqueAccounts) {
    const list = accountsByCreator.get(acc.userId) ?? [];
    list.push({
      platform: acc.platform,
      username: acc.username ?? "",
      profileUrl: profileUrlByAccount.get(acc.id) ?? null,
    });
    accountsByCreator.set(acc.userId, list);
  }

  const videoStatsByCreator = aggregateDisplayViewStats(displayPosts);

  const paidByCreator = new Map<string, number>();
  for (const entry of paidAggs) {
    // A detached payment (creator deleted → creatorId SET NULL) is not
    // attributable to any live creator — skip it.
    if (!entry.creatorId) continue;
    paidByCreator.set(entry.creatorId, toNum(entry._sum.amount));
  }

  // Deals → per-member chips. Keyed by `userId` (Campaign is userId-keyed):
  // a row without its owning userId could not be assigned to the right member.
  const dealsByCreator = new Map<string, OrgRosterDeal[]>();
  for (const c of dealCampaigns) {
    const brandName = c.brand?.brandName ?? c.brand?.name ?? "Brand";
    const list = dealsByCreator.get(c.userId) ?? [];
    list.push({ campaignName: c.name, brandName });
    dealsByCreator.set(c.userId, list);
  }

  const latestEntryByCreator = new Map<string, LatestProgressLogEntryPayload>();
  for (const e of latestEntries) {
    latestEntryByCreator.set(e.creatorId, {
      authorRole: e.authorRole,
      entryDate: e.entryDate.toISOString(),
      bodyPreview: truncateBodyPreview(e.body),
    });
  }

  const resolvedImages = await Promise.all(
    memberships.map((m) => resolveDisplayImage(m.creator.image)),
  );

  const creators: CreatorSummary[] = memberships.map((m, i) => {
    const stats = videoStatsByCreator.get(m.creatorId);
    const creator = m.creator;
    const market = marketplaceAbout.get(m.creatorId) ?? null;

    return buildOrgRosterRow({
      creatorId: creator.id,
      name: creator.name,
      // The BRAND lens carries the member's email (the roster's identity
      // fallback when a creator has connected no accounts yet).
      email: creator.email,
      image: resolvedImages[i],
      joinedAt: m.joinedAt,
      totalViews: stats?.totalViews ?? 0,
      videoCount: stats?.videoCount ?? 0,
      accounts: accountsByCreator.get(m.creatorId) ?? [],
      // About precedence: creator-owned field first, marketplace fallback
      // second — identical to the community lens.
      about: {
        headline: creator.creatorHeadline ?? market?.headline ?? null,
        bio: creator.creatorBio ?? market?.bio ?? null,
      },
      // Leader-typed membership URL first, then the creator's own canonical
      // marketplace portfolio when they are a non-hidden CREATOR. Every
      // candidate is re-validated inside the shared builder.
      portfolioUrlCandidates: [
        m.portfolioUrl,
        creator.role === "CREATOR" &&
        !creator.marketplaceHidden &&
        creator.marketplaceSlug
          ? `/portfolio/${creator.marketplaceSlug}`
          : null,
      ],
      publicProfileUrl: profileUrls.get(m.creatorId) ?? null,
      deals: dealsByCreator.get(m.creatorId) ?? [],
      status: m.status ?? null,
      tracker: trackerFieldsFromRow(m),
      latestEntry: latestEntryByCreator.get(m.creatorId) ?? null,
      // MONEY — brand lens ONLY (CR-8).
      totalPaid: paidByCreator.get(m.creatorId) ?? 0,
    });
  });

  return NextResponse.json({ creators });
}

/**
 * Per-creator videos/views over the DISPLAY-lens post set. Same counting as
 * `aggregateMemberViewStats` (cross-provider collapse, then UnifiedVideo
 * de-dup, raw view sum) so a campaignless account's posts count the same way
 * the chips already showed the handle.
 */
function aggregateDisplayViewStats(
  posts: ReadonlyArray<{
    viewCount: number | null;
    platform: string;
    platformPostId: string | null;
    connectedAccount: { userId: string };
    unifiedVideoLink: { unifiedVideoId: string } | null;
  }>,
): Map<string, { videoCount: number; totalViews: number }> {
  const byCreator = new Map<string, { videoCount: number; totalViews: number }>();
  const seenUnifiedByCreator = new Map<string, Set<string>>();
  for (const p of dedupePlatformPosts(posts)) {
    const creatorId = p.connectedAccount.userId;
    const views = p.viewCount ?? 0;
    const cur = byCreator.get(creatorId) ?? { videoCount: 0, totalViews: 0 };
    cur.totalViews += views;
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) {
      const seen = seenUnifiedByCreator.get(creatorId) ?? new Set<string>();
      if (!seen.has(uvId)) {
        seen.add(uvId);
        cur.videoCount += 1;
        seenUnifiedByCreator.set(creatorId, seen);
      }
    } else {
      cur.videoCount += 1;
    }
    byCreator.set(creatorId, cur);
  }
  return byCreator;
}
