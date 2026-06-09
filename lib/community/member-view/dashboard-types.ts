/**
 * MONEY-FREE dashboard types for the CREATOR-FACING community member view.
 *
 * These mirror the rich leader-dashboard visuals (`lib/community/dashboard-types.ts`)
 * but DELIBERATELY EXCLUDE every earnings/spend/pay lane. A creator may see the
 * community's reach, growth, content, and per-creator VIEW metrics — but NEVER
 * money. The privacy boundary is enforced at the TYPE level here (no earnings
 * field exists to fill) AND at the data level (the money-free aggregators in
 * `lib/community/dashboard/trends.ts` never read a pay column).
 *
 * What's brought over from the leader dashboard, money-stripped:
 *  - Hero KPIs: Members · Videos · Views (NO Earnings card).
 *  - Trends: views-by-platform · posting cadence · new members (NO earnings band).
 *  - Creators health (5–8): active/dormant · engagement · momentum · avg-views —
 *    these are already 100% money-free, reused verbatim (`CreatorsHealthData`).
 *  - Content (13–15): top videos · platform donut · view histogram — already
 *    money-free, reused verbatim (`ContentData`).
 *  - The Campaigns band (9–12) is OMITTED ENTIRELY: every one of its visuals
 *    carries earnings/spend, so it has no money-free counterpart.
 *
 * Client chart components import these (and the shared client-safe leader types)
 * NEVER the `@/lib/community` server barrel — which drags Prisma/ioredis into
 * the browser bundle and breaks `next build`.
 *
 * See docs/plans/community-feature.md.
 */
import type {
  DashboardWindow,
  KpiDelta,
  ViewsByPlatformPoint,
  CadencePoint,
  NewMembersPoint,
  CreatorsHealthData,
  ContentData,
} from "@/lib/community/dashboard-types";

/**
 * MONEY-FREE hero KPIs: all-time totals for Members / Videos / Views, each with
 * a trailing-30d-vs-prior-30d delta. The leader hero's `totalEarnings` +
 * `deltas.earnings` are INTENTIONALLY ABSENT — there is no field to leak.
 */
export interface MemberHeroKpis {
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
  deltas: {
    members: KpiDelta;
    videos: KpiDelta;
    views: KpiDelta;
  };
}

/**
 * MONEY-FREE trend bundle: views-by-platform, posting cadence, and new-members
 * over the requested window. The leader trends' `earnings` series is
 * INTENTIONALLY ABSENT.
 */
export interface MemberTrendsData {
  window: DashboardWindow;
  viewsByPlatform: ViewsByPlatformPoint[];
  cadence: CadencePoint[];
  newMembers: NewMembersPoint[];
}

/**
 * The MONEY-FREE community dashboard bundle attached to the member-view
 * response. Reuses the already-money-free `CreatorsHealthData` + `ContentData`
 * shapes verbatim; the hero + trends are the money-stripped variants above. NO
 * campaigns band, NO members table (the leader's members table carries
 * earnings) — the member view keeps its own leaderboard for the per-creator
 * view metrics.
 */
export interface MemberDashboardData {
  window: DashboardWindow;
  hero: MemberHeroKpis;
  trends: MemberTrendsData;
  creators: CreatorsHealthData;
  content: ContentData;
}
