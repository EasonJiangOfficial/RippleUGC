"use client";

/**
 * Visual harness for the REAL `components/posts/PostPlannerTable.tsx` — the
 * "Ripple rows" the owner's review-link ruling is about. Imported, not copied
 * (fidelity level 3 in `e2e/visual/README.md`), so what is screenshotted is the
 * shipped grid: the same 6-column layout, the same brand-colour left edge, the
 * same marker stack the review link now joins.
 *
 * That fidelity is the point here. The copy button is revealed by the ROW's
 * `group` hover, not by a wrapper of its own, so a hand-built row would prove
 * nothing about whether the reveal actually fires — only the real row can.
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
} from "@/e2e/visual/fixtures/planner-review-link";

/** What the stubbed re-mint hands back — a different token from any fixture. */
const MINTED_TOKEN = "5c1e0a7b93d64f28ae05c7b1f36d9024";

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

    // `/api/posts/...` sub-paths (ensure-daily, rebalance-sort-order) are
    // prefix-siblings of the list, so the list has to be matched last.
    if (url.includes("/api/campaigns")) return json(PLANNER_CAMPAIGNS);
    // The creator's re-mint. A row whose 7 days lapsed asks for a fresh link
    // when its copy button is pressed, so the harness has to answer it or the
    // "copy an expired row" screenshot would capture the failure state.
    if (url.includes("/review-link")) {
      return json({
        reviewLink: {
          state: "ACTIVE",
          url: `https://app.rippleugc.com/review/${MINTED_TOKEN}`,
          expiresAt: "2099-08-09T12:00:00.000Z",
        },
        outcome: "ROTATED",
      });
    }
    if (url.includes("/api/posts/")) return json({});
    if (url.includes("/api/posts")) return json(PLANNER_POSTS);
    // A stray mutation resolves empty rather than rejecting, so a mis-click can
    // never blow up the screenshot.
    return json({});
  }) as typeof fetch;
}

export function PlannerReviewLinkRows() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <PostPlannerTable onRowClick={() => {}} />;
}
