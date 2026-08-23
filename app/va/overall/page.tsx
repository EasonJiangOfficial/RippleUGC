"use client";

import { useMemo } from "react";
import { CalendarClock, Flame, Percent, Users } from "lucide-react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { WorkspaceCompactOverview } from "@/components/workspace/dashboard/WorkspaceCompactOverview";
import type { WorkspaceOverviewTile } from "@/components/workspace/dashboard/types";

function formatRate(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return "—";
  return `${Math.round(rate * 100)}%`;
}

export default function VaOverallPage() {
  const buildTiles = useMemo(
    () => (data: unknown): WorkspaceOverviewTile[] => {
      const p = (data as { performance?: {
        warmupCompleted: number;
        warmupTodayTotal: number;
        warmupTodayDone: number;
        assignedCreators: number;
      } }).performance;
      const todayTotal = p?.warmupTodayTotal ?? 0;
      const todayDone = p?.warmupTodayDone ?? 0;
      return [
        {
          label: "Warmups done (30d)",
          value: p?.warmupCompleted ?? 0,
          icon: Flame,
          colorClass: "text-[var(--color-warning)]",
        },
        {
          label: "Today",
          value: todayTotal > 0 ? `${todayDone}/${todayTotal}` : "—",
          icon: Flame,
          colorClass: "text-[var(--color-warning)]",
        },
        { label: "Assigned creators", value: p?.assignedCreators ?? 0, icon: Users },
        {
          label: "Completion rate",
          value: formatRate(todayTotal > 0 ? todayDone / todayTotal : null),
          icon: Percent,
          colorClass: "text-[var(--color-success)]",
        },
        {
          label: "Upcoming posts",
          value: 0,
          icon: CalendarClock,
        },
      ].slice(0, 4);
    },
    [],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Overall queue</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          All handed-off posts across your assigned students, grouped like the
          Auto Poster.
        </p>
      </div>

      <WorkspaceCompactOverview
        endpoint="/api/va/performance?period=30d"
        buildTiles={buildTiles}
      />

      <PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />
    </div>
  );
}
