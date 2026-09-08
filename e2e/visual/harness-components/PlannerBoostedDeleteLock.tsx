"use client";

/**
 * Visual harness for the REAL `components/posts/PostPlannerTable.tsx` — the
 * boosted change freeze on the row's delete (X) control.
 *
 * Imported, not copied (fidelity level 3), so what is screenshotted is the
 * shipped row exactly. The table drives itself off `fetch` (`/api/campaigns`
 * then `/api/posts`), so the stub is installed DURING RENDER via `useState`'s
 * once-only initializer: React runs a parent's render body before any child
 * effect, and the table fires both requests from a mount effect.
 *
 * ⚠️ THE X IS HOVER-REVEALED. Nothing is visible in a resting screenshot; the
 * capture script hovers each row first (see `capture.ts`, slug
 * `planner-boosted-delete-lock`). That is deliberate — driving the real control
 * proves the state, where feeding a different fixture would only prove the
 * fixture renders.
 */
import { useState } from "react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { defaultPlannerConfig } from "@/lib/planner/properties";
import type { PlannerView } from "@/lib/planner/view-control";
import {
  LOCK_CAMPAIGNS,
  lockHarnessPosts,
} from "@/e2e/visual/fixtures/planner-boosted-delete-lock";

function installStubFetch() {
  const posts = lockHarnessPosts();
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const json = (body: unknown) => {
      const text = JSON.stringify(body);
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => body,
        text: async () => text,
      } as unknown as Response;
    };
    if (url.includes("/api/campaigns")) return json(LOCK_CAMPAIGNS);
    if (url.includes("/api/planner/properties")) return json({ config: defaultPlannerConfig(), values: {}, revision: 0 });
    if (url.includes("/api/posts")) return json(posts);
    // A stray mutation resolves empty rather than rejecting, so a mis-click can
    // never blow up the screenshot.
    return json({});
  }) as typeof fetch;
}

export function PlannerBoostedDeleteLock() {
  const [view, setView] = useState<PlannerView>("list");
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <PostPlannerTable view={view} onViewChange={setView} onRowClick={() => {}} />;
}
