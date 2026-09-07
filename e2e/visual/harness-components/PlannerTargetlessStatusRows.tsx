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
 *
 * WHAT THIS SURFACE IS FOR, post-2026-08-03. Do NOT re-add a row-level
 * "Incomplete" marker to satisfy a screenshot of this page, and do not file
 * its absence as a defect. The owner removed that pill — asked twice, "there
 * shouldn't be this incomplete thing... on the rows" — see the directive at
 * `components/posts/PostPlannerTable.tsx`'s row renderer. So the expected
 * capture is three rows with NO marker of any kind, and that is all this page
 * proves: that the pill has not crept back.
 *
 * `PostPlannerTable` prints no status badge at all, so the honest
 * `TARGETLESS_STATUS_LABEL` ("NOT SCHEDULED", `lib/posts/targetless-status.ts`)
 * is NOT visible here — it belongs to the surfaces that do print one
 * (`PostCard`, `PostCalendar`, `app/posts/[id]/page.tsx`) and is judged on
 * their own harnesses. The rows themselves are still caught server-side by
 * `lib/posts/recover-scheduled.ts`'s sweep; only the creator-facing planner
 * marker was dropped.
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
