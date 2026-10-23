import { Suspense } from "react";
import { notFound } from "next/navigation";
import { LeaderRoadmapCheckoffHarness } from "@/e2e/visual/harness-components/LeaderRoadmapCheckoff";

/**
 * Visual-verification harness — leader roadmap check-off
 * (#leader-roadmap-checkoff, 2026-08-15): the REAL `CreatorMemberOpsCard`
 * (leader creator-detail hub) and the REAL `MemberRoadmapView` (member's own
 * roadmap page), fed by e2e/visual/fixtures/leader-roadmap-checkoff.ts.
 * `?view=leader|member`.
 *
 * Gated out of production builds.
 */
export default async function LeaderRoadmapCheckoffHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const view = (await searchParams).view === "member" ? "member" : "leader";

  return (
    <Suspense fallback={null}>
      <LeaderRoadmapCheckoffHarness view={view} />
    </Suspense>
  );
}
