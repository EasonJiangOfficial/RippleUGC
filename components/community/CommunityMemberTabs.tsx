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
const TABS: { id: Tab; label: string; Icon: typeof Users }[] = [
  { id: "members", label: "Members", Icon: Users },
  { id: "course", label: "Course", Icon: GraduationCap },
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "todos", label: "To-Dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly Goals", Icon: Target },
];

export function CommunityMemberTabs({ communityId }: { communityId: string }) {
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
  }, [requested]);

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
