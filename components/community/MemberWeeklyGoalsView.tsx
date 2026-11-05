"use client";

import { MyWeeklyGoalsCard } from "./MyWeeklyGoalsCard";
import { MemberAssignedWeeklyGoalsView } from "./MemberAssignedWeeklyGoalsView";

export function MemberWeeklyGoalsView({ communityId }: { communityId: string }) {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          From your coach
        </h3>
        <MemberAssignedWeeklyGoalsView communityId={communityId} />
      </div>
      <div>
        <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          Your personal goals
        </h3>
        <MyWeeklyGoalsCard />
      </div>
    </div>
  );
}
