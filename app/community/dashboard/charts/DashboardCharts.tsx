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
import { WindowToggle } from "./chart-kit";

interface DashboardChartsProps {
  trends: TrendsData;
  creators: CreatorsHealthData;
  /**
   * Brand-only. The community payload no longer ships a `campaigns` bundle
   * (see `lib/dashboard/org-dashboard.ts`) — the Campaigns band below only
   * ever renders for `variant === "brand"`, so `undefined` is the expected
   * community value.
   */
  campaigns?: CampaignsData;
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
  /** Org-hidden cards. `"trends"` drops the band; children reflow the pair-rows. */
  hiddenCards?: ReadonlySet<string> | readonly string[];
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
  hiddenCards,
}: DashboardChartsProps) {
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  return (
    <div className="space-y-10">
      {!hidden.has("trends") && (
      <TrendsSection
        trends={trends}
        // A brand tracks its CREATORS, not its own spend curve — drop the
        // "Earnings over time" card on the brand variant (owner request).
        // Community keeps it (member earnings ARE the coaching story there).
        hideEarnings={variant === "brand"}
        // The cadence card's Calendar view is the month-grid history browser
        // on BOTH variants (owner: the calendar UI change "should've been
        // changed on the community side as well"); the variant picks which
        // posting-calendar endpoint it fetches.
        variant={variant}
        // The "Engagement rate" over-time card renders on BOTH leader
        // dashboards (brand first; community gained it in the parity pass).
        showEngagementRate
        hiddenCards={hidden}
        windowControl={
          <WindowToggle
            value={window}
            onChange={onWindowChange}
            disabled={isRefreshing}
          />
        }
      />
      )}
      {!hidden.has("roster") && (
        <CreatorsSection creators={creators} hiddenCards={hidden} />
      )}
      {/* Campaigns band — BRAND ONLY. The community "Program performance" /
          "Campaign performance — Views per campaign across all members
          (top 8)" band was REMOVED on owner request 2026-07-17: a community
          creator is linked to MULTIPLE campaigns, not just one, so ranking
          "campaigns" this way doesn't fit the community lens. The brand
          variant's single-campaign band (`BrandCampaignSection`, "Your
          campaign") is untouched — it's a different framing entirely. */}
      {variant === "brand" && campaigns && (
        <CampaignsSection campaigns={campaigns} variant={variant} />
      )}
      {!hidden.has("content") && (
      <ContentSection
        content={content}
        variant={variant}
        // BOTH leader dashboards render the interactive Top-Videos card
        // full-width further down the page, so the Content band shows only
        // the platform mix (views donut · videos donut · distribution). The
        // member-facing view uses ContentSection directly (no flag) and keeps
        // its static top-videos grid.
        platformMixOnly
        hiddenCards={hidden}
      />
      )}
    </div>
  );
}
