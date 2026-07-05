"use client";

import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";

export default function VaOverallPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Overall queue</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          All handed-off posts across your assigned students, grouped like the
          post planner.
        </p>
      </div>
      <PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />
    </div>
  );
}
