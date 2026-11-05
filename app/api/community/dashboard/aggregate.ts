/**
 * Cross-brand member aggregation — the "layer above brands" core query helpers
 * shared by the community leader API routes (dashboard, creators, leaderboard).
 *
 * Community is a LAYER ABOVE BRANDS: every rollup groups by member `userId`
 * across ALL their campaigns/brands, NEVER a single `campaignId`. This is the
 * fix for KNOWN BUG A (the brand dashboard only counts the brand's own
 * `campaignId`, so members' own-campaign posts roll up to 0).
 *
 * Mirrors the aggregation style of `app/api/brand/dashboard/route.ts` but keyed
 * on `ScheduledPost.userId` instead of `campaignId`. Views come from the
 * synced `PlatformPost.viewCount` row linked from each published target;
 * missing platform posts coalesce to 0.
 *
 * Money MUST NEVER reach the member-facing path. Earnings live in a separate
 * helper (`aggregateMemberEarnings`) the leader-only routes layer on top of the
 * money-free {@link CommunityMemberRow}. See docs/plans/community-feature.md.
 */
import { prisma } from "@/lib/prisma";
import { toNum, toNumOrNull } from "@/lib/money";
import { sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import {
  calcSnapshotDashboardEarnings,
  type CampaignRateScope,
  type SnapshotPostRow,
} from "@/lib/dashboard-earnings";
import type {
  CommunityMemberRow,
  CommunityLeaderboardEntry,
  LeaderboardWindow,
} from "@/lib/community/types";

export interface ExplicitDashboardWindow {
  gte?: Date;
  lte?: Date;
}

/**
 * Resolve a leaderboard window to a UTC lower bound, or `null` for "all".
 * "7d"/"30d" are inclusive of the trailing N days (today included).
 */
export function windowStart(window: LeaderboardWindow): Date | null {
  if (window === "all") return null;
  const days = window === "7d" ? 7 : 30;
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

function resolveDashboardWindow(
  window: LeaderboardWindow | ExplicitDashboardWindow,
): { since?: Date; until?: Date } {
  if (typeof window === "string") {
    return { since: windowStart(window) ?? undefined };
  }
  return { since: window.gte, until: window.lte };
}

/**
 * All creator userIds who are members of this community. A member is any
 * creator with a `BrandMembership(brandId = communityId)` — automatic, no
 * per-creator consent.
 */
export async function getCommunityMemberIds(
  communityId: string,
): Promise<string[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: communityId },
    select: { creatorId: true },
  });
  return memberships.map((m) => m.creatorId);
}

/**
 * Aggregate each member's activity across ALL their campaigns/brands.
 *
 * - Views/videos come from ALL synced `PlatformPost` content across the member's
 *   connected accounts (via the shared `aggregateMemberViewStats`), NOT just
 *   Ripple-scheduled posts — so the members table reconciles with the hero KPIs
 *   and the trend/content charts. `totalViews` is the sum of each video's best
 *   platform copy; `videoCount` counts same-video groups (countMemberViewStats).
 * - When `window` is "30d"/"90d", only posts with `postedAt` inside the window
 *   count; "all" applies no time filter.
 * - "Brands they're working with" = distinct brand names across each member's
 *   `Campaign` rows where `brandId != null`, excluding the community org itself.
 *
 * Returns one money-free {@link CommunityMemberRow} per member id, including
 * members with zero activity (so freshly joined creators still appear).
 */
