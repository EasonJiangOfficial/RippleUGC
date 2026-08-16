"use client";

/**
 * Tabs for the member-facing community view: Course (video lessons, with the
 * library resources attached to each lesson), Roadmap (the checklist),
 * Opportunities, Resources (the shared library, browse and open only),
 * To-Dos and Weekly Goals. Course/Roadmap render their own empty
 * states when the community hasn't published them.
 *
 * NO COMMUNITY STATS (owner, 2026-08-14: "student view can we remove where they
 * can see all community stats"). The "Members" tab — the community-wide
 * leaderboard, the hero KPI row, the trend/platform charts and the viewer's own
 * standing — is GONE from the member shell. This is the one tab that never had
 * a visibility gate, which is exactly why an owner could not turn it off from
 * Settings. Leaders and managers are untouched: their community stats live on
 * /community/dashboard and /community/leaderboard, neither of which renders
 * through this component.
 *
 * To-Dos and Weekly Goals are governed by the ORG-WIDE master toggle
 * `User.todosAndWeeklyGoalsEnabled` (Settings → Features), which defaults ON —
 * see `visibleTabs` below.
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { GraduationCap, Map as MapIcon, ListChecks, Target, Handshake, FolderOpen } from "lucide-react";
import { MemberCourseView } from "./MemberCourseView";
import { MemberRoadmapView } from "./MemberRoadmapView";
import { MemberOpportunitiesView } from "./MemberOpportunitiesView";
import { MemberResourcesView } from "./MemberResourcesView";
import { MemberTodoView } from "./MemberTodoView";
import { MemberWeeklyGoalsView } from "./MemberWeeklyGoalsView";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { isTodosAndWeeklyGoalsTabHidden } from "@/lib/org/todos-weekly-goals";

// The Opportunities tab is only present when the community's opportunitiesEnabled
// flag is on (SSR-validated in the parent page). It is inserted between Roadmap
// and To-Dos when enabled. The Roadmap tab is only present when the org-level
// Roadmap MASTER toggle (User.roadmapEnabled) is on. To-Dos + Weekly Goals are
// present unless the org switched off their own MASTER toggle
// (User.todosAndWeeklyGoalsEnabled, see visibleTabs below); every other tab is
// always present.
type Tab = "course" | "roadmap" | "opportunities" | "resources" | "todos" | "weekly-goals";
const ALL_TABS: readonly TabItem<Tab>[] = [
  { id: "course", label: "Course", icon: GraduationCap },
  { id: "roadmap", label: "Roadmap", icon: MapIcon },
  { id: "opportunities", label: "Opportunities", icon: Handshake },
  { id: "resources", label: "Resources", icon: FolderOpen },
  { id: "todos", label: "To-Dos", icon: ListChecks },
  { id: "weekly-goals", label: "Weekly Goals", icon: Target },
];

/**
 * The tabs actually rendered, in ONE place — the tab bar and the deep-link
 * fallback below both read it, so an invisible tab can never be reachable by
 * one path and not the other.
 *
 * Four independent gates, all "drop the entry entirely" (never "render it
 * disabled"), which is what makes an unavailable `?tab=` deep-link fall back to
 * the FIRST visible tab with no special case:
 *  - Opportunities → the org's opportunitiesEnabled master toggle.
 *  - Roadmap → the org's roadmapEnabled master toggle.
 *  - Course → the org's per-block member-visibility list (owner, 2026-08-08:
 *    "allow managers to turn off or on what blocks students see"), resolved SSR
 *    from `User.hiddenMemberBlocks` through the ONE shared list in
 *    lib/org/member-blocks.ts. Roadmap and Opportunities are deliberately NOT
 *    in that list — they already have a dedicated MASTER toggle and must not be
 *    double-gated, the same call hideable-nav-items.ts makes for the same keys.
 *  - To-Dos / Weekly Goals → the org's OWN master toggle
 *    (User.todosAndWeeklyGoalsEnabled, Settings → Features), resolved SSR by
 *    the parent page and shared — through the ONE predicate in
 *    lib/org/todos-weekly-goals.ts — with the member sidebar
 *    (CreatorProgramNav) and the leader member-ops card, so the two lenses can
 *    never disagree about whether those surfaces exist. Defaults ON. Dropping
 *    the tab is only the visible half: every ORG-ASSIGNED to-do/weekly-goal is
 *    also withheld from the member payloads and every leader route 404s, so
 *    this is not a CSS hide. (This REPLACES the temporary hardcoded hide of
 *    2026-08-08; nothing was ever deleted, which is why switching the setting
 *    back on restores the panes still mounted below.)
 */
