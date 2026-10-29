"use client";

import { useState } from "react";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";
import { TRENDING_FULL } from "@/e2e/visual/fixtures/trending-now";
import { HARNESS_POPULAR_CREATOR_CARDS } from "@/e2e/visual/fixtures/popular-creator-cards";

/**
 * The REAL Inspiration page with `window.fetch` stubbed for every route it
 * reads, so the deal filter can be captured without a database (same pattern
 * as e2e/visual/harness-components/TrendingNowHarness.tsx: the stub goes in a
 * `useState` initialiser so it is in place before any child effect runs).
 *
 * Fixture deals:
 *   - "Phrasly"   (deal-a): popular creators attached, trends and formats.
 *   - "Gym reels" (deal-b): nobody attached and no niche, so every section is
 *     its empty state.
 */
const DEALS = [
  { id: "deal-a", name: "Phrasly", brand: { orgType: "BRAND" } },
  { id: "deal-b", name: "Gym reels", brand: null },
  { id: "deal-c", name: "Back to school 2026", brand: null },
];

const NICHES = [
  {
    id: "n-study",
    name: "Study",
    popularCreatorCount: 14,
    trendingFormatCount: 3,
  },
  {
    id: "n-fit",
    name: "Fitness",
    popularCreatorCount: 9,
    trendingFormatCount: 2,
  },
  {
    id: "n-fin",
    name: "Finance",
    popularCreatorCount: 6,
    trendingFormatCount: 1,
  },
  {
    id: "n-tech",
    name: "Tech",
    popularCreatorCount: 11,
    trendingFormatCount: 2,
  },
  {
    id: "n-food",
    name: "Food",
    popularCreatorCount: 4,
    trendingFormatCount: 0,
  },
];

const RECENT = new Date(Date.now() - 2 * 86_400_000).toISOString();

const FORMATS = [
  {
    id: "fmt-1",
    name: "Three tools in thirty seconds",
    description: "A fast list of tools, one cut per tool, the payoff first.",
    currentNicheIds: ["n-study"],
    experimentalNicheIds: [],
    trendingSince: RECENT,
    exampleVideos: [],
  },
  {
    id: "fmt-2",
    name: "POV: the moment it clicks",
    description: "A first-person reveal that lands the hook in one line.",
    currentNicheIds: ["n-study"],
    experimentalNicheIds: [],
    trendingSince: RECENT,
    exampleVideos: [],
  },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function DealFilterHarness() {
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
      const path = url.replace(/^https?:\/\/[^/]+/, "");
      const emptyDeal = path.includes("campaignId=deal-b");
      if (path === "/api/user/plan") {
        return json({ inspirationAvailable: true });
      }
      if (path === "/api/inspiration/niches") return json({ niches: NICHES });
      if (path === "/api/campaigns?excludeCommunities=1") return json(DEALS);
      if (/^\/api\/campaigns\/[^/]+\/inspiration/.test(path)) {
        return json({ sources: [], videos: [], sameCampaignCreators: [] });
      }
      if (path.startsWith("/api/inspiration/trending-formats")) {
        return emptyDeal
          ? json({ formats: [], nicheId: null })
          : json({ formats: FORMATS, nicheId: "n-study" });
      }
      if (path.startsWith("/api/inspiration/format-rankings")) {
        return json({ rankings: [] });
      }
      if (path.startsWith("/api/inspiration/trending")) {
        return json({ items: emptyDeal ? [] : TRENDING_FULL.slice(0, 8) });
      }
      if (path.startsWith("/api/inspiration/popular-creators")) {
        return json({
          creators: emptyDeal ? [] : HARNESS_POPULAR_CREATOR_CARDS,
        });
      }
      // Nothing else on this page may reach the dev server's database.
      if (path.startsWith("/api/")) return json({ error: "harness" }, 404);
      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return <InspirationCreatorsPage />;
}
