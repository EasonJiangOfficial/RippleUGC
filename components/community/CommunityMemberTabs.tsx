"use client";

/**
 * Tabs for the member-facing community view: Members (the community roster +
 * the viewer's OWN standing), Course (video lessons), and Roadmap (the
 * checklist). Course/Roadmap render their own empty states when the community
 * hasn't published them.
 *
 * To-Dos and Weekly Goals are currently HIDDEN by the temporary owner switch in
 * `lib/community/hidden-tabs.ts` (2026-08-08) — see `visibleTabs` below.
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Users, GraduationCap, Map as MapIcon, ListChecks, Target, Handshake } from "lucide-react";
import { MemberLeaderboardClient } from "@/app/community-view/[communityId]/MemberLeaderboardClient";
import { MemberCourseView } from "./MemberCourseView";
import { MemberRoadmapView } from "./MemberRoadmapView";
import { MemberOpportunitiesView } from "./MemberOpportunitiesView";
import { MemberTodoView } from "./MemberTodoView";
import { MemberWeeklyGoalsView } from "./MemberWeeklyGoalsView";
import { isTemporarilyHiddenTab } from "@/lib/community/hidden-tabs";

// The Opportunities tab is only present when the community's opportunitiesEnabled
// flag is on (SSR-validated in the parent page). It is inserted between Roadmap
// and To-Dos when enabled. The Roadmap tab is only present when the org-level
// Roadmap MASTER toggle (User.roadmapEnabled) is on. To-Dos + Weekly Goals are
// currently withheld by the temporary owner hide (see visibleTabs below); every
// other tab is always present.
type Tab = "members" | "course" | "roadmap" | "opportunities" | "todos" | "weekly-goals";
const ALL_TABS: { id: Tab; label: string; Icon: typeof Users }[] = [
  { id: "members", label: "Members", Icon: Users },
  { id: "course", label: "Course", Icon: GraduationCap },
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "opportunities", label: "Opportunities", Icon: Handshake },
  { id: "todos", label: "To-Dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly Goals", Icon: Target },
];

/**
 * The tabs actually rendered, in ONE place — the tab bar and the deep-link
 * fallback below both read it, so an invisible tab can never be reachable by
 * one path and not the other.
 *
 * Four independent gates, all "drop the entry entirely" (never "render it
 * disabled"), which is what makes an unavailable `?tab=` deep-link fall back to
 * Members with no special case:
 *  - Opportunities → the org's opportunitiesEnabled master toggle.
 *  - Roadmap → the org's roadmapEnabled master toggle.
 *  - Course → the org's per-block member-visibility list (owner, 2026-08-08:
 *    "allow managers to turn off or on what blocks students see"), resolved SSR
 *    from `User.hiddenMemberBlocks` through the ONE shared list in
 *    lib/org/member-blocks.ts. Roadmap and Opportunities are deliberately NOT
 *    in that list — they already have a dedicated MASTER toggle and must not be
 *    double-gated, the same call hideable-nav-items.ts makes for the same keys.
 *  - To-Dos / Weekly Goals → TEMPORARY owner-requested hide (2026-08-08), the
 *    ONE switch in lib/community/hidden-tabs.ts shared with the member sidebar
 *    (CreatorProgramNav) and the leader member-ops card. Nothing is deleted:
 *    MemberTodoView / MemberWeeklyGoalsView and their APIs still exist and are
 *    still mounted below, so flipping that constant brings the tabs straight
 *    back.
 */
function visibleTabs(
  opportunitiesEnabled: boolean,
  roadmapEnabled: boolean,
  courseEnabled: boolean,
) {
  return ALL_TABS.filter((t) => {
    if (isTemporarilyHiddenTab(t.id)) return false;
    if (t.id === "opportunities") return opportunitiesEnabled;
    if (t.id === "roadmap") return roadmapEnabled;
    if (t.id === "course") return courseEnabled;
    return true;
  });
}

