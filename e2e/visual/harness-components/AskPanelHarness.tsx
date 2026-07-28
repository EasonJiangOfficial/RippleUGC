"use client";

import { useState } from "react";
import { AskPanel } from "@/components/inspiration/AskPanel";
import type {
  HarnessAskCampaign,
  HarnessAskNiche,
} from "@/e2e/visual/fixtures/ask-suggestions";

/**
 * Visual-verification harness for the REAL `components/inspiration/AskPanel`
 * — not a copy. Proves the contextual suggestion chips (campaign-level,
 * niche-level, general — see components/inspiration/ask-shared.tsx's
 * `buildAskSuggestions`).
 *
 * AskPanel now fetches GET /api/campaigns and GET /api/inspiration/niches on
 * mount, both Pro-gated / DB-backed; `.env.local` in this repo points at
 * PRODUCTION, so those requests must never reach the server. Same pattern as
 * TrendingNowHarness.tsx: `window.fetch` is stubbed for those two endpoints
 * (plus the ask-history list, in case a click ever opens the drawer) inside
 * a `useState` initialiser so the stub is in place before AskPanel's mount
 * effect fires. Every other request passes through untouched.
 *
 * Passing `campaigns: []` and `niches: []` reproduces the general-only
 * fallback (zero campaigns AND zero niches) without needing a second fetch
 * failure path — buildAskSuggestions treats "loaded empty" and "never
 * loaded" identically, both are just empty tier inputs.
 */
export function AskPanelHarness({
  campaigns,
  niches,
}: {
  campaigns: HarnessAskCampaign[];
  niches: HarnessAskNiche[];
}) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const original = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.includes("/api/campaigns")) {
        return new Response(JSON.stringify(campaigns), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/inspiration/niches")) {
        return new Response(JSON.stringify({ niches }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/inspiration/ask")) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="mx-auto max-w-4xl p-6">
      <AskPanel />
    </div>
  );
}
