"use client";

/**
 * Visual harness for the REAL `app/admin/components/AdminInspirationTab.tsx`
 * — imported, not copied, so this cannot drift from the shipped admin UI.
 * (Fidelity level 3 in e2e/visual/README.md, the preferred one.)
 *
 * `AdminInspirationTab` takes NO props and drives itself entirely off `fetch`,
 * so the only thing between it and a screenshot is the network. This wrapper
 * installs a deterministic stub `fetch` that answers off the URL, then clicks
 * into the requested sub-view.
 *
 * The stub is installed DURING RENDER (via `useState`'s once-only initializer,
 * the same trick InlineVideoPlayerStates.tsx uses) because React runs a
 * parent's render body before any child effect — and the tab fires its niche,
 * review-count and popular-creator fetches from mount effects.
 *
 * Nothing here reaches a database: the admin routes are never called, and this
 * whole route tree 404s under NODE_ENV=production.
 */
import { useEffect, useState } from "react";
import AdminInspirationTab from "@/app/admin/components/AdminInspirationTab";
import {
  allCreatorsResponse,
  campaignsResponse,
  nichesResponse,
  popularCreatorsResponse,
  reviewQueueEmpty,
  reviewQueuePopulated,
  trendingFormatsResponse,
} from "@/e2e/visual/fixtures/admin-curation";

/** Which sub-view to screenshot, and whether the queue has anything in it. */
export type HarnessView =
  | "popular"
  | "all-creators"
  | "review"
  | "review-empty";

function installStubFetch(view: HarnessView) {
  const reviewBody =
    view === "review-empty" ? reviewQueueEmpty : reviewQueuePopulated;

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    // `readAdminApiResponse` reads the body with `res.text()` and parses it
    // itself (so it can surface a non-JSON error page), while the simpler call
    // sites use `res.json()`. The stub has to answer BOTH, plus the headers
    // lookup that helper does — a bare `{ json }` object renders the tab's
    // "Couldn't load creators: res.text is not a function" error state.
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

    // Order matters: the review path is a prefix-sibling of the popular path,
    // so it has to be tested first.
    if (url.includes("/api/admin/inspiration/popular-review")) {
      return json(reviewBody);
    }
    if (url.includes("/api/admin/inspiration/popular")) {
      return json(popularCreatorsResponse);
    }
    if (url.includes("/api/admin/niches")) return json(nichesResponse);
    if (url.includes("/api/admin/campaigns")) return json(campaignsResponse);
    if (url.includes("/api/admin/creators")) return json(allCreatorsResponse);
    if (url.includes("/api/admin/trending-formats")) {
      return json(trendingFormatsResponse);
    }
    // Anything else (a mutation from a mis-click) resolves empty rather than
    // rejecting, so a stray click can never blow up the screenshot.
    return json({});
  }) as typeof fetch;
}

/** The sub-view switcher's visible label for each harness view. */
const TAB_LABEL: Record<HarnessView, string> = {
  popular: "Popular Creators",
  "all-creators": "All Creators",
  review: "To review",
  "review-empty": "To review",
};

export function AdminCurationSurfaces({ view }: { view: HarnessView }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(view);
    return null;
  });

  // The tab owns its sub-view in local state with no prop to seed it, so the
  // harness drives it the way a user would — by clicking the switcher. Done in
  // an effect (after mount) and matched on the button's text.
  useEffect(() => {
    const label = TAB_LABEL[view];
    const target = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim().startsWith(label),
    );
    target?.click();
  }, [view]);

  return <AdminInspirationTab />;
}
