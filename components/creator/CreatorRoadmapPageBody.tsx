"use client";

import { Map as MapIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * The body of /roadmap, split out from the page for ONE reason: the visual
 * harness (`/review/harness/creator-roadmap-home`) renders THIS, so the
 * screenshots that verify the page are of the page, not of a recreation that
 * drifts. See e2e/visual/README.md on why a hand-copied harness is the failure
 * mode worth designing against.
 *
 * The page itself keeps the parts a harness cannot have: the session, the
 * acting-user resolution and the database read.
 *
 * ⚠️ "use client" IS LOAD-BEARING, and tsc does not catch its absence. This
 * passes `MapIcon` — a component FUNCTION — into `PageHeader`, which is a
 * client component. From a SERVER component that is an unserializable prop and
 * the page dies at runtime with "Functions cannot be passed directly to Client
 * Components", inside an error boundary, with a clean type-check. Found by the
 * visual harness, which is the only gate that actually renders this.
 *
 * Nothing is lost by it: `roadmap` arrives already resolved as plain JSON from
 * the server page, so this boundary does no fetching and no waiting.
 */
export function CreatorRoadmapPageBody({
  roadmap,
}: {
  roadmap: CreatorOnboardingRoadmap;
}) {
  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <PageHeader
        className="mb-8"
        icon={MapIcon}
        title="Your roadmap"
        description="Everything to set up on Ripple, in order. This page stays here once you're done."
      />
      {/* `alwaysShow` is what stops the card deleting itself on completion —
          the whole reason this route exists. Non-compact, so finished steps
          stay listed rather than collapsing to a single line. */}
      <CreatorOnboardingRoadmapCard alwaysShow initialRoadmap={roadmap} />
    </div>
  );
}
