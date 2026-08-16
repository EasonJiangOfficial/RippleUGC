"use client";

import { Map as MapIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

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
      <CreatorOnboardingRoadmapCard alwaysShow initialRoadmap={roadmap} />
    </div>
  );
}
