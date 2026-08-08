"use client";

/**
 * Leader-facing tabbed card on the creator-detail pages: roadmap progress,
 * personal to-dos, weekly goals, and personal notes/info — one GlassCard
 * instead of four stacked cards. Tab chrome matches CommunityMemberTabs.
 *
 * The To-dos + Weekly-goals TABS are currently hidden by the temporary
 * owner-requested switch in `lib/community/hidden-tabs.ts` (2026-08-08) — see
 * `TABS` below. The panes are untouched and come back with that one line.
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
 * MUTATE — to-dos, weekly goals, notes. The roadmap pane takes no such prop
 * because it has no write path at all (it only renders the member's progress).
 */
import { useState } from "react";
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
import { isTemporarilyHiddenTab } from "@/lib/community/hidden-tabs";

type Tab = "roadmap" | "todos" | "weekly-goals" | "notes";

const ALL_TABS: { id: Tab; label: string; Icon: typeof MapIcon }[] = [
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "todos", label: "To-dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly goals", Icon: Target },
  { id: "notes", label: "Notes", Icon: IdCard },
];

/**
 * The tabs actually rendered. To-dos + Weekly goals are withheld by the
 * TEMPORARY owner-requested hide (2026-08-08) in `lib/community/hidden-tabs.ts`
 * — the SAME single switch the member tab bar and the member sidebar read, so
 * the member and leader lenses can never disagree about whether those surfaces
 * exist. This card is mounted by BOTH creator-detail pages (community + brand),
 * so filtering here hides them on BOTH lenses at once (owner's standing overlap
 * rule). The panes themselves (CreatorTodoEditor / CreatorWeeklyGoalEditor),
 * their APIs and their tests are untouched — flipping the constant restores the
 * tabs.
 */
const TABS = ALL_TABS.filter((t) => !isTemporarilyHiddenTab(t.id));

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

  return (
    <GlassCard data-testid="creator-member-ops-card">
      <nav
        className="mb-5 flex gap-1 overflow-x-auto whitespace-nowrap border-b border-themed"
        role="tablist"
        aria-label="Member ops"
      >
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition ${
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

      <div role="tabpanel">
        {tab === "roadmap" && (
          <MemberRoadmapProgressCard
            memberId={memberId}
            apiPrefix={apiPrefix}
            embedded
          />
        )}
        {tab === "todos" && (
          <CreatorTodoEditor
            memberId={memberId}
            apiPrefix={apiPrefix}
            readOnly={readOnly}
            embedded
          />
        )}
        {tab === "weekly-goals" && (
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
