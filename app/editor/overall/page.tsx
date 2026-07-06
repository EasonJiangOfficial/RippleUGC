"use client";

import { useMemo } from "react";
import { Film, Layers, Timer, Video } from "lucide-react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { WorkspaceCompactOverview } from "@/components/workspace/dashboard/WorkspaceCompactOverview";
import { formatDurationMs } from "@/components/workspace/dashboard/format";

export default function EditorOverallPage() {
  const buildTiles = useMemo(
    () => (data: unknown) => {
      const p = (data as { performance?: {
        videosEdited: number;
        avgEditMs: number | null;
        inEditingNow: number;
        assignedStudents: number;
      } }).performance;
      return [
        { label: "Videos edited (30d)", value: p?.videosEdited ?? 0, icon: Video },
        {
          label: "Avg edit time",
          value: formatDurationMs(p?.avgEditMs ?? null),
          icon: Timer,
        },
        { label: "In editing now", value: p?.inEditingNow ?? 0, icon: Film },
        { label: "Assigned students", value: p?.assignedStudents ?? 0, icon: Layers },
      ];
    },
    [],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Overall queue</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          All editing work across your assigned students, grouped like the post
          planner.
        </p>
      </div>

      <WorkspaceCompactOverview
        endpoint="/api/editor/performance?period=30d"
        buildTiles={buildTiles}
      />

      <PlannerViewerBoard
        dataEndpoint="/api/editor/planner"
        viewerRole="EDITOR"
      />
    </div>
  );
}