export async function aggregateMembers(
  memberIds: string[],
  window: LeaderboardWindow | ExplicitDashboardWindow = "all",
  /**
   * The community org's user id. Campaigns whose `brandId` IS the community are
   * excluded from each member's brand set (a community is itself a BRAND-role
   * user, but it is not one of the member's external brand partners). Mirrors
   * the member-facing aggregator (app/api/communities/aggregate.ts). Omit only
   * in tests that don't exercise the community-as-brand case.
   */
  communityId?: string,
  /**
   * Optional BRAND scope. When set, view/video stats AND the campaign/brand
   * name sets are restricted to this brand's own campaigns (`Campaign.brandId
   * === scopeBrandId`, and posts via `connectedAccount.campaign.brandId`), so a
   * brand dashboard never surfaces a shared creator's activity from ANOTHER
   * brand. Omit for the community dashboard (all the member's campaigns).
   *
   * It ALSO suppresses the `communityId` brand-set exclusion: on the brand path
   * `communityId === scopeBrandId === the only brandId present`, so excluding it
   * (the community rule) would drop every row → `brandCount: 0` / `brands: []`.
   * Instead the brand's own campaigns ARE the relevant brand, so `brands`
   * resolves to this single brand's name and `brandCount` to 1 (never a bugged
   * empty). The brand UI omits the now-redundant column; the value stays correct
   * for any consumer of the payload.
   */
  scopeBrandId?: string,
): Promise<CommunityMemberRow[]> {
  if (memberIds.length === 0) return [];

  const { since, until } = resolveDashboardWindow(window);

  // Pull member identities, their ALL-POSTS view/video stats (every synced
  // PlatformPost across their connected accounts — NOT just Ripple-scheduled
  // posts), and the brands across all their campaigns. Using the shared
  // `aggregateMemberViewStats` keeps the members table on the same PlatformPost
  // population as the hero KPIs and the trend/content charts. A media id two
  // members share (an IG collab) is credited to EACH of them here, and the
  // hero sums these same per-creator figures, so the members column sums to
  // the hero total. A window bounds on `postedAt`; "all" counts every post.
  const [members, viewStats, campaigns] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: memberIds } },
      select: { id: true, name: true, image: true },
    }),
    aggregateMemberViewStats(
      memberIds,
      since,
      scopeBrandId,
      undefined,
      until,
    ),
    prisma.campaign.findMany({
      where: {
        userId: { in: memberIds },
        // BRAND scope: only this brand's own campaigns (never another brand's).
        ...(scopeBrandId ? { brandId: scopeBrandId } : {}),
      },
      select: {
        userId: true,
        name: true,
        brandId: true,
        brand: { select: { brandName: true, name: true } },
      },
    }),
  ]);

  // Per-member views (total reach) + de-duped video count, sourced from
  // PlatformPost via the shared helper above.
  const statsByMember = viewStats.byCreator;

  // Distinct brand names + distinct campaign names per member across all their
  // campaigns. Brands only count campaigns attached to a brand (brandId != null);
  // campaign names cover every campaign the member owns (FIX 2).
  const brandsByMember = new Map<string, Set<string>>();
  const campaignsByMember = new Map<string, Set<string>>();
  // COMMUNITY excludes the org's OWN campaigns from each member's "brands they
  // work with" set (a community is a BRAND-role user but not one of the member's
  // external partners). BRAND scope is the inverse lens: the campaign query is
  // ALREADY pinned to `brandId === scopeBrandId`, so the ONLY brand present IS
  // this brand — excluding it here would drop every row and leave `brandCount: 0`
  // / `brands: []` (the cross-brand-leak-fix regression). On the brand path the
  // brand's own campaigns ARE the relevant brand, so apply NO exclusion: the set
  // resolves to this single brand's name. (The brand UI omits the now-redundant
  // "Brands" column — see app/brand/dashboard/page.tsx.)
  const excludeBrandId = scopeBrandId ? undefined : communityId;
  for (const c of campaigns) {
    if (c.brandId && c.brandId !== excludeBrandId) {
      const label = c.brand?.brandName ?? c.brand?.name;
      if (label) {
        const set = brandsByMember.get(c.userId) ?? new Set<string>();
        set.add(label);
        brandsByMember.set(c.userId, set);
      }
    }
    if (c.name) {
      const set = campaignsByMember.get(c.userId) ?? new Set<string>();
      set.add(c.name);
      campaignsByMember.set(c.userId, set);
    }
  }

  const resolvedImages = await Promise.all(
    members.map((m) => resolveDisplayImage(m.image)),
  );

  return members.map((m, i) => {
    const stats = statsByMember.get(m.id);
    const brands = Array.from(brandsByMember.get(m.id) ?? []).sort();
    const campaignNames = Array.from(campaignsByMember.get(m.id) ?? []).sort();
    return {
      creatorId: m.id,
      name: m.name,
      image: resolvedImages[i],
      totalViews: stats?.totalViews ?? 0,
      videoCount: stats?.videosPosted ?? 0,
      brandCount: brands.length,
      brands,
      campaigns: campaignNames,
      campaignCount: campaignNames.length,
    };
  });
}

