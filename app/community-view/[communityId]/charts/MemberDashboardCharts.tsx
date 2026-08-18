"use client";

/**
 * Lazy-loaded MONEY-FREE, PEER-FREE chart barrel for the CREATOR-FACING member
 * view. The money-stripped twin of the leader dashboard's `DashboardCharts`: it
 * composes the recharts-heavy visual bands the member is allowed to see —
 * Trends · Platform mix — and OMITS the leader's Campaigns band entirely (every
 * campaign visual is earnings/spend-bearing, so it has no money-free
 * counterpart).
 *
 * PEER-ANALYTICS PRIVACY (owner, 2026-08-08: "remove them being able to see the
 * other members analytics"): the `CreatorsSection` band is gone from this
 * barrel — all four of its visuals (active/dormant, engagement, momentum,
 * avg-views) rank NAMED peers — and `ContentSection` is mounted in
 * `platformMixOnly` mode, which drops the top-videos grid (each card carries the
 * posting member's name). Neither is a CSS hide: the server no longer builds or
 * sends that data at all (`MemberDashboardData` has no `creators` field and its
 * `content` is `Omit<ContentData, "topVideos">`), so this module has nothing to
 * render even if a band were re-added by mistake — it would not type-check.
 *
 * The member-view page `dynamic({ ssr: false })`-imports THIS module so recharts
 * stays out of the server bundle and the initial paint (header + hero KPIs +
 * roster) renders immediately while the charts hydrate. The hero KPI row renders
 * eagerly in the page (lightweight, recharts-free).
 *
 * `ContentSection` is the leader dashboard's ALREADY money-free section, reused
 * (it reads only views/likes/comments — no pay). `MemberTrendsSection` is the
 * money-free trends variant.
 *
 * Client-safe: every import is browser-safe — types from
 * `@/lib/community/member-view/dashboard-types` + `@/lib/community/dashboard-types`,
 * never the `@/lib/community` server barrel.
 */
import type {
  MemberContentData,
  MemberTrendsData,
} from "@/lib/community/member-view/dashboard-types";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import { WindowToggle } from "@/app/community/dashboard/charts/chart-kit";
import { MemberTrendsSection } from "./MemberTrendsSection";

interface MemberDashboardChartsProps {
  /** The trends band, or undefined when the org hid the "trends" block — the
   *  server never built it, so there is nothing to render (not a CSS hide). */
  trends?: MemberTrendsData;
  /** The platform-mix band, or undefined when the org hid the "content" block. */
  content?: MemberContentData;
  /** Selected trend window (scopes the Trends band only). */
  window: DashboardWindow;
  /** Change the trend window — triggers a refetch in the parent page. */
  onWindowChange: (w: DashboardWindow) => void;
  /** A refetch is in flight (dims the toggle so rapid double-clicks no-op). */
  isRefreshing?: boolean;
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

export default function MemberDashboardCharts({
  trends,
  content,
  window,
  onWindowChange,
  isRefreshing,
  hiddenCards,
}: MemberDashboardChartsProps) {
  return (
    <div className="space-y-10">
      {/* PER-BLOCK VISIBILITY (owner, 2026-08-08). Each band renders only when
          the server actually SENT it. This is the matching UI, never the
          security boundary: a hidden block's data was never aggregated and is
          absent from the payload, so there is no hidden node to reveal in
          devtools. See lib/org/member-blocks.ts. */}
      {trends && (
        <MemberTrendsSection
          trends={trends}
          hiddenCards={hiddenCards}
          windowControl={
            <WindowToggle
              value={window}
              onChange={onWindowChange}
              disabled={isRefreshing}
            />
          }
        />
      )}
      {/* `platformMixOnly` drops the top-videos grid (peer-named cards) and
          renders the platform donuts + view histogram, all community-wide
          aggregates. `topVideos: []` only satisfies the shared leader prop type
          — the member payload has no such field, and in this mode the grid is
          not rendered at all. */}
      {content && (
        <ContentSection
          content={{ ...content, topVideos: [] }}
          platformMixOnly
          hiddenCards={hiddenCards}
        />
      )}
    </div>
  );
}
