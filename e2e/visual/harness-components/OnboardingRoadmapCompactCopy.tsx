"use client";

import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * THE DENSE PLACEMENT of the onboarding card — the one a workspace column gets
 * beside everything else, not the /roadmap page.
 *
 * Owner, 2026-09-04: *"I don't want the onboarding thing to look kind of
 * bloated."* So compact names the CURRENT step and links to it: no accordion,
 * no video, no list of what is still locked. This harness exists so that claim
 * can be LOOKED at next to the full page, at both widths.
 *
 * ⛳ IT LIVES UNDER e2e/, NOT app/, ON PURPOSE. `lib/creator/__tests__/
 * publish-never-gates.test.ts` greps `app components` for
 * `<CreatorOnboardingRoadmapCard` and asserts exactly ONE product file mounts
 * it — the rule that stopped two stacked onboarding lists on one screen. A
 * harness route must not become the second site, so (exactly as
 * `OnboardingRoadmapCardCopy.tsx` already does for the plan-step harness) the
 * mount sits in this directory and the route imports the component.
 */
export function OnboardingRoadmapCompactCopy({
  roadmap,
}: {
  roadmap: CreatorOnboardingRoadmap;
}) {
  return (
    <div className="mx-auto max-w-sm px-6 py-8">
      <CreatorOnboardingRoadmapCard compact alwaysShow initialRoadmap={roadmap} />
    </div>
  );
}
