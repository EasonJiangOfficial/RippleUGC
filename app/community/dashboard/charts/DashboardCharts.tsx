"use client";

/**
 * Lazy-loaded chart barrel for the community-leader dashboard. Composes the four
 * recharts-heavy visual sections (Trends · Creators · Campaigns · Content). The
 * page `dynamic({ ssr: false })`-imports THIS module so recharts stays out of
 * the server bundle and the initial paint (header + hero KPIs + members table
 * render immediately while the charts hydrate).
 *
 * The hero KPI row renders eagerly in the page (it's lightweight, no recharts),
 * so it is intentionally NOT included here.
 *
 * Client-safe: every import is browser-safe — types from
 * `@/lib/community/dashboard-types`, never the `@/lib/community` barrel.
 */
import type {
  TrendsData,
  CreatorsHealthData,
  CampaignsData,
  ContentData,
  DashboardWindow,
} from "@/lib/community/dashboard-types";
import { TrendsSection } from "./TrendsSection";
import { CreatorsSection } from "./CreatorsSection";
import { CampaignsSection } from "./CampaignsSection";
import type { DashboardVariant } from "./CampaignsSection";
import { ContentSection } from "./ContentSection";
import type { FetchTopVideos } from "./ContentSection";
import { WindowToggle } from "./chart-kit";

interface DashboardChartsProps {
  trends: TrendsData;
  creators: CreatorsHealthData;
  campaigns: CampaignsData;
  content: ContentData;
  /** Selected trend window (scopes the Trends band only). */
  window: DashboardWindow;
  /** Change the trend window — triggers a refetch in the parent page. */
  onWindowChange: (w: DashboardWindow) => void;
  /** A refetch is in flight (dims the toggle so rapid double-clicks no-op). */
  isRefreshing?: boolean;
  /**
   * Dashboard variant. Defaults to `"community"` (the existing behavior — every
   * community consumer is unaffected). `"brand"` reframes the Campaigns band to a
   * single campaign and adds the videos-per-platform tile in Content.
   */
  variant?: DashboardVariant;
  /**
   * BRAND-only: the Top-Videos page fetcher. When supplied, the Content band's
   * Top-Videos card gains the Day/Week/Month/Custom range tabs + "Show more"
   * pagination (wired to `/api/brand/top-videos`). Omitted for community → the
   * static top-N grid renders, unchanged.
   */
  onFetchTopVideos?: FetchTopVideos;
}

export default function DashboardCharts({
  trends,
  creators,
  campaigns,
  content,
  window,
  onWindowChange,
  isRefreshing,
  variant = "community",
  onFetchTopVideos,
}: DashboardChartsProps) {
  return (
    <div className="space-y-10">
      <TrendsSection
        trends={trends}
        // A brand tracks its CREATORS, not its own spend curve — drop the
        // "Earnings over time" card on the brand variant (owner request).
        hideEarnings={variant === "brand"}
        windowControl={
          <WindowToggle
            value={window}
            onChange={onWindowChange}
            disabled={isRefreshing}
          />
        }
      />
      <CreatorsSection creators={creators} />
      <CampaignsSection campaigns={campaigns} variant={variant} />
      <ContentSection
        content={content}
        variant={variant}
        onFetchTopVideos={onFetchTopVideos}
      />
    </div>
  );
}
