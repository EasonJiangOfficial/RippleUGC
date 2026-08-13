/**
 * Fixture roadmap for the onboarding-roadmap "plan" step copy harness.
 *
 * Built with the REAL `buildCreatorOnboardingRoadmap` (not hand-typed step
 * objects) so the harness can never drift from the actual title/description
 * strings shipped in lib/creator/onboarding-roadmap-shared.ts.
 */
import { buildCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * Campaign + accounts done, drive skipped (FREE plan), "plan" step is the
 * current/next step (not yet completed) — this is exactly the state that
 * shows the new "plan" step's title AND description in the roadmap card
 * (only the current step's description renders), and locks every
 * plan-gated nav item (Analytics, Inspiration, Referrals, ...).
 */
export const PLAN_STEP_CURRENT_ROADMAP = buildCreatorOnboardingRoadmap(
  {
    campaignCount: 1,
    driveLinked: false,
    accountCount: 1,
    plannedPostCount: 0,
    publishedPostCount: 0,
    requiresDrive: false,
  },
  "FREE",
);
