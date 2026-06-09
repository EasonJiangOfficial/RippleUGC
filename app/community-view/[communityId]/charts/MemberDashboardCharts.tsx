"use client";

/**
 * Lazy-loaded MONEY-FREE chart barrel for the CREATOR-FACING member view. The
 * money-stripped twin of the leader dashboard's `DashboardCharts`: it composes
 * the recharts-heavy visual bands the member is allowed to see —
 * Trends · Creators · Content — and OMITS the leader's Campaigns band entirely
 * (every campaign visual is earnings/spend-bearing, so it has no money-free
 * counterpart).
 *
 * The member-view page `dynamic({ ssr: false })`-imports THIS module so recharts
 * stays out of the server bundle and the initial paint (header + hero KPIs +
 * leaderboard) renders immediately while the charts hydrate. The hero KPI row
 * renders eagerly in the page (lightweight, recharts-free).
 *
 * `CreatorsSection` + `ContentSection` are the leader dashboard's ALREADY
 * money-free sections, reused VERBATIM (they read only views/likes/comments —
 * no pay). `MemberTrendsSection` is the money-free trends variant.
 *
 * Client-safe: every import is browser-safe — types from
 * `@/lib/community/member-view/dashboard-types` + `@/lib/community/dashboard-types`,
 * never the `@/lib/community` server barrel.
 */
import type { MemberTrendsData } from "@/lib/community/member-view/dashboard-types";
import type {
  CreatorsHealthData,
  ContentData,
  DashboardWindow,
} from "@/lib/community/dashboard-types";
import { CreatorsSection } from "@/app/community/dashboard/charts/CreatorsSection";
import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import { WindowToggle } from "@/app/community/dashboard/charts/chart-kit";
import { MemberTrendsSection } from "./MemberTrendsSection";

interface MemberDashboardChartsProps {
  trends: MemberTrendsData;
  creators: CreatorsHealthData;
  content: ContentData;
  /** Selected trend window (scopes the Trends band only). */
  window: DashboardWindow;
  /** Change the trend window — triggers a refetch in the parent page. */
  onWindowChange: (w: DashboardWindow) => void;
  /** A refetch is in flight (dims the toggle so rapid double-clicks no-op). */
  isRefreshing?: boolean;
}

export default function MemberDashboardCharts({
  trends,
  creators,
  content,
  window,
  onWindowChange,
  isRefreshing,
}: MemberDashboardChartsProps) {
  return (
    <div className="space-y-10">
      <MemberTrendsSection
        trends={trends}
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
