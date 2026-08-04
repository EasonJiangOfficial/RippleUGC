"use client";

import { useEffect, useMemo, useState } from "react";
import { EyeOff } from "lucide-react";
import { RoadmapNextUpCard } from "@/components/community/RoadmapNextUpCard";
import { roadmapCardDismissKey } from "@/lib/community/roadmap-card-dismiss";
import { CreatorTodoCard } from "@/components/community/CreatorTodoCard";
import { MyTodosCard } from "@/components/community/MyTodosCard";
import { MyProgressLogCard } from "@/components/community/MyProgressLogCard";
import { AssignedWeeklyGoalsCard } from "@/components/community/AssignedWeeklyGoalsCard";
import { MyWeeklyGoalsCard } from "@/components/community/MyWeeklyGoalsCard";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import { useDashboardBlockVisibility } from "@/components/creator/useDashboardBlockVisibility";
import { tabClass } from "@/components/ui/Tabs";
import { useToast } from "@/lib/toast-context";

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

function resolveDefaultTab(
  counts: WorkspaceCounts,
  roadmapVisible: boolean,
  todosVisible: boolean,
): TabId {
  // The Roadmap tab only has content when a visible (non-dismissed)
  // community/brand roadmap exists — the onboarding card never renders in
  // the multi-tab (non-focus) hub, so it can't drive the default. A
  // dashboard-visibility-hidden tab (org or self) is never a valid default
  // even if it would otherwise have content (2026-07-17).
  if (roadmapVisible && counts.communityRoadmaps > 0) return "roadmap";
  if (todosVisible && counts.openAssignedTodos + counts.openPersonalTodos > 0)
    return "todos";
  if (todosVisible && counts.openAssignedGoals + counts.openPersonalGoals > 0)
    return "weekly-goals";
  return todosVisible ? "todos" : roadmapVisible ? "roadmap" : "todos";
}

