"use client";

/**
 * Leader-facing tabbed card on the creator-detail pages: roadmap progress,
 * personal to-dos, weekly goals, and personal notes/info — one GlassCard
 * instead of four stacked cards. Tab chrome matches CommunityMemberTabs.
 *
 * The To-dos + Weekly-goals TABS are governed by the ORG-WIDE master toggle
 * `User.todosAndWeeklyGoalsEnabled` (Settings → Features), which defaults ON —
 * see `useTodosAndWeeklyGoalsEnabled` and `visibleTabs` below.
 *
 * Callers: app/community/creators/[id]/page.tsx AND app/brand/creators/[id]/page.tsx
 * — the two leader creator-detail pages are twins, and leader member-ops is not
 * a side-specific feature (money is brand-only, membership/opportunities is
 * community-only; roadmap/to-dos/goals/notes are neither), so BOTH sides mount
 * the SAME card rather than the brand side keeping a lone bare weekly-goal
 * editor. `apiPrefix` picks the org's own route family; `orgLabel` is the word
 * the weekly-goal composer uses for "assigns to the week of … (community|brand)".
 *
 * APIs: delegated to children (roadmap / todos / weekly-goals / info), each
 * under `${apiPrefix}/[id]/…`.
 *
 * `readOnly` (read-only "View as") is threaded into every pane that can
 * MUTATE — roadmap, to-dos, weekly goals, notes.
 */
import { useEffect, useState } from "react";
import {
  Map as MapIcon,
  ListChecks,
  Target,
  IdCard,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { MemberRoadmapProgressCard } from "@/components/community/MemberRoadmapProgressCard";
import { CreatorTodoEditor } from "@/components/community/CreatorTodoEditor";
import { CreatorWeeklyGoalEditor } from "@/components/community/CreatorWeeklyGoalEditor";
import { CreatorInfoCard } from "@/components/community/CreatorInfoCard";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";
import { MEMBER_OPS_SETTINGS_ENDPOINT } from "@/components/community/member-ops-api";
import { isTodosAndWeeklyGoalsTabHidden } from "@/lib/org/todos-weekly-goals";

type Tab = "roadmap" | "todos" | "weekly-goals" | "notes";

// The "notes" tab is LABELLED "Info" (2026-10-23): it holds CreatorInfoCard's
// contact and 1:1 details, and "Notes" collided with the Progress log beside
// it on the same page. The id stays "notes" — lib/org/todos-weekly-goals.ts
// and its structure test name tab ids, not labels.
const ALL_TABS: { id: Tab; label: string; Icon: typeof MapIcon }[] = [
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "todos", label: "To-dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly goals", Icon: Target },
  { id: "notes", label: "Info", Icon: IdCard },
];

/**
 * The tabs actually rendered. To-dos + Weekly goals are withheld when the org
 * switched off its `todosAndWeeklyGoalsEnabled` MASTER toggle — through the
 * SAME single predicate the member tab bar and the member sidebar read
 * (lib/org/todos-weekly-goals.ts), so the member and leader lenses can never
 * disagree about whether those surfaces exist. This card is mounted by BOTH
 * creator-detail pages (community + brand), so filtering here hides them on
 * BOTH lenses at once (owner's standing overlap rule, and his explicit "you can
 * remove it from community and brand side too"). Dropping the tabs is only the
 * visible half — every leader `${apiPrefix}/[id]/{todos,weekly-goals}` route
 * 404s for a disabled org as well. Nothing is deleted: the panes
 * (CreatorTodoEditor / CreatorWeeklyGoalEditor) and their APIs are untouched,
 * so switching the setting back on restores the tabs.
 */
function visibleTabs(todosAndWeeklyGoalsEnabled: boolean) {
  return ALL_TABS.filter(
    (t) => !isTodosAndWeeklyGoalsTabHidden(t.id, todosAndWeeklyGoalsEnabled),
  );
}

