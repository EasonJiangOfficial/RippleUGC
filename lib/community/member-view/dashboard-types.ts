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
 * PEER-ANALYTICS PRIVACY (owner, 2026-08-08): money is not the only thing a
 * member may not see about their PEERS. Every band that attributes metrics to a
 * NAMED other member is gone from this bundle too — the creators-health rows
 * (per-member engagement / momentum / avg-views) and the top-videos grid (each
 * card carries `creatorId` + `creatorName` + that post's views). What remains is
 * strictly COMMUNITY-WIDE: totals, trends, platform mix, view distribution.
 *
 * What's brought over from the leader dashboard, money- AND peer-stripped:
 *  - Hero KPIs: Members · Videos · Views (NO Earnings card).
 *  - Trends: views-by-platform · posting cadence · new members (NO earnings band).
 *  - Content (14–15): platform donuts · view histogram — money-free AND
 *    identity-free (see {@link MemberContentData}); the top-videos grid (13) is
 *    OMITTED because every card names the member who posted it.
 *  - Creators health (5–8) is OMITTED ENTIRELY: all four visuals are per-peer
 *    metrics with names attached.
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
 * The IDENTITY-FREE slice of the leader `ContentData` a member may see: the
 * platform donuts, the de-duped video total, and the view-distribution
 * histogram — all community-wide aggregates with no creator attached.
 *
 * `topVideos` is deliberately EXCLUDED (`Omit`, so this shape tracks
 * `ContentData` automatically): every `TopVideo` carries `creatorId`,
 * `creatorName`, and that post's views/likes/comments, i.e. a named peer's
 * analytics. Excluding it at the TYPE level means the member payload has no
 * field to fill, and `buildMemberDashboard` copies the surviving keys
 * EXPLICITLY, so a future identity-bearing addition to `ContentData` cannot
 * silently flow to members.
 */
export type MemberContentData = Omit<ContentData, "topVideos">;

/**
 * The MONEY-FREE, PEER-FREE community dashboard bundle attached to the
 * member-view response: the money-stripped hero + trends above, plus the
 * identity-free content mix. NO campaigns band, NO members table (the leader's
 * carries earnings), NO creators-health band and NO top-videos grid (both are
 * per-peer analytics — owner, 2026-08-08). A member's OWN metrics travel
 * separately on `MemberViewResponse.viewerStats`.
 *
 * EVERY BAND IS OPTIONAL (owner, 2026-08-08: "allow managers to turn off or on
 * what blocks students see"). A manager may hide the `hero`, `trends`, or
 * `content` block independently (lib/org/member-blocks.ts). When a block is
 * hidden the key is ABSENT here — not zeroed, not empty — because the
 * aggregation that fills it is never run and the bytes never reach the browser.
 * That is the whole point: a `display:none` block is a privacy setting anyone
 * can defeat with devtools, and this surface already withholds peer metrics at
 * the server for exactly that reason. `window` is always present (it labels the
 * request, not a member-visible metric).
 */
export interface MemberDashboardData {
  window: DashboardWindow;
  hero?: MemberHeroKpis;
  trends?: MemberTrendsData;
  content?: MemberContentData;
}

/**
 * The bundle with EVERY band present — what {@link MemberDashboardData} was
 * before the per-block toggles, and what `buildMemberDashboard` returns when it
 * is called with no band filter at all. Exists so callers/tests that hide
 * nothing keep the un-narrowed type and never have to null-check a band they
 * explicitly asked for.
 */
export type FullMemberDashboardData = MemberDashboardData &
  Required<Pick<MemberDashboardData, "hero" | "trends" | "content">>;

/**
 * WHICH bands to build, one boolean per optional band on
 * {@link MemberDashboardData}. Derived by the route from the org's hidden-block
 * set; a `false` here means the band's queries are SKIPPED entirely, so hiding
 * a block is cheaper as well as private.
 */
export interface MemberDashboardBands {
  hero: boolean;
  trends: boolean;
  content: boolean;
}
