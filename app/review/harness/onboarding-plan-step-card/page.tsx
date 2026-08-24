import { notFound } from "next/navigation";
import { OnboardingRoadmapCardCopy } from "@/e2e/visual/harness-components/OnboardingRoadmapCardCopy";

/**
 * Visual-verification harness — the reworded "plan" step copy ("Open your
 * planner" / "Visit the planner — Ripple lines up your first few days
 * automatically.") in the REAL onboarding roadmap card.
 *
 * Gated out of production builds.
 */
export default function OnboardingPlanStepCardHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-2xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: onboarding roadmap card — reworded &quot;plan&quot; step
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            The &quot;plan&quot; step is the current/next step here (UGC deal +
            accounts done, nothing planned yet) so its new title and
            description both render. Judge wrapping/truncation at both
            viewports.
          </p>
        </div>
        <OnboardingRoadmapCardCopy />
      </div>
    </div>
  );
}
