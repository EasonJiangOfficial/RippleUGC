"use client";

/**
 * Lazy-loaded MONEY-FREE chart barrel for the CREATOR-FACING per-campaign
 * analytics section. Composes the recharts-heavy visual bands a campaign
 * participant may see about their cohort — Trends · Creators · Content — all
 * scoped to THIS campaign by the API.
 *
 * REUSES the community member-view chart components verbatim:
 *  - `MemberTrendsSection` (money-free trends) — the campaign bundle simply has
 *    no `newMembers` series, so the membership-growth chart self-omits and the
 *    cadence chart goes full-width.
 *  - `CreatorsSection` + `ContentSection` — the leader dashboard's ALREADY
 *    money-free sections (views/likes/comments only — no pay), and the content
 *    rows on this surface additionally carry NO `creatorEmail` key.
 *
 * `CampaignAnalyticsSection` `dynamic({ ssr: false })`-imports THIS module so
 * recharts stays out of the initial paint — the section header + hero KPI row
 * render immediately while the charts hydrate.
 *
 * Client-safe: every import is browser-safe — pure types from
 * `@/lib/campaigns/creator-analytics/types` + `@/lib/community/dashboard-types`,
 * never a server barrel.
 */
import type { CampaignAnalyticsTrends } from "@/lib/campaigns/creator-analytics/types";
import type {
  CreatorsHealthData,
  ContentData,
  DashboardWindow,
} from "@/lib/community/dashboard-types";
import { CreatorsSection } from "@/app/community/dashboard/charts/CreatorsSection";
import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import { WindowToggle } from "@/app/community/dashboard/charts/chart-kit";
import { MemberTrendsSection } from "@/app/community-view/[communityId]/charts/MemberTrendsSection";

interface CampaignAnalyticsChartsProps {
  trends: CampaignAnalyticsTrends;
  creators: CreatorsHealthData;
  content: ContentData;
  /** Selected trend window (scopes the Trends band only). */
  window: DashboardWindow;
  /** Change the trend window — triggers a refetch in the parent section. */
  onWindowChange: (w: DashboardWindow) => void;
  /** A refetch is in flight (dims the toggle so rapid double-clicks no-op). */
  isRefreshing?: boolean;
}

export default function CampaignAnalyticsCharts({
  trends,
  creators,
  content,
  window,
  onWindowChange,
  isRefreshing,
}: CampaignAnalyticsChartsProps) {
  return (
    <div className="space-y-10">
      <MemberTrendsSection
        trends={trends}
        title="Reach over time"
        windowControl={
          <WindowToggle
            value={window}
            onChange={onWindowChange}
            disabled={isRefreshing}
          />
        }
      />
      <CreatorsSection creators={creators} />
      <ContentSection content={content} />
    </div>
  );
}