interface CommunityMemberTabsProps {
  communityId: string;
  /** Org-level Opportunities flag (SSR-validated by the parent page). When
   *  false, the Opportunities tab is dropped entirely, and a disabled
   *  `?tab=opportunities` deep-link is treated as unrecognized (resets to
   *  Members). Defaults false (fail closed). */
  opportunitiesEnabled?: boolean;
  /** Org-level Roadmap MASTER toggle (Settings → Features,
   *  User.roadmapEnabled). When false, the Roadmap tab is dropped entirely —
   *  a member of a community whose leader disabled Roadmap must not see a
   *  tab that only opens a disabled/empty state. Defaults true (fail open,
   *  matching the Sidebar's nav-flag convention) so existing callers/tests
   *  that don't pass it keep the current behavior. */
  roadmapEnabled?: boolean;
  /** Member-view BLOCK toggle for the Course tab (owner, 2026-08-08 — "allow
   *  managers to turn off or on what blocks students see"; resolved SSR by the
   *  parent page from `User.hiddenMemberBlocks`, see lib/org/member-blocks.ts).
   *  When false the Course tab is dropped entirely and `?tab=course` falls back
   *  to Members through the same path a disabled Opportunities deep-link takes.
   *  This is the visible half of a MASTER-kind block: every member-facing course
   *  route also 404s, so nothing here is a CSS hide. Defaults true (fail open,
   *  matching roadmapEnabled) so existing callers/tests keep today's behavior. */
  courseEnabled?: boolean;
}

export function CommunityMemberTabs({
  communityId,
  opportunitiesEnabled = false,
  roadmapEnabled = true,
  courseEnabled = true,
}: CommunityMemberTabsProps) {
  // Every gate lives in `visibleTabs` (opportunities flag · roadmap master
  // toggle · the temporary To-Dos/Weekly-Goals owner hide) and each one DROPS
  // the entry rather than disabling it. That also makes the deep-link fallback
  // below "just work": an unavailable tab id no longer matches any entry in
  // `tabs`, so it falls back to Members like any other unrecognized tab id —
  // no separate disabled-tab special case needed.
  const tabs = visibleTabs(opportunitiesEnabled, roadmapEnabled, courseEnabled);

  // Deep-linkable: `?tab=roadmap` opens that tab (e.g. the dashboard "View full
  // roadmap" link). Falls back to Members for anything unrecognized — including
  // `?tab=opportunities` when the feature is OFF, `?tab=roadmap` when the org's
  // Roadmap MASTER toggle is off, and `?tab=todos` / `?tab=weekly-goals` while
  // the temporary owner hide is on (none of them are in `tabs`).
  const requested = useSearchParams().get("tab");
  const isVisibleTab = (id: string | null): id is Tab =>
    tabs.some((t) => t.id === id);
  const initialTab: Tab = isVisibleTab(requested) ? requested : "members";
  const [tab, setTab] = useState<Tab>(initialTab);
  // Stay in sync when the query param changes after mount (e.g. a roadmap
  // LESSON row deep-links to `?tab=course&lesson=<id>` via router.push). A tab
  // that isn't visible is never honored — the SAME `visibleTabs` list the tab
  // bar renders from, so the two can't drift.
  useEffect(() => {
    const visible =
      !!requested &&
      visibleTabs(opportunitiesEnabled, roadmapEnabled, courseEnabled).some(
        (t) => t.id === requested,
      );
    if (visible) {
      setTab(requested as Tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested, opportunitiesEnabled, roadmapEnabled, courseEnabled]);

  return (
    <div>
      <nav className="mb-6 flex gap-1 border-b border-themed overflow-x-auto whitespace-nowrap">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
              tab === id
                ? "border-[var(--color-primary)] text-themed"
                : "border-transparent text-themed-muted hover:text-themed"
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </nav>

      {tab === "members" && <MemberLeaderboardClient communityId={communityId} />}
      {/* `tab` can never BE "course" while the block is off (it is not in
          `tabs`, and a deep-link to it resets to Members) — the `courseEnabled`
          conjunct is defense in depth, matching the Opportunities pane. */}
      {tab === "course" && courseEnabled && (
        <MemberCourseView communityId={communityId} />
      )}
      {tab === "roadmap" && <MemberRoadmapView communityId={communityId} />}
      {tab === "opportunities" && opportunitiesEnabled && (
        <MemberOpportunitiesView communityId={communityId} />
      )}
      {/* Still mounted, deliberately: while the temporary owner hide is on
          `tab` can never BE "todos"/"weekly-goals" (they are not in
          `visibleTabs`, and a deep-link to them resets to Members), so these
          panes simply never render — and flipping the one constant in
          lib/community/hidden-tabs.ts brings them straight back. */}
      {tab === "todos" && <MemberTodoView communityId={communityId} />}
      {tab === "weekly-goals" && <MemberWeeklyGoalsView communityId={communityId} />}
    </div>
  );
}