/**
 * Resolve the org's To-Dos + Weekly Goals master toggle for THIS lens.
 *
 * Read from the org's own settings endpoint — the SAME pair
 * components/layout/Sidebar.tsx already reads `roadmapEnabled`/`alertsEnabled`/
 * `opportunitiesEnabled` from — rather than plumbed as a prop through two
 * client creator-detail pages, so the brand and community lenses cannot drift
 * and neither page needs to learn about the flag.
 *
 * Defaults ENABLED until the fetch resolves and on any failure (403 under a
 * read-only "View as", offline, malformed body). That is the Sidebar's stated
 * convention — "never flash-hide a nav item" — and it is safe here because the
 * server-side gate is authoritative: an enabled-looking tab on a disabled org
 * opens a pane whose every request 404s, whereas a flash-hide would blink the
 * tabs away from every leader on every page load.
 */
function useTodosAndWeeklyGoalsEnabled(apiPrefix: MemberOpsApiPrefix): boolean {
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    let cancelled = false;
    fetch(MEMBER_OPS_SETTINGS_ENDPOINT[apiPrefix])
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setEnabled(d.todosAndWeeklyGoalsEnabled !== false);
      })
      .catch(() => {
        /* leave the default (showing) on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [apiPrefix]);
  return enabled;
}

export function CreatorMemberOpsCard({
  memberId,
  apiPrefix,
  orgLabel,
  readOnly = false,
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  /** The word the weekly-goal composer uses for this org ("community"/"brand"). */
  orgLabel: string;
  /**
   * Read-only "View as" session: render the panes WITHOUT their mutation
   * controls. Same prop name/shape as ProgressLogTimeline / CreatorTracker /
   * MemberStatusPicker, and threaded from BOTH creator-detail pages. The
   * middleware already 403s every non-GET under the impersonation cookie, so
   * leaving the controls mounted only offers the leader buttons that cannot
   * work.
   */
  readOnly?: boolean;
}) {
  const [tab, setTab] = useState<Tab>("roadmap");
  const todosAndWeeklyGoalsEnabled = useTodosAndWeeklyGoalsEnabled(apiPrefix);
  const tabs = visibleTabs(todosAndWeeklyGoalsEnabled);

  return (
    <GlassCard data-testid="creator-member-ops-card">
      {/* Below 640px the four tabs drop their icons and tighten, so all of
          them fit the phone column (they used to overflow: "Weekly g", and
          Info off-screen with no scroll cue). */}
      <nav
        className="mb-5 flex gap-0.5 overflow-x-auto whitespace-nowrap border-b border-themed sm:gap-1"
        role="tablist"
        aria-label="Member ops"
      >
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center justify-center gap-1.5 border-b-2 px-1.5 py-2.5 text-sm font-medium transition max-sm:flex-1 sm:px-3 ${
              tab === id
                ? "border-[var(--color-primary)] text-themed"
                : "border-transparent text-themed-muted hover:text-themed"
            }`}
          >
            <Icon className="hidden h-4 w-4 sm:block" aria-hidden />
            {label}
          </button>
        ))}
      </nav>

      <div role="tabpanel">
        {tab === "roadmap" && (
          <MemberRoadmapProgressCard
            memberId={memberId}
            apiPrefix={apiPrefix}
            readOnly={readOnly}
            embedded
          />
        )}
        {/* `tab` can never BE "todos"/"weekly-goals" while the org's master
            toggle is off (they are not in `tabs`, and the card always opens on
            Roadmap) — these conjuncts are defense in depth against a future
            caller that sets the tab directly. */}
        {tab === "todos" && todosAndWeeklyGoalsEnabled && (
          <CreatorTodoEditor
            memberId={memberId}
            apiPrefix={apiPrefix}
            readOnly={readOnly}
            embedded
          />
        )}
        {tab === "weekly-goals" && todosAndWeeklyGoalsEnabled && (
          <CreatorWeeklyGoalEditor
            memberId={memberId}
            apiPrefix={apiPrefix}
            orgLabel={orgLabel}
            readOnly={readOnly}
            embedded
          />
        )}
        {tab === "notes" && (
          <CreatorInfoCard
            memberId={memberId}
            apiPrefix={apiPrefix}
            readOnly={readOnly}
            embedded
          />
        )}
      </div>
    </GlassCard>
  );
}
