/**
 * GET /api/dashboard
 * Returns comprehensive dashboard metrics including platform post stats.
 *
 * Optional `from` / `to` query params (ISO date or datetime) window the
 * TIME-ATTRIBUTABLE aggregates for the page-level analytics range selector.
 * Missing both = all-time = the exact historical behavior (byte-identical
 * response). `to` defaults to now; a date-only `to` (YYYY-MM-DD) is
 * inclusive of its whole UTC day (mirrors the top-videos custom range).
 * Invalid dates or `from` > `to` → 400.
 *
 * ── Windowed vs unwindowed split ────────────────────────────────────────────
 * WINDOWED (time-attributable — the event carries a timestamp inside the
 * window):
 *   - publishedToday / publishedThisWeek (via-Ripple publish counts; windowed
 *     by ScheduledPost.updatedAt — the publish transition stamp. All-time
 *     keeps publishedThisWeek's historical trailing-7d semantic, which is
 *     what its "(7d)" label means; publishedToday intersects "today" with
 *     the window, so a window excluding today honestly yields 0.)
 *   - totalPosted / platformPostCount (unique videos; a UnifiedVideo group
 *     counts when ANY of its platform copies was posted in the window)
 *   - totalViews / totalLikes / totalComments (engagement aggregate)
 *   - instagramViews / tiktokViews / youtubeViews (per-platform views)
 *   - totalEarnings (windowed by the earning event's own timestamp — the
 *     PlatformPost.postedAt the pay path attributes the dollars to; rows
 *     with NO postedAt cannot be attributed to a window and drop out of
 *     windowed totals, but always count in all-time)
 *   All platform-post windows filter on `postedAt` — when the post went live.
 * UNWINDOWED (inherently current-state):
 *   - scheduledCount (the LIVE queue), failedTotal (the LIVE backlog)
 *   - refreshCount / maxRefreshes / canRefresh (today's quota)
 *   - plan / isAdmin, campaigns (current campaign cards), recentPosts (the
 *     fixed most-recent activity slice)
 *
 * POST /api/dashboard
 * Triggers a view count refresh. Daily caps live in SiteSettings
 * (`maxFreeRefreshes` / `maxProRefreshes` / `maxMaxRefreshes`).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { platformPostKey } from "@/lib/platform-post-identity";
import {
  effectivePlan,
  EFFECTIVE_PLAN_SELECT,
  PLAN_LIMITS,
  type EffectivePlanUser,
} from "@/lib/plan";
import { resolveActingUserId } from "@/lib/community";
import {
  filterSessionControlledCampaigns,
  campaignOwnedByScopeOrgWhere,
  scopeAdmitsPersonalCampaigns,
} from "@/lib/community/session-scope";
import { Prisma } from "@prisma/client";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { reallyScheduledWhere } from "@/lib/posts/really-scheduled-where";
import { toNum, toNumOrNull } from "@/lib/money";
import {
  calcSnapshotDashboardEarnings,
  sumRetainerPerCycle,
  type CampaignRateScope,
} from "@/lib/dashboard-earnings";
import { sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
import { type ViewBonus } from "@/lib/pay-aggregate";
import { syncPostsForAccount } from "@/lib/providers";
import { createManualRefreshContext } from "@/lib/sync/manual-account-refresh";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { getSiteSettings } from "@/lib/site-settings";
import { matchQueue } from "@/lib/queue";
import { generateHashes } from "@/lib/matching/hash";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { getPublicUrl } from "@/lib/storage";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import { addHours, subDays, subHours } from "date-fns";
import {
  isSameUtcDay,
  utcEndOfDay,
  utcStartOfDay,
  utcStartOfDayNDaysAgo,
} from "@/lib/date-utc";
import { claimDailyRefresh } from "@/lib/refresh-cap";
import { REVIEW_LINK_RAW_COLUMNS } from "@/lib/review-link/surface";

export async function GET(_req: NextRequest) {
  const { userId: sessionUserId, error } = await requireSession();
  if (error) return error;

  // Demo mode: return fake data for screenshots (add ?demo=true to URL)
  const url = new URL(_req.url);
  if (url.searchParams.get("demo") === "true") {
    return NextResponse.json({
      scheduledCount: 12,
      publishedToday: 4,
      publishedThisWeek: 23,
      failedTotal: 1,
      totalPosted: 847,
      totalViews: 2_483_219,
      totalLikes: 187_432,
      totalComments: 24_891,
      platformPostCount: 847,
      totalEarnings: 18_725,
      retainerPerCycle: 0,
      instagramViews: 1_341_892,
      tiktokViews: 1_141_327,
      youtubeViews: 0,
      refreshCount: 1,
      maxRefreshes: 3,
      canRefresh: true,
      recentPosts: [
        { id: "demo-1", description: "Morning routine for finals week 📚", status: "PUBLISHED", scheduledAt: subHours(new Date(), 2).toISOString(), campaign: { id: "c1", name: "Study Content", color: "#6366f1" }, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "studywithjess" }, status: "PUBLISHED", viewCount: 45_230 }], video: { id: "v1", filename: "morning-routine.mp4" } },
        { id: "demo-2", description: "Best note-taking app for 2026 🔥", status: "PUBLISHED", scheduledAt: subHours(new Date(), 5).toISOString(), campaign: { id: "c1", name: "Study Content", color: "#6366f1" }, targets: [{ connectedAccount: { platform: "TIKTOK", username: "studyjess" }, status: "PUBLISHED", viewCount: 128_400 }], video: { id: "v2", filename: "note-taking-app.mp4" } },
        { id: "demo-3", description: "How I organize my semester schedule ✨", status: "SCHEDULED", scheduledAt: addHours(new Date(), 3).toISOString(), campaign: { id: "c2", name: "Productivity", color: "#10b981" }, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "studywithjess" }, status: "SCHEDULED", viewCount: null }, { connectedAccount: { platform: "TIKTOK", username: "studyjess" }, status: "SCHEDULED", viewCount: null }], video: { id: "v3", filename: "semester-schedule.mp4" } },
        { id: "demo-4", description: "Study with me: 3 hour session 🎧", status: "PUBLISHED", scheduledAt: subDays(new Date(), 1).toISOString(), campaign: { id: "c1", name: "Study Content", color: "#6366f1" }, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "studywithjess" }, status: "PUBLISHED", viewCount: 89_100 }], video: { id: "v4", filename: "study-with-me.mp4" } },
        { id: "demo-5", description: "5 apps every student needs 📱", status: "PUBLISHED", scheduledAt: subDays(new Date(), 1).toISOString(), campaign: { id: "c2", name: "Productivity", color: "#10b981" }, targets: [{ connectedAccount: { platform: "TIKTOK", username: "studyjess" }, status: "PUBLISHED", viewCount: 234_500 }], video: { id: "v5", filename: "student-apps.mp4" } },
      ],
      campaigns: [
        { id: "c1", name: "Study Content", color: "#6366f1", connectedAccounts: [{ id: "a1", platform: "INSTAGRAM", username: "studywithjess" }, { id: "a2", platform: "TIKTOK", username: "studyjess" }], _count: { scheduledPosts: 5 } },
        { id: "c2", name: "Productivity", color: "#10b981", connectedAccounts: [{ id: "a3", platform: "INSTAGRAM", username: "productivityjess" }, { id: "a4", platform: "TIKTOK", username: "studyjess" }], _count: { scheduledPosts: 4 } },
        { id: "c3", name: "Campus Life", color: "#f59e0b", connectedAccounts: [{ id: "a5", platform: "TIKTOK", username: "studyjess" }], _count: { scheduledPosts: 3 } },
      ],
    });
  }

  // ── Analytics window (`from`/`to`) — validated BEFORE any data access.
  // Missing both → all-time → every query below is byte-identical to the
  // historical no-param behavior (the window spreads are `{}`).
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const windowActive = fromParam !== null || toParam !== null;
  let windowFrom: Date | undefined;
  let windowTo: Date | undefined;
  if (windowActive) {
    if (fromParam !== null) {
      const parsed = Date.parse(fromParam);
      if (!Number.isFinite(parsed)) {
        return NextResponse.json(
          { error: "Invalid `from` date" },
          { status: 400 },
        );
      }
      windowFrom = new Date(parsed);
    }
    if (toParam !== null) {
      const parsed = Date.parse(toParam);
      if (!Number.isFinite(parsed)) {
        return NextResponse.json(
          { error: "Invalid `to` date" },
          { status: 400 },
        );
      }
      // A date-only `to` is inclusive of its whole UTC day, so a custom pick
      // "…&to=2026-01-31" keeps Jan 31's posts (same convention as the
      // top-videos custom range resolver).
      windowTo = /^\d{4}-\d{2}-\d{2}$/.test(toParam)
        ? utcEndOfDay(new Date(parsed))
        : new Date(parsed);
    } else {
      // `to` defaults to now.
      windowTo = new Date();
    }
    if (windowFrom && windowFrom.getTime() > windowTo.getTime()) {
      return NextResponse.json(
        { error: "`from` must be on or before `to`" },
        { status: 400 },
      );
    }
  }
  // Prisma `where` spread for every platform-post lane: posts count for the
  // window iff they went live (`postedAt`) inside it. `{}` off-window.
  const postedAtWindow =
    windowActive && windowTo
      ? {
          postedAt: {
            ...(windowFrom ? { gte: windowFrom } : {}),
            lte: windowTo,
          },
        }
      : {};

  const acting = await resolveActingUserId(sessionUserId!);
  if (acting.error) return acting.error;
  const userId = acting.actingUserId;
  // Impersonation scope (TENANT-BOUND): when a leader "views as" a member M who
  // also belongs to another brand B, NONE of M's OTHER-brand data may leak to the
  // leader — not the counts, not the recent posts (campaign names + account
  // handles), not the aggregate engagement / per-platform views / unique-video
  // totals, and not the dollars. EVERY aggregate below is bounded to campaigns +
  // accounts OWNED by the org the "View as" session is bound to (`scopeOrgId`),
  // resolved ONCE up front (P1-GATE2 F1 — Wave B scoped only earnings + cards).
  // `null` / false when not impersonating, so a normal creator's dashboard is
  // byte-identical (the pre-scope queries + every filter below are skipped).
  const { scopeOrgId, impersonating } = acting;

  try {
  const todayStart = utcStartOfDay();
  const todayEnd = utcEndOfDay();
  const weekStart = utcStartOfDayNDaysAgo(7);

  // Pre-scope (impersonation only): resolve the allowed campaign + connected-
  // account id sets for the acting user under the bound org, BEFORE the aggregate
  // queries so every count / recent-post / platform aggregate / group-by /
  // unique-video lane can be filtered to them. An account is in scope iff its
  // campaign is owned by `scopeOrgId`; personal accounts (campaignId null) and
  // personal scheduled posts (campaignId null) are denied under "View as".
  let scopedCampaignIdSet: Set<string> | null = null;
  // Account-level scope as a RELATION predicate (codex F3-r4): each account's
  // CURRENT campaign is read ATOMICALLY with the row it authorizes, so a
  // reassigned account can't survive the live JOIN — replaces the prior
  // materialized account-id snapshot (a check/use race). Null off-impersonation.
  let accountCampaignWhere: Prisma.ConnectedAccountWhereInput | null = null;
  let admitPersonal = false;
  /**
   * How many of the acting user's campaigns this View-as session is NOT allowed
   * to see — i.e. campaigns owned by ANOTHER organisation, the single exclusion
   * the owner permits ("org when impersonating should see everything thats the
   * same except for other communities for brand sponsored campaigns",
   * 2026-08-24).
   *
   * DISCLOSED, never silently subtracted. An "Earnings $850" tile that quietly
   * means "$850 of a real $7,805, the rest belongs to campaigns you may not
   * see" is a lie by omission, and it is the number a human reads before
   * approving a payout. The client renders this as "N campaigns hidden".
   * Always 0 for a normal self-session, which sees all of its own campaigns.
   */
  let hiddenCampaignCount = 0;
  if (impersonating) {
    const allCampaigns = await prisma.campaign.findMany({
      where: { userId: userId! },
      select: { id: true, userId: true, brandId: true, masterCampaignId: true },
    });
    const owned = await filterSessionControlledCampaigns(scopeOrgId!, allCampaigns);
    scopedCampaignIdSet = new Set(owned.map((c) => c.id));
    // Both sets are already in hand — the disclosure costs no extra query.
    hiddenCampaignCount = allCampaigns.length - owned.length;
    // Owned standalone-master ids the acting user references — derivable straight
    // from `owned` (a brandId-null owned campaign is admissible because its master
    // is owned by scopeOrgId, OR — COMMUNITY scope only — because the master is
    // the creator's OWN standalone program), so no extra query. Feeds the relation
    // predicate's standalone-master branch (masterCampaignId has no Prisma FK).
    const ownedMasterIds = [
      ...new Set(
        owned
          .filter((c) => c.brandId === null && c.masterCampaignId !== null)
          .map((c) => c.masterCampaignId as string),
      ),
    ];
    // Community View-as: also admit personal campaigns + campaignless accounts
    // (roster cards already count those posts). Brand View-as stays fail-closed.
    admitPersonal = await scopeAdmitsPersonalCampaigns(scopeOrgId!);
    const campaignWhere = campaignOwnedByScopeOrgWhere(scopeOrgId!, ownedMasterIds, {
      admitPersonal,
    });
    accountCampaignWhere = admitPersonal
      ? { OR: [{ campaign: campaignWhere }, { campaignId: null }] }
      : { campaign: campaignWhere };
  }
  // Prisma `where` fragments that narrow to the in-scope campaigns / accounts
  // under impersonation and are no-ops (empty spread) for a normal self-session.
  const scopedScheduledWhere = scopedCampaignIdSet
    ? admitPersonal
      ? {
          OR: [
            { campaignId: { in: [...scopedCampaignIdSet] } },
            { campaignId: null },
          ],
        }
      : { campaignId: { in: [...scopedCampaignIdSet] } }
    : {};
  // Account-level relation predicate spread into every connectedAccount filter;
  // `{}` off-impersonation → byte-identical self-session.
  const scopedAccountFilter: Prisma.ConnectedAccountWhereInput =
    accountCampaignWhere ?? {};
  // Query-time tenant binding for the campaign-scoped reads (cards + revenue):
  // the allowed campaign-id set applied at the Prisma `where` boundary, not a
  // post-filter (codex F3). No-op for a normal self-session.
  const scopedCampaignIdWhere = scopedCampaignIdSet
    ? { id: { in: [...scopedCampaignIdSet] } }
    : {};
  // Unique-video grouped lane: a UnifiedVideo counts for the bound org iff it has
  // at least one link on an account whose CURRENT campaign is in scope (relation
  // predicate — atomic). The analytics window rides the SAME link predicate — a
  // group counts for the window iff any of its platform copies was posted in it.
  // `{}` for a normal self-session with no window (byte-identical all-time).
  const unifiedLinkPostWhere: Prisma.PlatformPostWhereInput = {
    ...(accountCampaignWhere
      ? { connectedAccount: accountCampaignWhere }
      : {}),
    ...postedAtWindow,
  };
  const scopedUnifiedLinksWhere =
    Object.keys(unifiedLinkPostWhere).length > 0
      ? {
          links: {
            some: {
              platformPost: unifiedLinkPostWhere,
            },
          },
        }
      : {};

  const [
    user,
    scheduledCount,
    publishedToday,
    publishedThisWeek,
    failedTotal,
    totalPosted,
    recentPosts,
    campaigns,
    platformPostStats,
    uniqueVideoCounts,
    viewsByPlatform,
    revenueData,
    siteSettings,
  ] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId! },
      select: {
        // EFFECTIVE_PLAN_SELECT (plan + trial/subscription fields) so the
        // refresh quota below uses effectivePlan — a lapsed/undecided trial
        // (stored plan="MAX") gets FREE refresh quota, not MAX.
        ...EFFECTIVE_PLAN_SELECT,
        // adminRole is the authoritative admin gate — see POST handler.
        adminRole: true,
        dashboardRefreshCount: true,
        dashboardRefreshDate: true,
      },
    }),

    // Dashboard "Scheduled" tile. Same shared "really scheduled" definition
    // the planner badge and the campaign cards use — one rule, one place
    // (lib/posts/really-scheduled-where.ts).
    prisma.scheduledPost.count({
      where: reallyScheduledWhere({ userId: userId!, ...scopedScheduledWhere }),
    }),

    prisma.scheduledPost.count({
      // publishedToday — windowed by INTERSECTING "today" with the analytics
      // window (a window that excludes today honestly counts 0). All-time
      // keeps the plain today bounds, byte-identical.
      where: {
        userId: userId!,
        status: "PUBLISHED",
        updatedAt: {
          gte:
            windowFrom && windowFrom.getTime() > todayStart.getTime()
              ? windowFrom
              : todayStart,
          lte:
            windowActive && windowTo && windowTo.getTime() < todayEnd.getTime()
              ? windowTo
              : todayEnd,
        },
        ...scopedScheduledWhere,
      },
    }),

    prisma.scheduledPost.count({
      // publishedThisWeek — the "Via Ripple" publish count. Windowed by the
      // analytics window when one is active; the trailing-7d bound is the
      // ALL-TIME fallback only (that is the stat's historical "(7d)" label
      // semantic, kept byte-identical when no window is sent).
      where: {
        userId: userId!,
        status: "PUBLISHED",
        updatedAt:
          windowActive && windowTo
            ? { ...(windowFrom ? { gte: windowFrom } : {}), lte: windowTo }
            : { gte: weekStart },
        ...scopedScheduledWhere,
      },
    }),

    prisma.scheduledPost.count({
      where: { userId: userId!, status: "FAILED", ...scopedScheduledWhere },
    }),

    prisma.scheduledPost.count({
      where: { userId: userId!, status: "PUBLISHED", ...scopedScheduledWhere },
    }),

    prisma.scheduledPost.findMany({
      // Exclude empty planner backlog placeholders — the ensure-daily-rows
      // drafts. Exact inverse of lib/planner/orphan-filter.ts isOrphanDraft:
      // hide a row ONLY when it has no video AND no targets AND no typed
      // description AND an untouched creative phase. Anything the user has
      // actually worked on (typed a caption, moved to FILMING, …) stays in
      // Recent Activity even before a video/target is attached — the previous
      // video-or-targets test wrongly hid those in-progress drafts.
      where: {
        userId: userId!,
        // Impersonation scope applied BEFORE the take:10 limit so the recent-post
        // slice is drawn only from in-scope campaigns (no cross-org names/handles).
        ...scopedScheduledWhere,
        NOT: {
          videoId: null,
          targets: { none: {} },
          description: "",
          creativePhase: "NOT_STARTED",
        },
      },
      orderBy: { scheduledAt: "desc" },
      take: 10,
      include: {
        video: { select: { id: true, filename: true, storagePath: true, thumbnailPath: true } },
        campaign: { select: { id: true, name: true, color: true } },
        targets: {
          // Reassignment escape (codex F3-r4): under View-as admit only targets
          // whose connectedAccount's CURRENT campaign is in scope, read atomically
          // via the relation predicate (replaces the prior post-filter over a
          // materialized account-id set). `where: {}` off-impersonation.
          where: accountCampaignWhere
            ? { connectedAccount: accountCampaignWhere }
            : {},
          include: {
            connectedAccount: {
              select: { platform: true, username: true },
            },
          },
        },
      },
    }),

    prisma.campaign.findMany({
      // Active dashboard view — archived hidden; isMaster group templates
      // (admin-owned) excluded so they never show as a creator campaign.
      // Impersonation scope (codex F3): bound to the in-scope campaign-id set at
      // the DB boundary so a foreign card is never fetched, not merely filtered
      // out below. No-op for a normal self-session.
      where: { userId: userId!, isMaster: false, archivedAt: null, ...scopedCampaignIdWhere },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        color: true,
        // brandId feeds the org-root display filter below (dual-account F1).
        // Not exposed on the wire — dropped by the filter/map before response.
        brandId: true,
        // Display surface (dashboard campaign cards show which platforms are
        // connected) — exclude soft-disconnected rows so a disconnected
        // account can't read as "connected" here. Mirrors the
        // `disconnectedAt: null` filter in app/api/accounts/route.ts and the
        // campaign-detail GET (app/api/campaigns/[id]/route.ts).
        connectedAccounts: {
          where: { disconnectedAt: null },
          select: { id: true, platform: true, username: true },
        },
        _count: {
          select: {
            // Dashboard campaign cards — same shared predicate as the
            // campaigns-list card so the two screens can't disagree.
            scheduledPosts: { where: reallyScheduledWhere() },
          },
        },
      },
    }),

    prisma.platformPost.aggregate({
      where: {
        // Ignore posts whose ConnectedAccount has been disconnected.
        // Disconnect is a soft delete (sets disconnectedAt) and the
        // child PlatformPost rows persist for re-connect resync, but
        // they shouldn't leak into the dashboard's "your posts" totals.
        //
        // Deliberately NO markedIrrelevantAt filter here (or on the other
        // view/video-count lanes below): "Mark Irrelevant" is a BRAND-side
        // lens — the creator's OWN dashboard keeps the post's views/counts.
        // Only the earnings query further down drops it (the brand will
        // never pay it, so it can't show as creator money).
        // Impersonation scope: also bound to in-scope accounts (no-op for self).
        connectedAccount: {
          userId: userId!,
          disconnectedAt: null,
          ...scopedAccountFilter,
        },
        // Analytics window (engagement lane) — `{}` all-time.
        ...postedAtWindow,
      },
      _sum: {
        viewCount: true,
        likeCount: true,
        commentCount: true,
      },
      _count: true,
    }),

    // Count unique videos (UnifiedVideo groups count as 1, ungrouped posts count as 1 each)
    Promise.all([
      prisma.unifiedVideo.count({
        // Impersonation scope: only groups touching an in-scope account (no-op self).
        where: { userId: userId!, ...scopedUnifiedLinksWhere },
      }),
      // NOT a `count()`. The same social account connected through both
      // Outstand and Post for Me syncs the SAME media twice (production: 247
      // Instagram pairs) and nothing here filters on
      // `ConnectedAccount.provider`, so a row count reads one video as two.
      // Selecting the identity column and counting DISTINCT posts is the only
      // honest count. Ungrouped rows only, so this stays a narrow read.
      // See lib/platform-post-identity.ts.
      prisma.platformPost.findMany({
        where: {
          connectedAccount: {
            userId: userId!,
            disconnectedAt: null,
            ...scopedAccountFilter,
          },
          unifiedVideoLink: null, // posts NOT grouped into a UnifiedVideo
          // Analytics window (ungrouped unique-video lane) — `{}` all-time.
          ...postedAtWindow,
        },
        select: { platform: true, platformPostId: true },
      }),
    ]),

    prisma.platformPost.groupBy({
      by: ["platform"],
      where: {
        connectedAccount: {
          userId: userId!,
          disconnectedAt: null,
          ...scopedAccountFilter,
        },
        // Analytics window (per-platform views lane) — `{}` all-time.
        ...postedAtWindow,
      },
      _sum: { viewCount: true },
    }),

    // Revenue: ALL of the user's campaigns + their connected account IDs —
    // the same scope the finances route uses. The earnings total must NOT be
    // gated on the campaign's CURRENT pay config or archive state: a post
    // that carries a pay-rate SNAPSHOT earned under the deal active at sync
    // time, and finances / the pay cycle still pay it, so zeroing out a deal
    // or archiving the campaign must not vanish those dollars from the
    // dashboard (adversarial review finding 2, PR #280). Legacy posts with
    // NO snapshot keep the one rule that matters: they price at the
    // campaign's CURRENT config via the fallback below — an unconfigured
    // campaign falls back to a $0/no-bonus/no-CPM rate, so its legacy posts
    // contribute nothing (self-gating; no explicit config filter needed).
    prisma.campaign.findMany({
      // Impersonation scope (codex F3): the earnings source is bound to the
      // in-scope campaign-id set at the DB boundary (query-time tenant binding),
      // so a foreign campaign's pay config is never fetched. No-op off-impersonation.
      where: { userId: userId!, ...scopedCampaignIdWhere },
      select: {
        id: true,
        name: true,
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
        // Stack 2: fixed per-cycle retainer. Reported as its own PER-CYCLE
        // figure (retainerPerCycle below) — never folded into totalEarnings,
        // which is video pay only. See calcSnapshotDashboardEarnings.
        retainerEnabled: true,
        retainerAmount: true,
        // Feeds accountScopes → earningsAccountIds below, which the
        // platformPost earnings query ALSO filters by
        // `connectedAccount: { disconnectedAt: null }` (see below) — so this
        // filter is behaviorally a no-op today (a disconnected account's id
        // in accountScopes is never read, since no live platformPost row can
        // match it). Filtered anyway for consistency with every other
        // connectedAccounts site and as a defense-in-depth guard against a
        // future edit to the downstream query dropping its own filter.
        connectedAccounts: { where: { disconnectedAt: null }, select: { id: true } },
      },
    }),

    // Site settings run concurrently — they don't depend on any other query.
    getSiteSettings(),
  ]);

  // Impersonation scope: reuse the pre-resolved in-scope campaign id set
  // (`scopedCampaignIdSet`, computed above over ALL of the acting user's
  // campaigns) — it is a superset of both the display-card ids and the
  // earnings-source ids, so it filters the earnings source and the campaign cards
  // without a second scope query. `null` when not impersonating → the filters
  // are no-ops and the response is byte-identical to a normal creator's dashboard.
  const scopedRevenueData = scopedCampaignIdSet
    ? revenueData.filter((c) => scopedCampaignIdSet!.has(c.id))
    : revenueData;

  // Calculate refresh limits (siteSettings already resolved above in Promise.all)
  const plan = user ? effectivePlan(user as EffectivePlanUser) : "FREE";
  // Admin gate is `adminRole === "ADMIN"`, NOT plan. See POST handler for
  // the full rationale (plan = billing, adminRole = platform permission).
  const isAdmin = user?.adminRole === "ADMIN";
  const maxRefreshes = isAdmin
    ? Number.POSITIVE_INFINITY
    : plan === "MAX"
      ? siteSettings.maxMaxRefreshes
      : plan === "PRO"
        ? siteSettings.maxProRefreshes
        : // ⬅️ 2026-08-15 — LITE is a PAID tier, so refresh is no longer 0 for
          // it (owner: "give LITE everything except boosted"). From the marketed
          // constant, not SiteSettings — there is no `maxLiteRefreshes` column,
          // so `PLAN_LIMITS.LITE.refreshesPerDay` is both the marketed and the
          // enforced number and the two cannot drift. Mirrored EXACTLY in the
          // POST handler below and in /api/campaigns/[id]/refresh-views; all
          // three must agree or the button and the 429 disagree.
          plan === "LITE"
          ? PLAN_LIMITS.LITE.refreshesPerDay
          : 0; // FREE: a paid feature → 0 so canRefresh=false (button grays out, POST 429s)
  const isToday =
    user?.dashboardRefreshDate &&
    isSameUtcDay(user.dashboardRefreshDate, new Date());
  const refreshCount = isToday ? (user?.dashboardRefreshCount ?? 0) : 0;

  // Calculate total earnings using PlatformPost through the SHARED
  // snapshot-aware pay path (lib/pay-aggregate.ts via
  // calcSnapshotDashboardEarnings) — per-post rate snapshots, manual
  // overrides and the per-campaign aggregate bonus, the same math the pay
  // cycle and finances use. The campaign's CURRENT rate is only a fallback
  // for legacy rows with no snapshot, so a rate edit can never reprice
  // historical dashboard totals (Codex MEDIUM, PR #280).
  const accountScopes = new Map<string, CampaignRateScope>();
  for (const campaign of scopedRevenueData) {
    const fallback = {
      // paymentPerVideo / cpmRate are Decimal money columns — collapse at
      // the boundary.
      paymentPerVideo: toNum(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? [],
      viewBonusMode: (campaign.viewBonusMode as string) ?? "REPLACE",
      cpmRatePerUnit: toNumOrNull(campaign.cpmRate),
      cpmViewUnit: campaign.cpmViewUnit ?? 1000,
      cpmCapViews: campaign.cpmCapViews ?? null,
      cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
      cpmMode: campaign.cpmMode ?? "ADD",
      cpmMinViews: campaign.cpmMinViews ?? null,
      tierEvaluationMode: campaign.tierEvaluationMode ?? "PER_VIDEO",
    };
    for (const acc of campaign.connectedAccounts) {
      accountScopes.set(acc.id, {
        campaignId: campaign.id,
        fallback,
        // Stack 2: cross-platform view aggregation (HIGHEST = today's max).
        viewAggregationMode: campaign.viewAggregationMode ?? null,
      });
    }
  }

  // Stack 2 retainer — reported SEPARATELY, per cycle, never folded into
  // totalEarnings (see lib/dashboard-earnings.ts for why a lifetime fold is
  // wrong). Derived from the CAMPAIGNS, not from accountScopes: a campaign
  // with zero connected accounts is still owed its retainer, and accountScopes
  // only gains entries inside `for (const acc of campaign.connectedAccounts)`.
  const retainerPerCycle = sumRetainerPerCycle(
    scopedRevenueData.map((c) => ({
      id: c.id,
      retainerEnabled: c.retainerEnabled,
      retainerAmount: toNumOrNull(c.retainerAmount),
    })),
  );

  let totalEarnings = 0;
  const earningsAccountIds = [...accountScopes.keys()];
  if (earningsAccountIds.length > 0) {
    // Query actual synced PlatformPosts (real posted videos with real view counts).
    // Also filter out posts from disconnected accounts so they don't inflate
    // earnings totals after a user disconnects.
    const platformPosts = await prisma.platformPost.findMany({
      where: {
        connectedAccountId: { in: earningsAccountIds },
        connectedAccount: { disconnectedAt: null },
        mediaType: { in: ["VIDEO", "REELS", "REEL"] },
        // Analytics window — earnings attribute to the earning event's own
        // timestamp (the post's `postedAt`, the same field the pay path
        // rides). Rows with NO postedAt can't be attributed to a window and
        // drop out here; they always count in the all-time total (`{}`).
        ...postedAtWindow,
        // NO row-level exclusion filter. `excludeFromEarnings` and
        // `markedIrrelevantAt` are composed at the GROUP level inside
        // calcSnapshotDashboardEarnings — the same place, and the same way,
        // app/api/finances/route.ts and lib/pay-cycle-service.ts compose them.
        //
        // Filtering here instead was a genuine money disagreement, not a
        // stylistic difference: a partially-flagged cross-platform UnifiedVideo
        // group lost only its flagged member to the `where`, so the survivors
        // reached the calc looking like an ordinary group and paid FULL price
        // on the dashboard, while finances and the pay cycle saw the flag on
        // the full group and paid $0. An excluded row costs nothing to carry —
        // computeAggregatePay skips it entirely (no count, no views, no pay,
        // no tier vote) — so a standalone flagged post still contributes $0.
      },
      select: {
        id: true,
        viewCount: true,
        connectedAccountId: true,
        postedAt: true,
        excludeFromEarnings: true,
        // CREATOR-SIDE SPLIT for "Mark Irrelevant": the creator's stats lanes
        // keep the post, but EARNINGS drop it — the brand disowned the video
        // and will never pay it, so it must not show as creator money.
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

    totalEarnings = calcSnapshotDashboardEarnings(platformPosts, accountScopes);
  }

  // Views by platform
  const viewsMap: Record<string, number> = {};
  for (const row of viewsByPlatform) {
    viewsMap[row.platform] = row._sum.viewCount ?? 0;
  }

  // Unique video count: grouped videos (UnifiedVideo) + ungrouped platform
  // posts, the ungrouped side counted by DISTINCT platform post id so a post
  // synced under two providers is one video, not two.
  const [groupedVideoCount, ungroupedPosts] = uniqueVideoCounts;
  const ungroupedPostCount = new Set(ungroupedPosts.map(platformPostKey)).size;
  const uniqueVideoCount = groupedVideoCount + ungroupedPostCount;

  // Build thumbnail URLs for recent posts (same as campaign route).
  // (The former inline `topPosts` payload — raw mediaUrl thumbnails, expiring
  // on IG/TikTok — is GONE: the dashboard's Top-Videos card now runs the
  // shared BrandTopVideos section off GET /api/dashboard/top-videos, which
  // reuses the brand/community aggregation incl. selfHealingThumbUrl.)
  const recentPostsWithThumbnails = recentPosts.map((post) => {
    // Only use thumbnailPath (JPEG) — never fall back to storagePath (.mp4)
    // because <img src="...mp4"> doesn't work. Videos without thumbnails show an icon.
    const thumbnailUrl = post.video?.thumbnailPath
      ? getPublicUrlSafe(post.video.thumbnailPath)
      : null;
    // Impersonation scope (codex F3-r4): a TARGET can point at a connected account
    // reassigned to ANOTHER org's campaign after this post was created (PATCH
    // /api/accounts/[id]). That escape is now closed at the DB `where` boundary of
    // the recent-posts fetch above (targets are filtered by the relation predicate
    // `connectedAccount.campaign` — read atomically, no stale-set window), so
    // `post.targets` here already carries only in-scope targets.
    return {
      ...post,
      targets: post.targets,
      video: post.video
        ? { id: post.video.id, filename: post.video.filename, thumbnailUrl }
        : post.video,
      // LAST, so it wins over the `...post` spread. Same defect class as the
      // planner list (app/api/posts/route.ts): the recent-posts fetch is an
      // `include:` — the FULL ScheduledPost row — so `reviewPublicId` rides the
      // wire by default. Auto-minting on attach populates it on ordinary rows,
      // and this endpoint loads on every dashboard visit under View-as, so
      // without the strip an org leader would receive the member's live
      // approve-capable bearer tokens. The dashboard renders none of these
      // columns; the derived `reviewLink` surface is the only sanctioned path.
      ...REVIEW_LINK_RAW_COLUMNS,
    };
  });

  return NextResponse.json({
    scheduledCount,
    publishedToday,
    publishedThisWeek,
    failedTotal,
    totalPosted: uniqueVideoCount, // unique videos across all synced accounts (deduplicated)
    totalViews: platformPostStats._sum.viewCount ?? 0,
    totalLikes: platformPostStats._sum.likeCount ?? 0,
    totalComments: platformPostStats._sum.commentCount ?? 0,
    platformPostCount: uniqueVideoCount, // unique videos, not per-platform duplicates
    totalEarnings,
    // Number of the creator's campaigns withheld from every figure above
    // because another organisation owns them. 0 for a normal self-session.
    hiddenCampaignCount,
    // The bound org's campaignless answer, so the client can state the RIGHT
    // shortfall. A BRAND View-as also withholds the creator's campaignless
    // posts, which `hiddenCampaignCount` cannot count (they belong to no
    // campaign), so a brand session must disclose even at 0. Undefined off
    // impersonation — no scope, nothing withheld, nothing claimed.
    scopeAdmitsPersonalRows: impersonating ? admitPersonal : undefined,
    // Video pay is `totalEarnings`; this is the retainer owed PER PAY CYCLE,
    // summed across the creator's retainer campaigns. 0 = no retainer lane.
    retainerPerCycle,
    instagramViews: viewsMap["INSTAGRAM"] ?? 0,
    tiktokViews: viewsMap["TIKTOK"] ?? 0,
    youtubeViews: viewsMap["YOUTUBE"] ?? 0,
    refreshCount,
    maxRefreshes,
    canRefresh: isAdmin || refreshCount < maxRefreshes,
    plan,
    // Surfaced so the dashboard UI can suppress the "(used/cap)" suffix
    // for admins (their cap is effectively unlimited).
    isAdmin,
    recentPosts: recentPostsWithThumbnails,
    // Dual-account F1 (task #75 D3): drop the org's ROOT program campaign
    // (userId === brandId) from this creator-facing list so an isCreatorEnabled
    // brand owner never sees it as one of "their" creator campaigns. brandId was
    // selected only for this predicate — strip it so it never reaches the wire.
    // Impersonation scope: also drop any card NOT owned by the bound org
    // (`scopedCampaignIdSet`) so a leader "viewing as" M never sees M's other-brand
    // campaign identities or their connected-account handles. No-op for self.
    campaigns: campaigns
      .filter(
        (c) =>
          !isOrgRootBrandCampaign({ userId: userId!, brandId: c.brandId }) &&
          (scopedCampaignIdSet === null || scopedCampaignIdSet.has(c.id)),
      )
      .map(({ brandId: _brandId, ...rest }) => rest),
  });
  } catch (err) {
    console.error("Dashboard GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/dashboard — Refresh view counts for all connected accounts.
 */
export async function POST(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      // EFFECTIVE_PLAN_SELECT so the refresh quota uses effectivePlan — a
      // lapsed/undecided trial (stored plan="MAX") gets FREE quota, not MAX.
      ...EFFECTIVE_PLAN_SELECT,
      // adminRole is the authoritative admin gate — NOT plan. plan tracks
      // billing tier (FREE/PRO), adminRole tracks platform permission. A
      // typical admin has plan=FREE/PRO but adminRole=ADMIN; the previous
      // `plan === "ADMIN"` check silently never fired for them.
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const settings = await getSiteSettings();
  const plan = effectivePlan(user as EffectivePlanUser);
  const isAdmin = user.adminRole === "ADMIN";
  const maxRefreshes = isAdmin
    ? Number.POSITIVE_INFINITY
    : plan === "MAX"
      ? settings.maxMaxRefreshes
      : plan === "PRO"
        ? settings.maxProRefreshes
        : // See the GET handler above — same constant, same reason.
          plan === "LITE"
          ? PLAN_LIMITS.LITE.refreshesPerDay
          : 0; // FREE: a paid feature (gated; mirrors the GET handler)
  // Capture `now` ONCE — the same instant drives both the UTC-day comparison
  // and the row stamp. Re-evaluating `new Date()` in two places can land on
  // opposite sides of 00:00 UTC, which would increment today's count but
  // stamp the row with tomorrow's date (or vice-versa), silently consuming
  // the next day's quota.
  const now = new Date();
  const isToday =
    user.dashboardRefreshDate !== null &&
    isSameUtcDay(user.dashboardRefreshDate, now);
  const currentCount = isToday ? user.dashboardRefreshCount : 0;

  if (!isAdmin && currentCount >= maxRefreshes) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          plan === "FREE" ? "Upgrade for more daily refreshes." : ""
        }`,
        refreshCount: currentCount,
        maxRefreshes,
      },
      { status: 429 }
    );
  }

  // Atomic claim. `claimDailyRefresh` issues mutually-exclusive
  // updateMany writes so that under concurrent UTC rollover, the second
  // request can't silently consume a slot for free (codex round-2: a
  // stale-`isToday` write could overwrite the first request's reset with
  // its own `1` instead of incrementing). Admin (by adminRole) bypasses
  // the cap entirely.
  const { claimed, count: postClaimCount } = await claimDailyRefresh(
    prisma.user,
    userId!,
    { plan, isAdmin },
    maxRefreshes,
    now,
  );
  if (!claimed) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          plan === "FREE" ? "Upgrade for more daily refreshes." : ""
        }`,
        refreshCount: maxRefreshes,
        maxRefreshes,
      },
      { status: 429 },
    );
  }

  // Full rows — syncPostsForAccount needs provider + providerAccountId in
  // addition to the legacy direct-API fields.
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: userId!, disconnectedAt: null },
  });

  let totalSynced = 0;
  const manualContext = createManualRefreshContext();

  for (const account of accounts) {
    try {
      // ALL platforms sync — the previous INSTAGRAM/TIKTOK filter meant the
      // user-facing refresh never pulled YouTube or Facebook history, so
      // those accounts' stats stayed frozen at whatever the one-shot
      // on-connect sync landed (often zero). syncPostsForAccount routes by
      // account.provider, so direct and POST_FOR_ME rows both work.
      // Direct tokens are refreshed first (YouTube's expire after 1 hour).
      const freshAccount = await ensureFreshAccountToken(account);
      const result = await syncPostsForAccount(freshAccount, {
        viewFreezeDays: settings.viewFreezeDays,
        manualContext,
      });
      totalSynced += result.synced;
      // Audience metric: followersCount rides the same refresh trigger
      // (user-triggered → interactive budget tier). Never throws; a failed
      // fetch keeps the last-known-good value.
      await syncFollowerCount(freshAccount, { tier: "interactive" });
    } catch (err) {
      console.error(`[Dashboard Refresh] Error syncing account ${account.id}:`, err);
    }
  }

  // Link posts from scheduled posts (these are known same-video pairs)
  try {
    await linkFromScheduledPosts(userId!);
  } catch (err) {
    console.error("[Dashboard Refresh] Scheduled post linking failed:", err);
  }

  // Trigger hash + caption matching for any new PlatformPost rows. The
  // worker's match-after-oauth job runs generateHashes + matchByHash;
  // hashes are cached on PlatformPostHash so it only processes posts
  // that don't yet have a hash (i.e. ones synced this refresh). Without
  // this, IG + TikTok copies of the same video remain unlinked and
  // metrics double-count.
  if (totalSynced > 0) {
    try {
      await matchQueue.add(
        "match-after-refresh",
        { userId: userId! },
        { jobId: `match-user-${userId}` },
      );
    } catch (err) {
      console.error("[Dashboard Refresh] match enqueue failed:", err);
    }
  }

  return NextResponse.json({
    updated: totalSynced,
    // Use the post-claim count from the helper, NOT `currentCount + 1`.
    // Under concurrent claims `currentCount` is the stale pre-claim
    // value — the authoritative count comes from the row read inside
    // the helper. Falls back to the optimistic estimate only if the
    // helper somehow returned undefined (shouldn't happen on
    // claimed:true).
    refreshCount: postClaimCount ?? currentCount + 1,
    maxRefreshes,
  });
}