function visibleTabs(
  opportunitiesEnabled: boolean,
  roadmapEnabled: boolean,
  courseEnabled: boolean,
  todosAndWeeklyGoalsEnabled: boolean,
) {
  return ALL_TABS.filter((t) => {
    if (isTodosAndWeeklyGoalsTabHidden(t.id, todosAndWeeklyGoalsEnabled)) {
      return false;
    }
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
   *  `?tab=opportunities` deep-link is treated as unrecognized (resets to the
   *  first visible tab). Defaults false (fail closed). */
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
   *  to the first visible tab, the same path a disabled Opportunities deep-link
   *  takes.
   *  This is the visible half of a MASTER-kind block: every member-facing course
   *  route also 404s, so nothing here is a CSS hide. Defaults true (fail open,
   *  matching roadmapEnabled) so existing callers/tests keep today's behavior. */
  courseEnabled?: boolean;
  /** Org-level To-Dos + Weekly Goals MASTER toggle (Settings → Features,
   *  User.todosAndWeeklyGoalsEnabled). When false BOTH tabs are dropped
   *  entirely and `?tab=todos` / `?tab=weekly-goals` fall back to the first
   *  visible tab, the same path a disabled Opportunities deep-link takes. ONE flag
   *  for both features on purpose — see lib/org/todos-weekly-goals.ts. Defaults
   *  true (fail open, matching roadmapEnabled): never flash-hide, and existing
   *  callers/tests that don't pass it keep the enabled behaviour the owner
   *  asked to be the default. */
  todosAndWeeklyGoalsEnabled?: boolean;
}

export function CommunityMemberTabs({
  communityId,
  opportunitiesEnabled = false,
  roadmapEnabled = true,
  courseEnabled = true,
  todosAndWeeklyGoalsEnabled = true,
}: CommunityMemberTabsProps) {
  // Every gate lives in `visibleTabs` (opportunities flag · roadmap master
  // toggle · course block · the To-Dos/Weekly-Goals master toggle) and each one
  // DROPS the entry rather than disabling it. That also makes the deep-link
  // fallback below "just work": an unavailable tab id no longer matches any
  // entry in `tabs`, so it falls back to the first visible tab like any other
  // unrecognized tab id — no separate disabled-tab special case needed.
  const tabs = visibleTabs(
    opportunitiesEnabled,
    roadmapEnabled,
    courseEnabled,
    todosAndWeeklyGoalsEnabled,
  );

  // Deep-linkable: `?tab=roadmap` opens that tab (e.g. the dashboard "View full
  // roadmap" link). Falls back to the FIRST VISIBLE tab for anything
  // unrecognized — including `?tab=opportunities` when the feature is OFF,
  // `?tab=roadmap` when the org's Roadmap MASTER toggle is off, `?tab=todos` /
  // `?tab=weekly-goals` when the org's To-Dos + Weekly Goals MASTER toggle is
  // off, and the retired `?tab=members` (none of them are in `tabs`).
  const requested = useSearchParams().get("tab");
  const isVisibleTab = (id: string | null): id is Tab =>
    tabs.some((t) => t.id === id);
  const initialTab: Tab | null = isVisibleTab(requested)
    ? requested
    : (tabs[0]?.id ?? null);
  const [tab, setTab] = useState<Tab | null>(initialTab);
  // Stay in sync when the query param changes after mount (e.g. a roadmap
  // LESSON row deep-links to `?tab=course&lesson=<id>` via router.push). A tab
  // that isn't visible is never honored — the SAME `visibleTabs` list the tab
  // bar renders from, so the two can't drift.
  useEffect(() => {
    const visible =
      !!requested &&
      visibleTabs(
        opportunitiesEnabled,
        roadmapEnabled,
        courseEnabled,
        todosAndWeeklyGoalsEnabled,
      ).some((t) => t.id === requested);
    if (visible) {
      setTab(requested as Tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    requested,
    opportunitiesEnabled,
    roadmapEnabled,
    courseEnabled,
    todosAndWeeklyGoalsEnabled,
  ]);

  return (
    <div>
      {/* Every tab can be switched off, so an org with all of them disabled
          would otherwise render a bare tab bar over nothing — `tab` is only
          `null` in that exact case (see `initialTab` above), so gating the
          bar on it rather than rendering an empty `<Tabs>` keeps `value`
          non-nullable, matching the shared primitive's contract. */}
      {tab !== null ? (
        <Tabs
          items={tabs}
          value={tab}
          onChange={setTab}
          label="Community sections"
          className="mb-6"
        />
      ) : (
        <p className="text-sm text-themed-muted">
          Nothing has been shared with members yet.
        </p>
      )}
      {/* `tab` can never BE "course" while the block is off (it is not in
          `tabs`, and a deep-link to it resets to the first visible tab) — the `courseEnabled`
          conjunct is defense in depth, matching the Opportunities pane. */}
      {tab === "course" && courseEnabled && (
        <MemberCourseView communityId={communityId} />
      )}
      {tab === "roadmap" && <MemberRoadmapView communityId={communityId} />}
      {tab === "opportunities" && opportunitiesEnabled && (
        <MemberOpportunitiesView communityId={communityId} />
      )}
      {tab === "resources" && (
        <MemberResourcesView communityId={communityId} />
      )}
      {/* `tab` can never BE "todos"/"weekly-goals" while the org's master
          toggle is off (they are not in `visibleTabs`, and a deep-link to them
          resets to the first visible tab) — the `todosAndWeeklyGoalsEnabled` conjunct is
          defense in depth, matching the Course and Opportunities panes. The
          member payload behind these panes is withheld server-side for a
          disabled org as well, so neither one can render another org's rows. */}
      {tab === "todos" && todosAndWeeklyGoalsEnabled && (
        <MemberTodoView communityId={communityId} />
      )}
      {tab === "weekly-goals" && todosAndWeeklyGoalsEnabled && (
        <MemberWeeklyGoalsView communityId={communityId} />
      )}
    </div>
  );
}
