"use client";

/**
 * Visual harness for task #129 — the REAL `components/posts/PostPlannerTable.tsx`
 * showing the targetless-row display fix. Imported, not copied (fidelity
 * level 3 in `e2e/visual/README.md`), so what is screenshotted is the shipped
 * grid.
 *
 * The table drives itself entirely off `fetch` (`/api/campaigns` then
 * `/api/posts`), so the stub is installed DURING RENDER via `useState`'s
 * once-only initializer.
 *
 * Nothing here reaches a database, and the whole route tree 404s under
 * NODE_ENV=production.
 */
import { useState } from "react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import {
  PLANNER_CAMPAIGNS,
  PLANNER_POSTS,
} from "@/e2e/visual/fixtures/planner-targetless-status";

function installStubFetch() {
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

    if (url.includes("/api/campaigns")) return json(PLANNER_CAMPAIGNS);
    if (url.includes("/api/posts/")) return json({});
    if (url.includes("/api/posts")) return json(PLANNER_POSTS);
    return json({});
  }) as typeof fetch;
}

export function PlannerTargetlessStatusRows() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <PostPlannerTable onRowClick={() => {}} />;
}
