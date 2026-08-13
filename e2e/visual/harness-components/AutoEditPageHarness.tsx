"use client";

/**
 * Visual harness for the REAL `components/auto-edit/AutoEditPageView.tsx`.
 *
 * ⚠️ A DIFFERENT SEAM FROM `PostEditRequestPanelHarness`. That component takes
 * every input as a prop and owns no transport; `AutoEditPageView` owns its
 * OWN fetch (the same shape `PostEditRequestSection.tsx` uses) because this
 * page has no natural "owning" transport component the way one planner row
 * does. So the harness stubs `window.fetch` for the one GET this page makes
 * (`/api/editing/requests`) and mounts the SHIPPED component unmodified —
 * still the real component, still nothing hand-copied, just a different seam
 * than a props-only one.
 *
 * Mutating calls (download, add-to-planner, send) are left UNSTUBBED and will
 * fail against a real fetch to a dev server with no session — which is fine:
 * this harness exists to photograph the READ states, not to drive a live
 * write.
 */
import { useEffect, useState } from "react";
import { AutoEditPageView } from "@/components/auto-edit/AutoEditPageView";
import {
  CAMPAIGNS,
  DELIVERIES_REQUESTS,
  FUNDED_GATE,
  LITE_GATE,
} from "@/e2e/visual/fixtures/auto-edit";

export type AutoEditPageCase = "deliveries" | "empty" | "upload" | "lite";

export function AutoEditPageHarness({ kase }: { kase: AutoEditPageCase }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const gate = kase === "lite" ? LITE_GATE : FUNDED_GATE;
    const requests = kase === "empty" || kase === "upload" ? [] : DELIVERIES_REQUESTS;
    const originalFetch = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/editing/requests") && (!init || init.method === undefined)) {
        return new Response(
          JSON.stringify({ gate, requests, campaigns: CAMPAIGNS }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return originalFetch(input, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = originalFetch;
    };
  }, [kase]);

  if (!ready) return null;
  return <AutoEditPageView initialTab={kase === "upload" ? "send" : "deliveries"} />;
}
