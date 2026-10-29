"use client";

/**
 * Visual harness: every ChartCard header that carries an `action`, in the
 * widths the real pages give them. Proves the shared action slot never
 * squeezes a control, overflows the card, or eats the title. Stubbed data only.
 */
import {
  BrandTopVideos,
  EMPTY_TOP_VIDEOS,
  type FetchTopVideos,
} from "@/app/brand/dashboard/BrandTopVideosSection";
import {
  BrandTopCreators,
  type FetchTopCreators,
} from "@/app/brand/dashboard/BrandTopCreatorsSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import { CadenceCard } from "@/app/community/dashboard/charts/TrendsSection";
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

const DEALS = [
  { id: "d-1", name: "Glow Serum" },
  { id: "d-3", name: "Northwind Botanicals Summer Launch Partnership" },
];

const fetchTopVideos: FetchTopVideos = async () => ({
  videos: [],
  nextOffset: null,
  total: 0,
  range: "all",
});

const fetchTopCreators: FetchTopCreators = async () => ({
  creators: [1, 2].map((i) => ({
    creatorId: `c-${i}`,
    name: `Casey Creator ${i}`,
    email: null,
    image: null,
    views: 90_000 / i,
    videos: 12 / i,
    accounts: [{ platform: "TIKTOK", username: `casey${i}` }],
  })),
  nextOffset: null,
  total: 2,
  range: "all",
});

const LATEST: LatestPostsPage = { posts: [], nextOffset: null, total: 0 };

const CADENCE = [
  { date: "2026-10-01", posts: 1 },
  { date: "2026-10-02", posts: 3 },
  { date: "2026-10-03", posts: 0 },
];

export function ChartCardActions() {
  return (
    <div className="min-h-screen space-y-4 bg-[var(--background)] p-4 sm:p-6">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-4 lg:grid-cols-2">
        <BrandTopVideos
          initialVideos={EMPTY_TOP_VIDEOS}
          fetchTopVideos={fetchTopVideos}
          campaignOptions={DEALS}
        />
        <BrandTopCreators fetchTopCreators={fetchTopCreators} />
      </div>
      <div className="mx-auto max-w-6xl">
        <LatestPostsSection
          fetchLatestPosts={() => Promise.resolve(LATEST)}
          campaignOptions={DEALS}
        />
      </div>
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-4 lg:grid-cols-2">
        <CadenceCard
          cadence={CADENCE}
          span="last 30 days"
          calendarEndpoint="/api/__harness/no-calendar"
        />
      </div>
    </div>
  );
}
