"use client";

import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";

export default function EditorOverallPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Overall queue</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          All editing work across your assigned students, grouped like the post
          planner.
        </p>
      </div>
      <PlannerViewerBoard
        dataEndpoint="/api/editor/planner"
        viewerRole="EDITOR"
      />
    </div>
  );
}
