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
 *
 * ⬅️ 2026-08-31. Two additions, both so the page can be SEEN in the states it
 * actually ships in:
 *   • `/api/credits/ledger` is stubbed too. It was falling through to the real
 *     route, which 401s outside a session, so every capture of this page
 *     showed the statement's error panel rather than the statement.
 *   • `?plan=admin` renders the ADMIN branch. That is the branch the owner
 *     screenshotted and called a dead end, and it was unreachable here.
 */
import { useState } from "react";
import CreditsPage from "@/app/credits/page";
import { CREDIT_PACKS, toPublicPack } from "@/lib/credits/packs";
import { CREDIT_BALANCE_FIXTURES } from "@/e2e/visual/fixtures/credits-balance";

const ADMIN_BALANCE = { metered: false, unlimited: true, plan: "ADMIN" };

/** A few plausible rows so the statement is judged full rather than empty. */
const LEDGER = {
  metered: true,
  hasMore: false,
  entries: [
    {
      id: "l1",
      type: "TOPUP",
      amountCredits: 300,
      balanceAfterCredits: 340,
      label: "Creator pack",
      action: null,
      unitCount: null,
      memo: null,
      cycleKey: "2026-08",
      createdAt: "2026-08-30T10:04:00.000Z",
      manual: false,
    },
    {
      id: "l2",
      type: "DEBIT",
      amountCredits: -4,
      balanceAfterCredits: 40,
      label: "Edit request",
      action: "EDIT",
      unitCount: 1,
      memo: null,
      cycleKey: "2026-08",
      createdAt: "2026-08-29T16:22:00.000Z",
      manual: false,
    },
    {
      id: "l3",
      type: "DEBIT",
      amountCredits: -1.5,
      balanceAfterCredits: 44,
      label: "Premium post",
      action: "PREMIUM_POST",
      unitCount: 3,
      memo: null,
      cycleKey: "2026-08",
      createdAt: "2026-08-29T09:10:00.000Z",
      manual: false,
    },
  ],
};

function installStubFetch(admin: boolean) {
  const real = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/credits/balance")) {
      return new Response(
        JSON.stringify(admin ? ADMIN_BALANCE : CREDIT_BALANCE_FIXTURES.healthy),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/api/credits/ledger")) {
      return new Response(JSON.stringify(LEDGER), {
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
    if (typeof window !== "undefined") {
      installStubFetch(
        new URLSearchParams(window.location.search).get("plan") === "admin",
      );
    }
    return null;
  });

  return <CreditsPage />;
}