export function CreatorWorkspaceHub() {
  const { roadmap, loading: onboardingLoading } = useCreatorOnboardingRoadmap();
  // Org + creator-self-hide visibility for the Roadmap block and the
  // combined To-dos/Weekly-goals block (2026-07-17 owner directive). See
  // lib/creator/dashboard-block-visibility.ts. Deliberately NEVER applied
  // during onboarding focus mode — the onboarding checklist
  // (CreatorOnboardingRoadmapCard) is a Ripple-wide flow, not an org
  // feature, and must never be hideable by an org/creator dashboard
  // preference; only the community/brand next-up card (RoadmapNextUpCard)
  // is gated by `roadmapVisible`.
  const toast = useToast();
  const {
    visibility,
    loading: visibilityLoading,
    reload: reloadVisibility,
  } = useDashboardBlockVisibility();
  const roadmapVisible = visibility.roadmap;
  const todosVisible = visibility.todos;
  // MOUNT-RACE GUARD (F2): while the visibility fetch is still pending the hook
  // fails OPEN ({roadmap:true,todos:true}) so a gated card would otherwise
  // mount and fire ITS OWN mount-effect fetch (e.g. RoadmapNextUpCard →
  // /api/community/member/roadmap-summaries), flashing a block the org or the
  // creator has hidden. Only mount a gated panel's CONTENT once visibility has
  // RESOLVED and the block is visible — a brief empty/skeleton frame during
  // load is acceptable, mounting hidden content is not. This never suppresses
  // the onboarding checklist (CreatorOnboardingRoadmapCard), which is never a
  // visibility-gated block and must always render during onboarding focus mode.
  const roadmapReady = !visibilityLoading && roadmapVisible;
  const todosReady = !visibilityLoading && todosVisible;
  const [counts, setCounts] = useState<WorkspaceCounts | null>(null);
  const [tab, setTab] = useState<TabId>("roadmap");
  const [defaultTabSet, setDefaultTabSet] = useState(false);

  const focusMode = roadmap?.focusMode ?? false;
  // The Roadmap tab is only worth showing when it has content: focus mode
  // (onboarding card renders — unaffected by roadmapVisible), or the
  // dashboard-visibility toggle is on AND ≥1 visible community/brand
  // roadmap card exists. While counts are still loading, keep it visible to
  // avoid a flash.
  const hasRoadmapContent =
    focusMode ||
    (roadmapVisible && (counts === null || counts.communityRoadmaps > 0));
  // Community member with ≥1 visible community roadmap: the "Getting
  // started" checklist must stay visible alongside RoadmapNextUpCard even
  // after onboarding completes, so a community member always sees BOTH
  // roadmaps — not just the community one (owner 2026-07-22). Solo creators
  // (counts.communityRoadmaps === 0, or still loading) keep the original
  // self-hide-when-complete behavior.
  const isCommunityMember = counts !== null && counts.communityRoadmaps > 0;
  const visibleTabs = focusMode
    ? TABS.filter((t) => t.id === "roadmap")
    : TABS.filter((t) => {
        if (t.id === "roadmap") return hasRoadmapContent;
        if (t.id === "todos" || t.id === "weekly-goals") return todosVisible;
        return true;
      });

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
    // Wait for BOTH the onboarding roadmap AND the dashboard-visibility
    // preferences to resolve before firing any of the gated fetches below —
    // otherwise a brief default-visible flash could fire a request for a
    // block that then turns out to be hidden (2026-07-17 "no dead fetch"
    // standard — see lib/creator/dashboard-block-visibility.ts).
    if (onboardingLoading || visibilityLoading) return;

    let active = true;
    const weekStart = currentWeekStart();

    // roadmapVisible gates this fetch REGARDLESS of focusMode: during focus
    // mode the tab always shows (for the onboarding card), but the
    // community/brand next-up card — the only thing this fetch's count
    // feeds — is itself suppressed when roadmapVisible is false, so the
    // fetch would be dead weight either way.
    const requests: Promise<unknown>[] = [
      roadmapVisible
        ? fetch("/api/community/member/roadmap-summaries")
            .then((r) => (r.ok ? r.json() : { summaries: [] }))
            .catch(() => ({ summaries: [] }))
        : Promise.resolve({ summaries: [] }),
    ];

    if (!focusMode && todosVisible) {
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

      // Indices 1-4 only exist in `results` when the todos/goals requests
      // were actually pushed above (!focusMode && todosVisible) — a hidden
      // (org- or self-hidden) block must count as zero, same as focus mode.
      const todosRequested = !focusMode && todosVisible;
      const roadmaps = results[0] as { summaries?: unknown[] };
      const assignedTodos = !todosRequested
        ? { summaries: [] }
        : (results[1] as { summaries?: Array<{ total: number; done: number }> });
      const personalTodos = !todosRequested
        ? { todos: [] }
        : (results[2] as { todos?: Array<{ completedAt: string | null }> });
      const assignedGoals = !todosRequested
        ? { summaries: [] }
        : (results[3] as { summaries?: Array<{ goals?: Array<{ completedAt: string | null }> }> });
      const personalGoals = !todosRequested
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
  }, [onboardingLoading, visibilityLoading, focusMode, roadmapVisible, todosVisible]);

  useEffect(() => {
    if (defaultTabSet || onboardingLoading || visibilityLoading || !counts || !roadmap)
      return;
    setTab(
      focusMode ? "roadmap" : resolveDefaultTab(counts, roadmapVisible, todosVisible),
    );
    setDefaultTabSet(true);
  }, [
    counts,
    defaultTabSet,
    onboardingLoading,
    visibilityLoading,
    roadmap,
    focusMode,
    roadmapVisible,
    todosVisible,
  ]);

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

  // Creator self-hide (2026-07-17): PATCH the session-scoped preference
  // (/api/user/profile — a creator can only ever touch their OWN row, no id
  // param) then re-resolve visibility from the server, which re-runs the
  // data-fetch effect above via its [roadmapVisible, todosVisible] deps —
  // this is the "small affordance on/near the block" the org toggle mirrors.
  const hideBlock = async (field: "hideDashboardRoadmap" | "hideDashboardTodos") => {
    // F3: surface save failures instead of swallowing them. On a non-2xx we
    // must NOT re-resolve visibility (that would reload the UNCHANGED value and
    // read as "saved"); on a network reject we must catch (no unhandled
    // promise). Only a confirmed OK reloads to reflect the new hidden state.
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: true }),
      });
      if (!res.ok) {
        const data: unknown = await res.json().catch(() => ({}));
        const message =
          typeof (data as { error?: unknown })?.error === "string"
            ? (data as { error: string }).error
            : "Couldn't hide that block — please try again.";
        toast.error(message);
        return;
      }
      void reloadVisibility();
    } catch {
      toast.error("Couldn't hide that block — please try again.");
    }
  };

  if (onboardingLoading) return null;
  // Both blocks hidden (org and/or self) and not onboarding → nothing left
  // for this hub to show.
  if (!focusMode && visibleTabs.length === 0) return null;

  return (
    <div className="surface-card overflow-hidden">
      {visibleTabs.length > 1 && (
        // The bar borrows `ui/Tabs`' exported `tabClass("underline", …)` — a
        // 2px Klein rule under the active tab — instead of keeping a fourth
        // hand-rolled tab look. The PRIMITIVE is not swapped in wholesale:
        // `Tabs` renders `role="tab"` (which replaces the implicit button
        // role these tabs are queried by) and has no slot for the count badge
        // each tab carries. See the report's primitive-gap note.
        <nav
          className="flex gap-1 overflow-x-auto whitespace-nowrap border-b border-[var(--hairline)] px-2"
          aria-label="Creator workspace"
        >
          {visibleTabs.map(({ id, label }) => {
            const badge = badges[id === "weekly-goals" ? "weeklyGoals" : id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={tabClass("underline", activeTab === id)}
              >
                {label}
                {/* Tag, not a pill: 1px current-colour border, 2px radius,
                    transparent fill, mono tabular numeral (spec § Status). */}
                {badge > 0 && (
                  <span className="rounded-sm border border-current px-1 font-mono text-[10px] tabular-nums text-[var(--color-primary)]">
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
            {/* Self-hide affordance — never shown during onboarding focus
                mode (the checklist isn't hideable) or once already hidden. */}
            {!focusMode && roadmapReady && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => hideBlock("hideDashboardRoadmap")}
                  data-testid="hide-roadmap-block"
                  className="inline-flex items-center gap-1 p-0.5 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
                >
                  <EyeOff className="h-3.5 w-3.5" />
                  Hide from my dashboard
                </button>
              </div>
            )}
            <CreatorOnboardingRoadmapCard compact={!focusMode} alwaysShow={isCommunityMember} />
            {roadmapReady && <RoadmapNextUpCard />}
          </>
        )}
        {activeTab === "todos" && todosReady && (
          <>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => hideBlock("hideDashboardTodos")}
                data-testid="hide-todos-block"
                className="inline-flex items-center gap-1 p-0.5 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
              >
                <EyeOff className="h-3.5 w-3.5" />
                Hide from my dashboard
              </button>
            </div>
            <CreatorTodoCard />
            <MyTodosCard />
            <MyProgressLogCard />
          </>
        )}
        {activeTab === "weekly-goals" && todosReady && (
          <>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => hideBlock("hideDashboardTodos")}
                data-testid="hide-weekly-goals-block"
                className="inline-flex items-center gap-1 p-0.5 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
              >
                <EyeOff className="h-3.5 w-3.5" />
                Hide from my dashboard
              </button>
            </div>
            <AssignedWeeklyGoalsCard />
            <MyWeeklyGoalsCard />
          </>
        )}
      </div>
    </div>
  );
}