/** A single view-bonus tier: at >= `views`, the video earns `bonus`. */
interface ViewBonusTier {
  views: number;
  bonus: number;
}

/** Parse a JSON view-bonus snapshot into a typed tier list (defensive). */
function parseViewBonuses(raw: unknown): ViewBonusTier[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is { views: number; bonus: number } =>
        !!t &&
        typeof (t as { views?: unknown }).views === "number" &&
        typeof (t as { bonus?: unknown }).bonus === "number",
    )
    .map((t) => ({ views: t.views, bonus: t.bonus }));
}

/**
 * Per-member read-only **accrued** earnings METRICS for the LEADER path only.
 *
 * This is what each creator has EARNED from their content — computed EXACTLY
 * like the creator's own dashboard (`lib/dashboard-earnings::calcDashboardEarnings`
 * + `app/api/dashboard/route.ts`): each connected account's CURRENT campaign pay
 * rate applied to ALL synced `PlatformPost`s on that account — NOT just
 * Ripple-posted / pay-snapshot rows. (The old snapshot-only query dropped every
 * post with a null snapshot — PFM-synced-before-the-snapshot, backfill-gap, or
 * relinked accounts — so the coaching dashboard undercounted vs what the creator
 * actually earned.) Spans ALL the member's campaigns (each account → its
 * campaign rate). Cross-platform posts (one `UnifiedVideo`) pay ONCE on the MAX
 * views. A post (or UnifiedVideo group) carrying a non-null
 * `manualEarningsOverride` is paid that override OVERRIDE-FIRST (bypassing
 * base/min/bonus), mirroring `lib/pay-cycle-service.ts`. Posts flagged
 * `excludeFromEarnings` are skipped. It is NOT confirmed payouts. NEVER call
 * this on the member-facing path.
 */
