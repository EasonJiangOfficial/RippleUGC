"use client";

/**
 * Visual harness for the REAL `/credits` page (`app/credits/page.tsx`) —
 * imported, never copied, so this can never drift from the shipped page.
 *
 * `CreditsPageInner` fetches `GET /api/credits/balance` and
 * `GET /api/credits/packs` on mount and is otherwise self-contained (the
 * slider math runs client-side through `estimateCredits`/`priceCredits`). So
 * the only thing standing between the real page and a screenshot is stubbing
 * those two requests — same shape as `InlineVideoPlayerStates.tsx`: the stub
 * is installed DURING RENDER (a `useState` initializer), because React runs
 * this wrapper's render body before the page's own mount effect fires.
 *
 * `packs` comes straight from `CREDIT_PACKS`/`toPublicPack` — the real table
 * `packBlurb` derives its blurbs from — rather than a hand-typed fixture, so
 * this harness cannot show a pack blurb that disagrees with what the page
 * would actually render.
 */
import { useState } from "react";
import CreditsPage from "@/app/credits/page";
import { CREDIT_PACKS, toPublicPack } from "@/lib/credits/packs";
import { CREDIT_BALANCE_FIXTURES } from "@/e2e/visual/fixtures/credits-balance";

function installStubFetch() {
  const real = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/credits/balance")) {
      return new Response(JSON.stringify(CREDIT_BALANCE_FIXTURES.healthy), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/credits/packs")) {
      return new Response(
        JSON.stringify({
          purchasable: true,
          packs: CREDIT_PACKS.map(toPublicPack),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return real(input as RequestInfo, init);
  }) as typeof window.fetch;
}

export function CreditsPageStates() {
  // The initializer runs exactly once, during this wrapper's first render —
  // before the real CreditsPage child mounts and fires its fetches.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <CreditsPage />;
}
