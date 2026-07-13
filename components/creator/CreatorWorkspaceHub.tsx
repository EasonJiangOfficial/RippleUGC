"use client";

import { useEffect, useMemo, useState } from "react";
import { RoadmapNextUpCard } from "@/components/community/RoadmapNextUpCard";
import { roadmapCardDismissKey } from "@/lib/community/roadmap-card-dismiss";
import { CreatorTodoCard } from "@/components/community/CreatorTodoCard";
import { MyTodosCard } from "@/components/community/MyTodosCard";
import { AssignedWeeklyGoalsCard } from "@/components/community/AssignedWeeklyGoalsCard";
import { MyWeeklyGoalsCard } from "@/components/community/MyWeeklyGoalsCard";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";

type TabId = "roadmap" | "todos" | "weekly-goals";

const TABS: { id: TabId; label: string }[] = [
  { id: "roadmap", label: "Roadmap" },
  { id: "todos", label: "To-dos" },
  { id: "weekly-goals", label: "Weekly goals" },
];

interface WorkspaceCounts {
  communityRoadmaps: number;
  openAssignedTodos: number;
  openPersonalTodos: number;
  openAssignedGoals: number;
  openPersonalGoals: number;
}

export function currentWeekStart(): string {
  const d = new Date();
  const day = d.getUTCDay();
  const daysFromMonday = day === 0 ? 6 : day - 1;
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday),
  )
    .toISOString()
    .slice(0, 10);
}

function resolveDefaultTab(counts: WorkspaceCounts): TabId {
  // The Roadmap tab only has content when a visible (non-dismissed)
  // community/brand roadmap exists — the onboarding card never renders in
  // the multi-tab (non-focus) hub, so it can't drive the default.
  if (counts.communityRoadmaps > 0) return "roadmap";
  if (counts.openAssignedTodos + counts.openPersonalTodos > 0) return "todos";
  if (counts.openAssignedGoals + counts.openPersonalGoals > 0) return "weekly-goals";
  return "todos";
}

