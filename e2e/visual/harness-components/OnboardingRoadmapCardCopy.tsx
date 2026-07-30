"use client";

/**
 * Visual harness for the REAL `components/creator/CreatorOnboardingRoadmapCard.tsx`
 * — proving the reworded "plan" step copy ("Open your planner" / "Visit the
 * planner — Ripple lines up your first few days automatically.") renders
 * cleanly in the actual card: no truncation, no odd wrapping, and the
 * strikethrough/description layout still reads naturally next to its
 * completed siblings.
 *
 * The card drives itself entirely off `useCreatorOnboardingRoadmap`, which
 * fetches `/api/creator/onboarding-roadmap` — stubbed here with a fixture
 * built from the REAL `buildCreatorOnboardingRoadmap`, so the copy shown can
 * never drift from the shipped strings (same stub-fetch-during-render
 * technique as OrgResourcesLibraryHarness.tsx).
 */
import { useState } from "react";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import { PLAN_STEP_CURRENT_ROADMAP } from "@/e2e/visual/fixtures/onboarding-roadmap-copy";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch() {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/creator/onboarding-roadmap")) {
      return jsonResponse(PLAN_STEP_CURRENT_ROADMAP);
    }
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function OnboardingRoadmapCardCopy() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <div className="max-w-md">
      <CreatorOnboardingRoadmapCard />
    </div>
  );
}
