"use client";

import { useEffect, useMemo, useState } from "react";
import { RoadmapNextUpCard } from "@/components/community/RoadmapNextUpCard";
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

function currentWeekStart(): string {
  const d = new Date();
  const day = d.getUTCDay();
  const daysFromMonday = day === 0 ? 6 : day - 1;
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday),
  )
    .toISOString()
    .slice(0, 10);
}

function resolveDefaultTab(
  onboardingIncomplete: boolean,
  counts: WorkspaceCounts,
): TabId {
  if (onboardingIncomplete || counts.communityRoadmaps > 0) return "roadmap";
  if (counts.openAssignedTodos + counts.openPersonalTodos > 0) return "todos";
  if (counts.openAssignedGoals + counts.openPersonalGoals > 0) return "weekly-goals";
  return "roadmap";
}

export function CreatorWorkspaceHub() {
  const { roadmap, loading: onboardingLoading } = useCreatorOnboardingRoadmap();
  const [counts, setCounts] = useState<WorkspaceCounts | null>(null);
  const [tab, setTab] = useState<TabId>("roadmap");
  const [defaultTabSet, setDefaultTabSet] = useState(false);

  const focusMode = roadmap?.focusMode ?? false;
  const onboardingIncomplete = !!roadmap && roadmap.done < roadmap.total;
  const visibleTabs = focusMode ? TABS.filter((t) => t.id === "roadmap") : TABS;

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

      setCounts({
        communityRoadmaps: (roadmaps.summaries ?? []).length,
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
    setTab(focusMode ? "roadmap" : resolveDefaultTab(onboardingIncomplete, counts));
    setDefaultTabSet(true);
  }, [counts, defaultTabSet, onboardingIncomplete, onboardingLoading, roadmap, focusMode]);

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
                  tab === id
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
        {tab === "roadmap" && (
          <>
            <CreatorOnboardingRoadmapCard compact={!focusMode} />
            <RoadmapNextUpCard />
          </>
        )}
        {tab === "todos" && (
          <>
            <CreatorTodoCard />
            <MyTodosCard />
          </>
        )}
        {tab === "weekly-goals" && (
          <>
            <AssignedWeeklyGoalsCard />
            <MyWeeklyGoalsCard />
          </>
        )}
      </div>
    </div>
  );
}
