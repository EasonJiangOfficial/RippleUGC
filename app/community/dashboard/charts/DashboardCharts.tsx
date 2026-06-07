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
} from "@/lib/community/dashboard-types";
import { TrendsSection } from "./TrendsSection";
import { CreatorsSection } from "./CreatorsSection";
import { CampaignsSection } from "./CampaignsSection";
import { ContentSection } from "./ContentSection";

interface DashboardChartsProps {
  trends: TrendsData;
  creators: CreatorsHealthData;
  campaigns: CampaignsData;
  content: ContentData;
}

export default function DashboardCharts({
  trends,
  creators,
  campaigns,
  content,
}: DashboardChartsProps) {
  return (
    <div className="space-y-10">
      <TrendsSection trends={trends} />
      <CreatorsSection creators={creators} />
      <CampaignsSection campaigns={campaigns} />
      <ContentSection content={content} />
    </div>
  );
}
