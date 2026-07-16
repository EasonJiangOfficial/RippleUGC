"use client";

/**
 * Tabs for the member-facing community view: Members (the existing leaderboard),
 * Course (video lessons), and Roadmap (the checklist). Course/Roadmap render
 * their own empty states when the community hasn't published them.
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Users, GraduationCap, Map as MapIcon, ListChecks, Target } from "lucide-react";
import { MemberLeaderboardClient } from "@/app/community-view/[communityId]/MemberLeaderboardClient";
import { MemberCourseView } from "./MemberCourseView";
import { MemberRoadmapView } from "./MemberRoadmapView";
import { MemberTodoView } from "./MemberTodoView";
import { MemberWeeklyGoalsView } from "./MemberWeeklyGoalsView";

type Tab = "members" | "course" | "roadmap" | "todos" | "weekly-goals";
const ALL_TABS: { id: Tab; label: string; Icon: typeof Users }[] = [
  { id: "members", label: "Members", Icon: Users },
  { id: "course", label: "Course", Icon: GraduationCap },
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "todos", label: "To-Dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly Goals", Icon: Target },
];

interface CommunityMemberTabsProps {
  communityId: string;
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
  roadmapEnabled = true,
}: CommunityMemberTabsProps) {
  // Roadmap tab is dropped entirely (not just disabled) when the org's
  // Roadmap MASTER toggle is off. Filtering TABS here also makes the
  // deep-link fallback below "just work": `?tab=roadmap` no longer matches
  // any entry in TABS, so it falls back to Members like any other
  // unrecognized tab id — no separate disabled-tab special case needed.
  const TABS = roadmapEnabled ? ALL_TABS : ALL_TABS.filter((t) => t.id !== "roadmap");

  // Deep-linkable: `?tab=roadmap` opens that tab (e.g. the dashboard "View full
  // roadmap" link). Falls back to Members for anything unrecognized.
  const requested = useSearchParams().get("tab");
  const initialTab: Tab = TABS.some((t) => t.id === requested)
    ? (requested as Tab)
    : "members";
  const [tab, setTab] = useState<Tab>(initialTab);
  // Stay in sync when the query param changes after mount (e.g. a roadmap
  // LESSON row deep-links to `?tab=course&lesson=<id>` via router.push).
  useEffect(() => {
    if (requested && TABS.some((t) => t.id === requested)) {
      setTab(requested as Tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested, roadmapEnabled]);

  return (
    <div>
      <nav className="mb-6 flex gap-1 border-b border-themed">
        {TABS.map(({ id, label, Icon }) => (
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
      {tab === "todos" && <MemberTodoView communityId={communityId} />}
      {tab === "weekly-goals" && <MemberWeeklyGoalsView communityId={communityId} />}
    </div>
  );
}
