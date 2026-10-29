"use client";

import { useState } from "react";
import { InspirationSection } from "@/components/campaigns/InspirationSection";
import { MarketplaceClient } from "@/components/marketplace/MarketplaceClient";
import { PopularCreatorsSection } from "@/components/inspiration/PopularCreatorsSection";
import { AllCreatorsSection } from "@/components/inspiration/AllCreatorsSection";
import { allCreatorsResponse } from "@/e2e/visual/fixtures/admin-curation";
import { HARNESS_RESOLVED_INSTAGRAM_CREATOR } from "@/e2e/visual/fixtures/popular-creator-cards";
import type { MarketplaceDirectoryResult } from "@/lib/marketplace/types";

// More than PopularCreatorsSection's PAGE_SIZE (9), so its sort toolbar shows.
const POPULAR = Array.from({ length: 12 }, (_, i) => ({
  ...HARNESS_RESOLVED_INSTAGRAM_CREATOR,
  id: `pc-${i}`,
  username: `creator_${String(i).padStart(2, "0")}`,
  displayName: `Creator ${String(i).padStart(2, "0")}`,
  followerCount: 1000 * (i + 1),
}));

const DIRECTORY: MarketplaceDirectoryResult = {
  creators: ["Jane Doe", "Sam Lee", "Ava Kim"].map((name, i) => ({
    slug: `c-${i}`,
    displayName: name,
    headline: "Beauty UGC",
    avatarUrl: null,
    tags: ["beauty", "skincare"],
    totalViews: 1_200_000 - i * 100_000,
    followers: 50_000,
    videoCount: 42,
    platforms: ["INSTAGRAM", "TIKTOK"],
  })),
  total: 3,
  page: 1,
  limit: 24,
};

function video(id: string, caption: string, viewCount: number) {
  return {
    id,
    platformVideoId: id,
    caption,
    thumbnailUrl: null,
    postUrl: `https://example.com/${id}`,
    viewCount,
    likeCount: 1,
    commentCount: 0,
    postedAt: "2026-10-01T00:00:00Z",
    transcript: null,
  };
}

// Video Inspiration needs videos before it shows its creator filter.
const INSPIRATION = {
  campaignNicheId: "niche-a",
  sources: [
    { id: "s1", origin: "CAMPAIGN", platform: "TIKTOK", username: "glow_daily", popularNicheId: "niche-a", lastScrapedAt: "2026-10-28T00:00:00Z", scrapeError: null, videos: [video("v1", "Morning routine", 120_000), video("v2", "Serum test", 48_000)] },
    { id: "s2", origin: "MANUAL", platform: "INSTAGRAM", username: "skin_by_ava", popularNicheId: "niche-a", lastScrapedAt: "2026-10-28T00:00:00Z", scrapeError: null, videos: [video("v3", "Before and after", 9_000)] },
  ],
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

export function SelectSweepB9Harness() {
  useState(() => {
    if (typeof window === "undefined") return null;
    const original = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = url.replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/campaigns/c1/inspiration")) return json(INSPIRATION);
      if (path.startsWith("/api/admin/creators")) return json(allCreatorsResponse);
      if (path.startsWith("/api/inspiration/popular-creators")) return json({ creators: POPULAR });
      if (path.startsWith("/api/marketplace/saved/slugs")) return json({ slugs: [] });
      if (path.startsWith("/api/marketplace/saved")) return json(DIRECTORY);
      if (path.startsWith("/api/marketplace/creators")) return json(DIRECTORY);
      return original(input, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-10">
        <h1 className="text-lg font-semibold text-themed">Harness: select sweep B9</h1>
        <section data-testid="b9-marketplace">
          <MarketplaceClient
            initial={DIRECTORY}
            initialParams={{ q: "", sort: "views", platform: null }}
          />
        </section>
        <section data-testid="b9-inspiration">
          <InspirationSection campaignId="c1" />
        </section>
        <section data-testid="b9-all-creators">
          <AllCreatorsSection />
        </section>
        <section data-testid="b9-popular">
          <PopularCreatorsSection selectedNiche={null} selectedNicheName={null} />
        </section>
      </div>
    </div>
  );
}