export async function aggregateMemberEarnings(
  memberIds: string[],
  /**
   * Optional BRAND scope. When set, earnings are computed ONLY from this
   * brand's own campaigns (`Campaign.brandId === scopeBrandId`) — so a brand
   * sees its accrued spend on a shared creator, NEVER what that creator earned
   * from another brand. Posts are restricted transitively (only accounts on
   * those campaigns are in `accountToCampaign`). Omit for the community
   * dashboard (the creator's accrued earnings across ALL their campaigns).
   */
  scopeBrandId?: string,
  window?: ExplicitDashboardWindow,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (memberIds.length === 0) return result;

  // CURRENT campaign config per connected account (paying campaigns only),
  // owned by these members — mirrors the creator dashboard's accountToCampaign.
  const campaigns = await prisma.campaign.findMany({
    where: {
      userId: { in: memberIds },
      // ALL the member's campaigns — NOT only those CURRENTLY configured to
      // pay. A campaign whose pay was later cleared/changed still owes the
      // dollars its posts earned under their per-post rate SNAPSHOT; the pay
      // cycle and the creator's OWN dashboard still pay them
      // (app/api/dashboard/route.ts:219-247, "zeroing out a deal must not
      // vanish those dollars"). The old `OR: [paymentPerVideo/cpmRate/
      // cpmTiers/viewBonuses configured]` filter dropped those campaigns
      // before their snapshot rows could resolve, so the leader/brand
      // leaderboard UNDERCOUNTED vs the creator's finances (Phrasly bug —
      // Codex-confirmed). Non-paying campaigns with no snapshots self-gate to
      // $0 through the all-zero fallback below, so including them never adds
      // phantom money — this exactly mirrors the creator dashboard's scope.
      // BRAND scope: still pinned to this brand's own campaigns.
      ...(scopeBrandId ? { brandId: scopeBrandId } : {}),
    },
    select: {
      id: true,
      userId: true,
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmTiers: true,
      cpmMode: true,
      cpmMinViews: true,
      tierEvaluationMode: true,
      // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
      viewAggregationMode: true,
      connectedAccounts: { select: { id: true } },
    },
  });

  // SNAPSHOT-AWARE scopes (Bugbot, PR #280): leader earnings now run the SAME
  // canonical path as the creator dashboard + pay cycle
  // (calcSnapshotDashboardEarnings) — per-post rate snapshots first, the
  // campaign's CURRENT config only as the legacy no-snapshot fallback — so
  // coaching totals can no longer diverge under REPLACE bonuses or CPM-only
  // deals.
  const accountScopes = new Map<string, CampaignRateScope>();
  const accountToUser = new Map<string, string>();
  for (const c of campaigns) {
    const fallback = {
      paymentPerVideo: toNum(c.paymentPerVideo),
      basePayMinViews: c.basePayMinViews,
      viewBonuses: parseViewBonuses(c.viewBonuses),
      viewBonusMode: c.viewBonusMode,
      cpmRatePerUnit: toNumOrNull(c.cpmRate),
      cpmViewUnit: c.cpmViewUnit ?? 1000,
      cpmCapViews: c.cpmCapViews ?? null,
      cpmTiers: sanitizeCpmTiers((c.cpmTiers as CpmTier[] | null) ?? null),
      cpmMode: c.cpmMode ?? "ADD",
      cpmMinViews: c.cpmMinViews ?? null,
      tierEvaluationMode: c.tierEvaluationMode ?? "PER_VIDEO",
    };
    for (const acc of c.connectedAccounts ?? []) {
      accountScopes.set(acc.id, {
        campaignId: c.id,
        fallback,
        // Stack 2: cross-platform view aggregation (HIGHEST = today's max).
        viewAggregationMode: c.viewAggregationMode ?? null,
      });
      accountToUser.set(acc.id, c.userId);
    }
  }

  const accountIds = [...accountScopes.keys()];
  if (accountIds.length === 0) return result;

  const postedAtFilter =
    window?.gte || window?.lte
      ? {
          postedAt: {
            ...(window.gte ? { gte: window.gte } : {}),
            ...(window.lte ? { lte: window.lte } : {}),
          },
        }
      : {};

  // ALL posts on those accounts (currently-connected) — no snapshot filter and
  // no exclusion filter. Earnings come from the current campaign rate, same as
  // the creator's own dashboard, plus per-video manual overrides.
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      connectedAccount: { disconnectedAt: null },
      // VIDEO posts only — earnings are paid per video, so a non-video row
      // (e.g. an IMAGE/CAROUSEL) must never accrue pay. Matches the creator
      // dashboard's filter (app/api/dashboard/route.ts) so the leader/brand
      // total reconciles with the creator's own finances (Codex review).
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      ...postedAtFilter,
      // NO row-level exclusion filter — composed at the GROUP level inside
      // calcSnapshotDashboardEarnings, the same way /api/finances and the pay
      // cycle compose it. Pre-filtering here let a partially-flagged
      // cross-platform group pay full price while the ledger paid $0; see the
      // note in app/api/dashboard/route.ts.
    },
    select: {
      id: true,
      viewCount: true,
      connectedAccountId: true,
      postedAt: true,
      excludeFromEarnings: true,
      // "Mark Irrelevant" drops out of EARNINGS unconditionally (brand AND
      // community lens): accrued earnings mirror what brands will actually
      // pay, and a brand never pays a video it disowned.
      markedIrrelevantAt: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      cpmModeSnapshot: true,
      cpmMinViewsSnapshot: true,
      tierEvaluationModeSnapshot: true,
      manualEarningsOverride: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  // Group each member's posts, then reuse the creator-side earnings calc
  // (cross-platform UnifiedVideo dedup on MAX views + base/min/bonus rules,
  // override-first per pay-cycle-service) so the leader sees the exact number
  // the creator sees.
  const postsByMember = new Map<string, SnapshotPostRow[]>();
  for (const p of posts) {
    const userId = accountToUser.get(p.connectedAccountId);
    if (!userId) continue;
    const list = postsByMember.get(userId) ?? [];
    list.push({
      ...p,
      viewCount: p.viewCount ?? 0,
      postedAt: p.postedAt ?? null,
    });
    postsByMember.set(userId, list);
  }

  for (const [userId, memberPosts] of postsByMember) {
    result.set(
      userId,
      calcSnapshotDashboardEarnings(memberPosts, accountScopes),
    );
  }

  return result;
}

