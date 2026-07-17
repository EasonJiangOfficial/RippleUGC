"use client";

/**
 * Tabs for the member-facing community view: Members (the existing leaderboard),
 * Course (video lessons), and Roadmap (the checklist). Course/Roadmap render
 * their own empty states when the community hasn't published them.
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

// The Opportunities tab is only present when the community's opportunitiesEnabled
// flag is on (SSR-validated in the parent page). It is inserted between Roadmap
// and To-Dos when enabled. The Roadmap tab is only present when the org-level
// Roadmap MASTER toggle (User.roadmapEnabled) is on. Every other tab is always
// present.
type Tab = "members" | "course" | "roadmap" | "opportunities" | "todos" | "weekly-goals";
const ALL_TABS: { id: Tab; label: string; Icon: typeof Users }[] = [
  { id: "members", label: "Members", Icon: Users },
  { id: "course", label: "Course", Icon: GraduationCap },
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "opportunities", label: "Opportunities", Icon: Handshake },
  { id: "todos", label: "To-Dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly Goals", Icon: Target },
];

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
}

export function CommunityMemberTabs({
  communityId,
  opportunitiesEnabled = false,
  roadmapEnabled = true,
}: CommunityMemberTabsProps) {
  // The Opportunities tab exists ONLY when the SSR-validated flag is on, and
  // the Roadmap tab is dropped entirely (not just disabled) when the org's
  // Roadmap MASTER toggle is off. Filtering `tabs` here also makes the
  // deep-link fallback below "just work": an unavailable tab id no longer
  // matches any entry in `tabs`, so it falls back to Members like any other
  // unrecognized tab id — no separate disabled-tab special case needed.
  const tabs = ALL_TABS.filter((t) => {
    if (t.id === "opportunities") return opportunitiesEnabled;
    if (t.id === "roadmap") return roadmapEnabled;
    return true;
  });

  // Deep-linkable: `?tab=roadmap` opens that tab (e.g. the dashboard "View full
  // roadmap" link). Falls back to Members for anything unrecognized — including
  // `?tab=opportunities` when the feature is OFF, or `?tab=roadmap` when the
  // org's Roadmap MASTER toggle is off (neither is in `tabs`).
  const requested = useSearchParams().get("tab");
  const isVisibleTab = (id: string | null): id is Tab =>
    tabs.some((t) => t.id === id);
  const initialTab: Tab = isVisibleTab(requested) ? requested : "members";
  const [tab, setTab] = useState<Tab>(initialTab);
  // Stay in sync when the query param changes after mount (e.g. a roadmap
  // LESSON row deep-links to `?tab=course&lesson=<id>` via router.push). A
  // disabled `?tab=opportunities` or `?tab=roadmap` is never honored (not a
  // visible tab).
  useEffect(() => {
    const visible =
      !!requested &&
      ALL_TABS.some(
        (t) =>
          t.id === requested &&
          (t.id !== "opportunities" || opportunitiesEnabled) &&
          (t.id !== "roadmap" || roadmapEnabled),
      );
    if (visible) {
      setTab(requested as Tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested, opportunitiesEnabled, roadmapEnabled]);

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
      {tab === "course" && <MemberCourseView communityId={communityId} />}
      {tab === "roadmap" && <MemberRoadmapView communityId={communityId} />}
      {tab === "opportunities" && opportunitiesEnabled && (
        <MemberOpportunitiesView communityId={communityId} />
      )}
      {tab === "todos" && <MemberTodoView communityId={communityId} />}
      {tab === "weekly-goals" && <MemberWeeklyGoalsView communityId={communityId} />}
    </div>
  );
}
