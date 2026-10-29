"use client";

import { useState } from "react";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";
import { TRENDING_FULL } from "@/e2e/visual/fixtures/trending-now";
import { HARNESS_POPULAR_CREATOR_CARDS } from "@/e2e/visual/fixtures/popular-creator-cards";
import { inspirationDealLabel } from "@/lib/inspiration/campaign-selector";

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
 *   - BRAND_DEALS: 15 live brand deals on Ripple the viewer is not in
 *     (GET /api/inspiration/deals), more than fit, so the popup's height cap
 *     and scrolling show. Production has ~27, all standalone (no brand).
 */
const DEALS = [
  { id: "deal-a", name: "Phrasly", brand: { orgType: "BRAND", brandName: "Phrasly" } },
  { id: "deal-b", name: "Gym reels", brand: null },
  { id: "deal-c", name: "Back to school 2026", brand: null },
];

const BRAND_DEALS = [
  { id: "bd-01", name: "Glow Serum", brandName: "Acme" },
  { id: "bd-02", name: "Glow Serum", brandName: "Lumen Skincare" },
  { id: "bd-03", name: "Blossom AI", brandName: null },
  { id: "bd-04", name: "Cal AI", brandName: null },
  { id: "bd-05", name: "Coursiv", brandName: null },
  { id: "bd-06", name: "Higgsfield", brandName: null },
  { id: "bd-07", name: "Krea", brandName: null },
  { id: "bd-08", name: "Lift Off", brandName: null },
  { id: "bd-09", name: "Mohammed Studies", brandName: null },
  { id: "bd-10", name: "Northwind Coffee", brandName: null },
  { id: "bd-11", name: "Quizlet Study Sprint", brandName: null },
  { id: "bd-12", name: "Speechify", brandName: null },
  { id: "bd-13", name: "Turbo AI Note Taker for Lectures", brandName: null },
  { id: "bd-14", name: "Zen Habit", brandName: null },
  // Longer than the trigger's cap: the closed trigger must ellipsise it.
  {
    id: "bd-15",
    name: "Glow Serum Summer Launch Partnership",
    brandName: "Northwind Botanicals",
  },
].sort((a, b) =>
  inspirationDealLabel(a.name, a.brandName).localeCompare(
    inspirationDealLabel(b.name, b.brandName),
  ),
);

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
      if (path === "/api/inspiration/deals") return json({ deals: BRAND_DEALS });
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
