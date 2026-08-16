"use client";

/**
 * Tabs for the member-facing community view. Students see exactly the
 * allowlist in lib/community/student-nav.ts: Course, Opportunities,
 * Resources. Members / community stats / creator cards / rankings never
 * render here. Roadmap, To-Dos and Weekly Goals stay on the leader
 * member-ops card — they are not student tabs.
 *
 * Opportunities is present only when the org's opportunitiesEnabled flag
 * is on (SSR-validated in the parent page). Course is present unless the
 * Course member block is off. Resources is always present (GET-only).
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FolderOpen, GraduationCap, Handshake } from "lucide-react";
import { MemberCourseView } from "./MemberCourseView";
import { MemberOpportunitiesView } from "./MemberOpportunitiesView";
import { MemberResourcesView } from "./MemberResourcesView";
import { isTodosAndWeeklyGoalsTabHidden } from "@/lib/org/todos-weekly-goals";
import {
  isStudentNavTab,
  type StudentNavTabId,
} from "@/lib/community/student-nav";

type Tab = StudentNavTabId;
const ALL_TABS: { id: Tab; label: string; Icon: typeof GraduationCap }[] = [
  { id: "course", label: "Course", Icon: GraduationCap },
  { id: "opportunities", label: "Opportunities", Icon: Handshake },
  { id: "resources", label: "Resources", Icon: FolderOpen },
];

/**
 * The tabs actually rendered, in ONE place — the tab bar and the deep-link
 * fallback below both read it, so an invisible tab can never be reachable by
 * one path and not the other.
 *
 * The student allowlist (lib/community/student-nav.ts) is the first gate.
 * Opportunities and Course still honour their org flags. Resources is always
 * on. The todos/weekly-goals predicate stays so a future id re-added to
 * ALL_TABS cannot skip the org master toggle.
 */
function visibleTabs(
  opportunitiesEnabled: boolean,
  courseEnabled: boolean,
  todosAndWeeklyGoalsEnabled: boolean,
) {
  return ALL_TABS.filter((t) => {
    if (!isStudentNavTab(t.id)) return false;
    if (isTodosAndWeeklyGoalsTabHidden(t.id, todosAndWeeklyGoalsEnabled)) {
      return false;
    }
    if (t.id === "opportunities") return opportunitiesEnabled;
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
  roadmapEnabled: _roadmapEnabled = true,
  courseEnabled = true,
  todosAndWeeklyGoalsEnabled = true,
}: CommunityMemberTabsProps) {
  // Keep the unused leader-only props on the public API so the SSR page
  // can keep passing them. They no longer gate student tabs.
  void _roadmapEnabled;

  const tabs = visibleTabs(
    opportunitiesEnabled,
    courseEnabled,
    todosAndWeeklyGoalsEnabled,
  );

  // Deep-linkable. Falls back to the FIRST VISIBLE tab for anything
  // unrecognized — including `?tab=members`, `?tab=roadmap`, `?tab=todos`.
  const requested = useSearchParams().get("tab");
  const isVisibleTab = (id: string | null): id is Tab =>
    tabs.some((t) => t.id === id);
  const initialTab: Tab | null = isVisibleTab(requested)
    ? requested
    : (tabs[0]?.id ?? null);
  const [tab, setTab] = useState<Tab | null>(initialTab);
  useEffect(() => {
    const visible =
      !!requested &&
      visibleTabs(
        opportunitiesEnabled,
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
    courseEnabled,
    todosAndWeeklyGoalsEnabled,
  ]);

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

      {/* Every tab can be switched off, so an org with all of them disabled
          would otherwise render a bare tab bar over nothing. */}
      {tabs.length === 0 && (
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
      {tab === "opportunities" && opportunitiesEnabled && (
        <MemberOpportunitiesView communityId={communityId} />
      )}
      {tab === "resources" && (
        <MemberResourcesView communityId={communityId} />
      )}
    </div>
  );
}
