import { notFound } from "next/navigation";
import { OnboardingLockedNavCopy } from "@/e2e/visual/harness-components/OnboardingLockedNavCopy";

/**
 * Visual-verification harness — the REAL Sidebar's "Analytics" nav item,
 * locked by the "plan" step, showing `navLockReason`'s
 * `Locked — ${step.title} to unlock` sentence with the new title.
 *
 * Gated out of production builds.
 */
export default function OnboardingPlanStepLockedNavHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return <OnboardingLockedNavCopy />;
}
