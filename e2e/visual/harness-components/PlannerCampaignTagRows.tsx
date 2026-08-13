"use client";

/**
 * Visual harness for the REAL `components/posts/PostPlannerTable.tsx` —
 * the campaign-name tag restored on each row (owner, 2026-08-12: "put back
 * the tag of what campaign the vid belongs to"). Imported, not copied
 * (fidelity level 3 in `e2e/visual/README.md`), so what is screenshotted is
 * the shipped row exactly.
 *
 * The table drives itself entirely off `fetch` (`/api/campaigns` then
 * `/api/posts`), so the stub is installed DURING RENDER via `useState`'s
 * once-only initializer: React runs a parent's render body before any child
 * effect, and the table fires both requests from a mount effect.
 *
 * Nothing here reaches a database, and the whole route tree 404s under
 * NODE_ENV=production.
 */
import { useState } from "react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import {
  PLANNER_CAMPAIGNS,
  PLANNER_POSTS,
} from "@/e2e/visual/fixtures/planner-campaign-tag";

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
    if (url.includes("/api/posts")) return json(PLANNER_POSTS);
    // A stray mutation resolves empty rather than rejecting, so a mis-click
    // can never blow up the screenshot.
    return json({});
  }) as typeof fetch;
}

export function PlannerCampaignTagRows() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <PostPlannerTable onRowClick={() => {}} />;
}
