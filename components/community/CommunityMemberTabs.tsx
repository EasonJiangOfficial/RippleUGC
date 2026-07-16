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

type Tab = "members" | "course" | "roadmap" | "opportunities" | "todos" | "weekly-goals";
// The Opportunities tab is only present when the community's opportunitiesEnabled
// flag is on (SSR-validated in the parent page). It is inserted between Roadmap
// and To-Dos when enabled. Every other tab is always present.
const ALL_TABS: { id: Tab; label: string; Icon: typeof Users }[] = [
  { id: "members", label: "Members", Icon: Users },
  { id: "course", label: "Course", Icon: GraduationCap },
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "opportunities", label: "Opportunities", Icon: Handshake },
  { id: "todos", label: "To-Dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly Goals", Icon: Target },
];

export function CommunityMemberTabs({
  communityId,
  opportunitiesEnabled = false,
}: {
  communityId: string;
  opportunitiesEnabled?: boolean;
}) {
  // The Opportunities tab exists ONLY when the SSR-validated flag is on. A
  // disabled community never renders it — and a `?tab=opportunities` deep-link
  // while disabled is treated as unrecognized (resets to Members below).
  const tabs = ALL_TABS.filter(
    (t) => t.id !== "opportunities" || opportunitiesEnabled,
  );
  // Deep-linkable: `?tab=roadmap` opens that tab (e.g. the dashboard "View full
  // roadmap" link). Falls back to Members for anything unrecognized — including
  // `?tab=opportunities` when the feature is OFF (the tab isn't in `tabs`).
  const requested = useSearchParams().get("tab");
  const isVisibleTab = (id: string | null): id is Tab =>
    tabs.some((t) => t.id === id);
  const initialTab: Tab = isVisibleTab(requested) ? requested : "members";
  const [tab, setTab] = useState<Tab>(initialTab);
  // Stay in sync when the query param changes after mount (e.g. a roadmap
  // LESSON row deep-links to `?tab=course&lesson=<id>` via router.push). A
  // disabled `?tab=opportunities` is never honored (not a visible tab).
  useEffect(() => {
    const visible =
      !!requested &&
      ALL_TABS.some(
        (t) =>
          t.id === requested &&
          (t.id !== "opportunities" || opportunitiesEnabled),
      );
    if (visible) {
      setTab(requested as Tab);
    }
  }, [requested, opportunitiesEnabled]);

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
