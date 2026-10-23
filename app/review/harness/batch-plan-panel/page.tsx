import { notFound } from "next/navigation";
import {
  BatchPlanPanelHarness,
  type HarnessGate,
  type HarnessRun,
} from "@/e2e/visual/harness-components/BatchPlanPanelHarness";

/**
 * Visual-verification harness — the batch-plan composer panel.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed transport only — never a live query, never an
 * upload.
 *
 * `?gate=ready|loading|capped` picks the day-cap answer, because the thing
 * this feature exists to get right is SITUATIONAL: an uncapped plan, an
 * allowance still in flight, and a creator with two posts left are three
 * different screens. The panel WARNS on the plan screen rather than refusing
 * on the source screen, and an in-flight allowance is never read as "0 left" —
 * so `capped` is the only one of the three that renders a cap line at all.
 * `?run=ok|slow|fail|partial` picks what the run does, so mid-flight progress,
 * a finished run with a retry, and a PARTIAL success (which must never read as
 * a failure) are all reachable frames.
 */
export default async function BatchPlanPanelHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ gate?: string; run?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { gate, run } = await searchParams;
  const gateName: HarnessGate =
    gate === "loading" || gate === "capped" ? gate : "ready";
  const runName: HarnessRun =
    run === "slow" || run === "fail" || run === "partial" ? run : "ok";

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <BatchPlanPanelHarness gate={gateName} run={runName} />
    </div>
  );
}