/**
 * Rank member rows by total views (desc), assigning 1-based ranks. Ties break
 * on videoCount (desc) then name for a stable order.
 *
 * `earningsByMember` is LEADER-ONLY: when provided, each entry carries that
 * member's read-only totalEarnings (owner: the coach dashboard shows how much
 * each creator made). Member-facing callers omit it and the entries stay
 * money-free - pinned by test.
 */
export function rankLeaderboard(
  rows: ReadonlyArray<CommunityMemberRow>,
  earningsByMember?: ReadonlyMap<string, number>,
): CommunityLeaderboardEntry[] {
  return [...rows]
    .sort((a, b) => {
      if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
      if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
      return (a.name ?? "").localeCompare(b.name ?? "");
    })
    .map((row, i) => ({
      rank: i + 1,
      creatorId: row.creatorId,
      name: row.name,
      image: row.image,
      totalViews: row.totalViews,
      videoCount: row.videoCount,
      ...(earningsByMember
        ? { totalEarnings: earningsByMember.get(row.creatorId) ?? 0 }
        : {}),
    }));
}

/**
 * Daily views/videos time-series across ALL members' campaigns for the last
 * `days` days (default 90), seeded with zero-days for a continuous x-axis.
 * Mirrors the brand dashboard's series shape but cross-campaign. Money-free.
 */
export interface CommunityTimeSeriesPoint {
  date: string; // YYYY-MM-DD (UTC)
  views: number;
  videos: number;
}

function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function aggregateTimeSeries(
  memberIds: string[],
  days = 90,
  /**
   * Optional BRAND scope. When set, the daily views/videos series counts ONLY
   * posts attributed to this brand's own campaigns (`ScheduledPost.campaign
   * .brandId === scopeBrandId`), so a brand never sees a shared creator's
   * cross-brand timeline. Omit for the community dashboard (all campaigns).
   */
  scopeBrandId?: string,
): Promise<CommunityTimeSeriesPoint[]> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));

  const seriesMap = new Map<string, CommunityTimeSeriesPoint>();
  const now = new Date();
  const cursor = new Date(start);
  while (cursor <= now) {
    const key = toDateKey(cursor);
    seriesMap.set(key, { date: key, views: 0, videos: 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  if (memberIds.length === 0) {
    return Array.from(seriesMap.values());
  }

  const [postsForSeries, targetsForSeries] = await Promise.all([
    // One row per video published in the window (keyed on updatedAt, matching
    // the brand dashboard's publish-time proxy).
    prisma.scheduledPost.findMany({
      where: {
        userId: { in: memberIds },
        status: "PUBLISHED",
        updatedAt: { gte: start },
        // BRAND scope: only posts in this brand's own campaigns, and (brand
        // lens only) drop videos the brand marked irrelevant — the flag is
        // propagated to every linked PlatformPost of the video, so "no
        // target carries a flagged platform post" excludes the whole video.
        ...(scopeBrandId
          ? {
              campaign: { brandId: scopeBrandId },
              targets: {
                none: { platformPost: { markedIrrelevantAt: { not: null } } },
              },
            }
          : {}),
      },
      select: { updatedAt: true },
    }),
    // Views bucketed by the platform target's publishedAt.
    prisma.postTarget.findMany({
      where: {
        scheduledPost: {
          userId: { in: memberIds },
          status: "PUBLISHED",
          // BRAND scope: only this brand's own campaigns.
          ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
        },
        status: "PUBLISHED",
        publishedAt: { gte: start, not: null },
      },
      select: {
        publishedAt: true,
        platformPost: { select: { viewCount: true, markedIrrelevantAt: true } },
      },
    }),
  ]);

  for (const p of postsForSeries) {
    const point = seriesMap.get(toDateKey(p.updatedAt));
    if (point) point.videos += 1;
  }
  for (const t of targetsForSeries) {
    if (!t.publishedAt) continue;
    // BRAND lens only: skip views from marked-irrelevant posts (the nested
    // to-one select can't be where-filtered). Community keeps the reach.
    if (scopeBrandId && t.platformPost?.markedIrrelevantAt) continue;
    const point = seriesMap.get(toDateKey(t.publishedAt));
    if (point) point.views += t.platformPost?.viewCount ?? 0;
  }

  return Array.from(seriesMap.values());
}
