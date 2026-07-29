"use client";

/**
 * Leader-facing tabbed card on community creator-detail: roadmap progress,
 * personal to-dos, weekly goals, and personal notes/info — one GlassCard
 * instead of four stacked cards. Tab chrome matches CommunityMemberTabs.
 *
 * Callers: app/community/creators/[id]/page.tsx (replaces four stacked mounts).
 * APIs: delegated to children (roadmap / todos / weekly-goals / info).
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

type Tab = "roadmap" | "todos" | "weekly-goals" | "notes";

const TABS: { id: Tab; label: string; Icon: typeof MapIcon }[] = [
  { id: "roadmap", label: "Roadmap", Icon: MapIcon },
  { id: "todos", label: "To-dos", Icon: ListChecks },
  { id: "weekly-goals", label: "Weekly goals", Icon: Target },
  { id: "notes", label: "Notes", Icon: IdCard },
];

export function CreatorMemberOpsCard({ memberId }: { memberId: string }) {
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
          <MemberRoadmapProgressCard memberId={memberId} embedded />
        )}
        {tab === "todos" && <CreatorTodoEditor memberId={memberId} embedded />}
        {tab === "weekly-goals" && (
          <CreatorWeeklyGoalEditor
            memberId={memberId}
            apiPrefix="/api/community/creators"
            orgLabel="community"
            embedded
          />
        )}
        {tab === "notes" && <CreatorInfoCard memberId={memberId} embedded />}
      </div>
    </GlassCard>
  );
}