export function CreatorWorkspaceHub() {
  const { roadmap, loading: onboardingLoading } = useCreatorOnboardingRoadmap();
  const [counts, setCounts] = useState<WorkspaceCounts | null>(null);
  const [tab, setTab] = useState<TabId>("roadmap");
  const [defaultTabSet, setDefaultTabSet] = useState(false);

  const focusMode = roadmap?.focusMode ?? false;
  // The Roadmap tab is only worth showing when it has content: focus mode
  // (onboarding card renders), or ≥1 visible community/brand roadmap card.
  // While counts are still loading, keep it visible to avoid a flash.
  const hasRoadmapContent =
    focusMode || counts === null || counts.communityRoadmaps > 0;
  const visibleTabs = focusMode
    ? TABS.filter((t) => t.id === "roadmap")
    : hasRoadmapContent
      ? TABS
      : TABS.filter((t) => t.id !== "roadmap");

  // Derive the ACTIVE tab DURING render by clamping `tab` to a currently-visible
  // tab, instead of snapping it in a post-render effect. This guarantees a
  // hidden tab's panel is never rendered — not even for the single frame between
  // the Roadmap tab hiding (counts resolve → hasRoadmapContent becomes false)
  // and an effect re-rendering. That transient frame used to render the Roadmap
  // panel (RoadmapNextUpCard) with no Roadmap button: a real UI flash, and the
  // source of the CreatorWorkspaceHub test flake (a `waitFor` that only awaited
  // the button's removal could sample the frame before the snap effect ran, so
  // `queryByTestId("roadmap-next-up")` intermittently still found the card).
  // `tab` state still drives user clicks and the default-tab selection below.
  const activeTab: TabId =
    visibleTabs.find((t) => t.id === tab)?.id ?? visibleTabs[0]?.id ?? "todos";

  useEffect(() => {
    if (onboardingLoading) return;

    let active = true;
    const weekStart = currentWeekStart();

    const requests: Promise<unknown>[] = [
      fetch("/api/community/member/roadmap-summaries")
        .then((r) => (r.ok ? r.json() : { summaries: [] }))
        .catch(() => ({ summaries: [] })),
    ];

    if (!focusMode) {
      requests.push(
        fetch("/api/community/member/todos")
          .then((r) => (r.ok ? r.json() : { summaries: [] }))
          .catch(() => ({ summaries: [] })),
        fetch("/api/community/self-todos")
          .then((r) => (r.ok ? r.json() : { todos: [] }))
          .catch(() => ({ todos: [] })),
        fetch("/api/community/member/weekly-goals")
          .then((r) => (r.ok ? r.json() : { summaries: [] }))
          .catch(() => ({ summaries: [] })),
        fetch("/api/community/weekly-goals")
          .then((r) => (r.ok ? r.json() : { goals: [] }))
          .catch(() => ({ goals: [] })),
      );
    }

    Promise.all(requests).then((results) => {
      if (!active) return;

      const roadmaps = results[0] as { summaries?: unknown[] };
      const assignedTodos = focusMode
        ? { summaries: [] }
        : (results[1] as { summaries?: Array<{ total: number; done: number }> });
      const personalTodos = focusMode
        ? { todos: [] }
        : (results[2] as { todos?: Array<{ completedAt: string | null }> });
      const assignedGoals = focusMode
        ? { summaries: [] }
        : (results[3] as { summaries?: Array<{ goals?: Array<{ completedAt: string | null }> }> });
      const personalGoals = focusMode
        ? { goals: [] }
        : (results[4] as { goals?: Array<{ weekStartDate: string; completedAt: string | null }> });

      const openAssignedTodos = (assignedTodos.summaries ?? []).reduce(
        (sum: number, s: { total: number; done: number }) => sum + Math.max(0, s.total - s.done),
        0,
      );
      const openPersonalTodos = (personalTodos.todos ?? []).filter(
        (t: { completedAt: string | null }) => !t.completedAt,
      ).length;
      const openAssignedGoals = (assignedGoals.summaries ?? []).reduce(
        (sum: number, s: { goals?: Array<{ completedAt: string | null }> }) =>
          sum + (s.goals?.filter((g) => !g.completedAt).length ?? 0),
        0,
      );
      const openPersonalGoals = (personalGoals.goals ?? []).filter(
        (g: { weekStartDate: string; completedAt: string | null }) =>
          g.weekStartDate.startsWith(weekStart) && !g.completedAt,
      ).length;

      // Mirror RoadmapNextUpCard's per-community dismissal: a dismissed card
      // renders nothing, so it must not keep the Roadmap tab alive either.
      const summaries = (roadmaps.summaries ?? []) as Array<{
        communityId?: string;
      }>;
      let visibleRoadmaps = 0;
      for (const s of summaries) {
        if (!s?.communityId) continue;
        try {
          if (
            window.localStorage.getItem(roadmapCardDismissKey(s.communityId)) ===
            null
          ) {
            visibleRoadmaps++;
          }
        } catch {
          visibleRoadmaps++; // localStorage unavailable → the card shows
        }
      }

      setCounts({
        communityRoadmaps: visibleRoadmaps,
        openAssignedTodos,
        openPersonalTodos,
        openAssignedGoals,
        openPersonalGoals,
      });
    });

    return () => {
      active = false;
    };
  }, [onboardingLoading, focusMode]);

  useEffect(() => {
    if (defaultTabSet || onboardingLoading || !counts || !roadmap) return;
    setTab(focusMode ? "roadmap" : resolveDefaultTab(counts));
    setDefaultTabSet(true);
  }, [counts, defaultTabSet, onboardingLoading, roadmap, focusMode]);

  const badges = useMemo(() => {
    const incompleteSteps = roadmap ? Math.max(0, roadmap.total - roadmap.done) : 0;
    return {
      roadmap:
        incompleteSteps > 0
          ? incompleteSteps
          : counts?.communityRoadmaps
            ? counts.communityRoadmaps
            : 0,
      todos: counts ? counts.openAssignedTodos + counts.openPersonalTodos : 0,
      weeklyGoals: counts ? counts.openAssignedGoals + counts.openPersonalGoals : 0,
    };
  }, [counts, roadmap]);

  if (onboardingLoading) return null;

  return (
    <div className="rounded-2xl surface-card p-0 overflow-hidden">
      {visibleTabs.length > 1 && (
        <nav
          className="flex gap-1 border-b border-themed px-2 pt-2"
          aria-label="Creator workspace"
        >
          {visibleTabs.map(({ id, label }) => {
            const badge = badges[id === "weekly-goals" ? "weeklyGoals" : id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                  activeTab === id
                    ? "border-[var(--color-primary)] text-themed"
                    : "border-transparent text-themed-muted hover:text-themed"
                }`}
              >
                {label}
                {badge > 0 && (
                  <span className="rounded-full bg-[var(--color-primary)]/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--color-primary)]">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      <div className={`space-y-4 ${visibleTabs.length > 1 ? "p-5" : "p-0"}`}>
        {activeTab === "roadmap" && (
          <>
            <CreatorOnboardingRoadmapCard compact={!focusMode} />
            <RoadmapNextUpCard />
          </>
        )}
        {activeTab === "todos" && (
          <>
            <CreatorTodoCard />
            <MyTodosCard />
          </>
        )}
        {activeTab === "weekly-goals" && (
          <>
            <AssignedWeeklyGoalsCard />
            <MyWeeklyGoalsCard />
          </>
        )}
      </div>
    </div>
  );
}
