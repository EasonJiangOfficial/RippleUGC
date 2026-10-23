"use client";

import { useState } from "react";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * The sequential roadmap's states, WITHOUT a database.
 *
 * `CreatorStepVideo` fetches its signed url from
 * `/api/creator/onboarding-roadmap/steps/[stepId]/video/play`, which needs a
 * session, a platform-org lesson and a stored `LessonProgress` row. None of
 * that exists on a review harness, so the fetch is stubbed here — exactly the
 * technique `e2e/visual/harness-components/OnboardingRoadmapCardCopy.tsx`
 * already uses for the roadmap fetch itself.
 *
 * ⚠️ THE STUB IS SCOPED TO THE THREE VIDEO ROUTES AND THE COMPLETE ROUTE.
 * Everything else still hits the real `window.fetch`, so a harness page cannot
 * silently pass while the app's own calls are broken.
 */

/** A short, real asset so the player renders a first frame and can be scrubbed. */
const SAMPLE_VIDEO = "/landing/interludes/posting.mp4";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

function installStubFetch(roadmapRef: CreatorOnboardingRoadmap) {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/rollout-seen")) return jsonResponse({ ok: true });
    if (url.includes("/video/play")) {
      return jsonResponse({
        url: SAMPLE_VIDEO,
        durationSec: 12,
        lastPositionSec: 0,
        maxPositionSec: 0,
        finished: false,
        required: true,
      });
    }
    if (url.includes("/video/progress")) {
      return jsonResponse({ finished: false, lastPositionSec: 0, maxPositionSec: 0, canFinish: false });
    }
    if (url.includes("/video/finish")) {
      return jsonResponse({ finished: true, alreadyFinished: false });
    }
    if (url.includes("/complete")) {
      return jsonResponse({ completed: true, alreadyCompleted: false });
    }
    // The card re-fetches the roadmap after a finish or a check-off. Without a
    // stub that call 401s and the card renders nothing, which would look like a
    // crash rather than a harness with no session.
    if (url.includes("/api/creator/onboarding-roadmap")) {
      return jsonResponse(roadmapRef);
    }
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function HarnessRoadmap({ roadmap }: { roadmap: CreatorOnboardingRoadmap }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(roadmap);
    return null;
  });
  return <CreatorRoadmapPageBody roadmap={roadmap} />;
}
