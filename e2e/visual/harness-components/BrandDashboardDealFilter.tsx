"use client";

/**
 * Visual harness: the brand dashboard's two UGC deal filters (the shared
 * CampaignFilterSelect) inside the REAL `BrandTopVideos` and
 * `LatestPostsSection`, in the dashboard's own `lg:grid-cols-2` row. Both
 * fetchers are in-memory stubs; nothing reaches an endpoint or a database.
 */
import {
  BrandTopVideos,
  EMPTY_TOP_VIDEOS,
  type FetchTopVideos,
} from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { LatestPostsPage, TopVideo } from "@/lib/community/dashboard-types";

const DEALS = [
  { id: "d-1", name: "Glow Serum" },
  { id: "d-2", name: "Turbo AI Note Taker for Lectures" },
  { id: "d-3", name: "Northwind Botanicals Summer Launch Partnership" },
  { id: "d-4", name: "Krea" },
];

const VIDEOS: TopVideo[] = [1, 2, 3].map((i) => ({
  postId: `post-${i}`,
  platformPostId: `pp-${i}`,
  platform: i % 2 ? "TIKTOK" : "INSTAGRAM",
  thumbnailUrl: null,
  permalinkUrl: null,
  caption: `Sample top video ${i}`,
  views: 120_000 / i,
  likes: 4_000 / i,
  comments: 300 / i,
  creatorId: "creator-1",
  creatorName: "Casey Creator",
  username: "casey",
  creatorEmail: "casey@example.com",
  postedAt: "2026-10-01T00:00:00.000Z",
}));

const fetchTopVideos: FetchTopVideos = async () => ({
  videos: VIDEOS,
  nextOffset: null,
  total: VIDEOS.length,
  range: "all",
});

const LATEST: LatestPostsPage = {
  posts: [1, 2, 3].map((i) => ({
    postId: `lp-${i}`,
    platformPostId: `lpp-${i}`,
    permalinkUrl: null,
    platform: "TIKTOK",
    username: "casey",
    caption: `A sample caption for row ${i}`,
    thumbnailUrl: null,
    views: 1_200 * i,
    likes: 40 * i,
    postedAt: new Date(Date.now() - i * 3_600_000).toISOString(),
  })),
  nextOffset: null,
  total: 3,
};

export function BrandDashboardDealFilter() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-4 sm:p-6">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-4 lg:grid-cols-2">
        <BrandTopVideos
          initialVideos={EMPTY_TOP_VIDEOS}
          fetchTopVideos={fetchTopVideos}
          campaignOptions={DEALS}
        />
        <LatestPostsSection
          fetchLatestPosts={() => Promise.resolve(LATEST)}
          campaignOptions={DEALS}
        />
      </div>
    </div>
  );
}
