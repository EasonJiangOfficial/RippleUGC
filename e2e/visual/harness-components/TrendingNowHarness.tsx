"use client";

import { useState } from "react";
import { TrendingNowSection } from "@/components/inspiration/TrendingNowSection";
import type { HarnessTrendingItem } from "@/e2e/visual/fixtures/trending-now";

/**
 * Visual-verification harness for the REAL
 * `components/inspiration/TrendingNowSection.tsx` — not a copy.
 *
 * That component owns its own data fetch (`GET /api/inspiration/trending`),
 * which is Pro-gated and hits the database; `.env.local` in this repo points
 * at PRODUCTION, so the harness must never let that request reach the server.
 * Instead of the README's "faithful recreation" fallback — which drifts from
 * the real markup the moment anyone edits the real file — this stubs
 * `window.fetch` for that one endpoint and renders the genuine component.
 *
 * WHY THE STUB IS INSTALLED IN A `useState` INITIALISER: it must be in place
 * before `TrendingNowSection`'s `useEffect` runs. React runs ALL renders
 * before ANY effect, and a `useState` initialiser runs during this parent's
 * first render — strictly before the child mounts, let alone its effect. A
 * `useEffect` here would be too late (child effects fire before parent
 * effects), and a module-scope patch would depend on import order.
 *
 * Every other request is passed through to the original `fetch` untouched.
 */
export function TrendingNowHarness({
  items,
  selectedNicheName = null,
}: {
  items: HarnessTrendingItem[];
  selectedNicheName?: string | null;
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
      if (url.includes("/api/inspiration/trending")) {
        return new Response(JSON.stringify({ items }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="mx-auto max-w-6xl p-6">
      <TrendingNowSection
        selectedNiche={null}
        selectedNicheName={selectedNicheName}
      />
    </div>
  );
}
