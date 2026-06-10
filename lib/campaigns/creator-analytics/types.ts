/**
 * Types for the CREATOR-FACING per-campaign ANALYTICS bundle — the
 * community-member-view-style dashboard a creator sees about a BRAND-SPONSORED
 * campaign they participate in: hero KPIs, reach/cadence trends, peer roster
 * health, and top content, all scoped to THIS campaign's cohort. Rendered
 * ALONGSIDE (never replacing) the normal campaign surfaces (posting, matching,
 * settings, the viewer's own earnings panel).
 *
 * Hard privacy boundary (security-critical):
 *  - MONEY: the ONLY money field in this entire payload is
 *    `hero.viewerEarnings` — the VIEWER's OWN accrued earnings on THIS
 *    campaign. No peer money exists anywhere in these shapes BY DESIGN: the
 *    peer-bearing sections (`creators`, `content`, `trends`) reuse the
 *    already-money-free community shapes, built by aggregators that read no
 *    pay column for the cohort.
 *  - EMAILS: no peer email appears anywhere. The shared `TopVideo.creatorEmail`
 *    key is STRIPPED from `content.topVideos` (not just nulled) — usernames and
 *    display names are fine (public handles).
 *
 * Scope: every cohort metric is THIS campaign's slice only — posts on accounts
 * CURRENTLY attached to this campaign. Never the cohort's other campaigns,
 * never the brand's other campaigns. See the sibling
 * `lib/campaigns/creator-leaderboard/types.ts` (the ranked peer board) and
 * `lib/community/member-view/dashboard-types.ts` (the community twin).
 */
import type {
  DashboardWindow,
  KpiDelta,
  ViewsByPlatformPoint,
  CadencePoint,
  CreatorsHealthData,
  ContentData,
} from "@/lib/community/dashboard-types";

/**
 * Hero KPIs for one brand-sponsored campaign: cohort headcount + all-time
 * de-duped videos and total-reach views (each with a 30d-vs-prior-30d delta),
 * plus the VIEWER's OWN earnings on this campaign — the single money field in
 * the whole payload, computed from the viewer's posts only.
 */
export interface CampaignAnalyticsHero {
  /** Distinct creators currently on this campaign (the cohort headcount). */
  totalCreators: number;
  /** De-duped video count across the cohort, THIS campaign only. */
  totalVideos: number;
  /** Total cross-platform reach across the cohort, THIS campaign only. */
  totalViews: number;
  /**
   * The VIEWER's OWN accrued earnings on THIS campaign (current campaign rate,
   * override-first, de-duped per UnifiedVideo — same basis as the dashboard /
   * finances pages). NEVER a peer's money: the aggregation reads pay data for
   * the viewer's accounts only.
   */
  viewerEarnings: number;
  deltas: {
    videos: KpiDelta;
    views: KpiDelta;
  };
}

/**
 * MONEY-FREE trend bundle for one campaign: views-by-platform and posting
 * cadence over the requested window. The community member view's new-members
 * series is INTENTIONALLY ABSENT (a campaign cohort has no membership-growth
 * lane), and there is no earnings series BY DESIGN.
 */
export interface CampaignAnalyticsTrends {
  window: DashboardWindow;
  viewsByPlatform: ViewsByPlatformPoint[];
  cadence: CadencePoint[];
}

/**
 * The full analytics bundle for one brand-sponsored campaign. `creators`
 * (roster health) and `content` (top videos / platform donut / histogram)
 * reuse the community dashboard's already-money-free shapes verbatim —
 * `content.topVideos` additionally carries NO `creatorEmail` key.
 */
export interface CampaignAnalyticsData {
  window: DashboardWindow;
  hero: CampaignAnalyticsHero;
  trends: CampaignAnalyticsTrends;
  creators: CreatorsHealthData;
  content: ContentData;
}

/**
 * Response of `GET /api/campaigns/[id]/analytics`.
 *
 * `eligible === false` means there are no campaign analytics to show — an own /
 * creator-only / community campaign (peer analytics exist only for
 * brand-sponsored campaigns). Always 200 (additive UI — the section just
 * doesn't render).
 *
 * SOLO COHORT: unlike the peer leaderboard (which needs ≥2 creators to have
 * anyone to compare against), analytics stay eligible at ANY cohort size — a
 * solo creator still sees their own reach/cadence/content on this campaign,
 * and the peer surfaces simply show "just you so far".
 */
export interface CampaignAnalyticsResponse {
  /** True for any brand-sponsored campaign the caller participates in. */
  eligible: boolean;
  /** Distinct creator count on this campaign (0 when not eligible). */
  totalCreators: number;
  /** The analytics bundle; null when not eligible. */
  analytics: CampaignAnalyticsData | null;
}
