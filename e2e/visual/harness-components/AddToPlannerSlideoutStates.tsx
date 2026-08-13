"use client";

/**
 * Visual harness for the REAL `components/inspiration/AddToPlannerSlideout.tsx`
 * — imported, not copied, so this can never drift from the shipped component
 * (see e2e/visual/README.md's fidelity note, option 3: "real import + stubbed
 * transport", preferred whenever reachable).
 *
 * Verifies the SCRIPT block's move into the right-hand insights column,
 * directly beneath VideoInsightsPanel's POST DETAILS — see
 * AddToPlannerSlideout.tsx's module doc for the full placement history and
 * the owner complaint that drove this move.
 *
 * The real component/tree fetches from THREE endpoints on mount:
 *   - GET /api/campaigns                                (AddToPlannerBody)
 *   - GET /api/inspiration/video/[id]/insights           (VideoInsightsPanel)
 *   - GET /api/inspiration/video/[id]/play?probe=1       (InlineVideoPlayer)
 * All three are answered by a single stubbed `window.fetch`, installed DURING
 * RENDER (a `useState` initializer, not an effect) — React runs a parent's
 * render body before any child's effect, which is exactly when the deepest
 * child (InlineVideoPlayer) fires its first probe. `useReferenceTranscript`'s
 * own POST /api/transcribe is never reached here — that only fires on a
 * button click this harness does not drive.
 *
 * Every fixture item uses `thumbnailUrl: null`, so `selfHealingThumbUrl`
 * resolves to `null` and InlineVideoPlayer never issues a real `<img src>`
 * network request outside the fetch stub. Nothing here ever reaches a real
 * endpoint or the (production) database.
 */
import { useState } from "react";
import { AddToPlannerSlideout } from "@/components/inspiration/AddToPlannerSlideout";
import {
  HARNESS_PLANNER_CASES,
  HARNESS_CAMPAIGNS,
  type HarnessPlannerCaseId,
} from "@/e2e/visual/fixtures/add-to-planner-slideout";

function installStubFetch() {
  const byId = new Map(HARNESS_PLANNER_CASES.map((c) => [c.id, c]));

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : (input as Request).url ?? input,
    );

    if (url.includes("/api/campaigns")) {
      return {
        ok: true,
        status: 200,
        json: async () => HARNESS_CAMPAIGNS,
      } as unknown as Response;
    }

    const insightsMatch = /\/api\/inspiration\/video\/([^/?]+)\/insights/.exec(
      url,
    );
    if (insightsMatch) {
      const found = byId.get(
        decodeURIComponent(insightsMatch[1]) as HarnessPlannerCaseId,
      );
      if (found) {
        return {
          ok: true,
          status: 200,
          json: async () => found.insights,
        } as unknown as Response;
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: "harness: unknown video id" }),
      } as unknown as Response;
    }

    const playMatch = /\/api\/inspiration\/video\/([^/?]+)\/play/.exec(url);
    if (playMatch) {
      // Deliberately terminal + non-retryable (matches the YOUTUBE platform
      // every fixture item uses): no polling timers stay alive while the
      // harness captures a screenshot, and this state is not what this
      // harness is verifying anyway.
      return {
        ok: true,
        status: 200,
        json: async () => ({
          state: "unsupported",
          reason: "no-playable-media-for-YOUTUBE",
        }),
      } as unknown as Response;
    }

    // Any other request (e.g. a manual "Get script" click hitting
    // /api/transcribe, or /api/posts/draft from the Add button) is not
    // driven by this harness — deny loudly rather than silently succeeding,
    // so a gap here shows up as an obvious error rather than a quiet pass.
    return {
      ok: false,
      status: 404,
      json: async () => ({ error: "harness: unstubbed endpoint" }),
    } as unknown as Response;
  }) as typeof fetch;
}

export function AddToPlannerSlideoutStates({
  caseId,
}: {
  caseId: HarnessPlannerCaseId;
}) {
  // useState's initializer runs exactly once, during the first render of this
  // parent — before AddToPlannerSlideout (or any of its fetch-driven
  // children) mounts or fires an effect.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  const activeCase =
    HARNESS_PLANNER_CASES.find((c) => c.id === caseId) ??
    HARNESS_PLANNER_CASES[0];

  // `item` non-null is what opens the panel — no click needed to reach the
  // open state this harness exists to capture.
  return <AddToPlannerSlideout item={activeCase.item} onClose={() => {}} />;
}
