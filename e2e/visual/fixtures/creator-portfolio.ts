import type {
  CreatorProfileEditorData,
  CreatorPublicProfile,
} from "@/lib/marketplace/types";
import { DEFAULT_PORTFOLIO_DISPLAY } from "@/lib/marketplace/profile-display";

function video(
  over: Partial<CreatorPublicProfile["topVideos"][number]> & { postId: string },
): CreatorPublicProfile["topVideos"][number] {
  return {
    platform: "TIKTOK",
    thumbnailUrl: null,
    permalinkUrl: `https://tiktok.com/@jane/video/${over.postId}`,
    caption: over.caption ?? "Work",
    views: 120_000,
    likes: 8_000,
    comments: 300,
    postedAt: "2026-06-10T00:00:00.000Z",
    ...over,
  };
}

export const HARNESS_PUBLIC_PORTFOLIO: CreatorPublicProfile = {
  slug: "jane-doe",
  displayName: "Jane Doe",
  headline: "Beauty and lifestyle UGC that converts",
  bio: "I make scroll-stopping skincare content for DTC brands. Los Angeles based. Open to paid partnerships.",
  location: "Los Angeles, CA",
  avatarUrl: null,
  tags: ["beauty", "skincare", "lifestyle"],
  totalViews: 12_400_000,
  campaignViews: 3_200_000,
  engagementRate: 0.042,
  videoCount: 87,
  followers: 240_000,
  followersByPlatform: {
    INSTAGRAM: 200_000,
    TIKTOK: 40_000,
    YOUTUBE: 0,
    FACEBOOK: 0,
  },
  topVideos: [
    video({ postId: "p1", caption: "GRWM", views: 980_000, platform: "TIKTOK" }),
    video({ postId: "p2", caption: "Serum demo", views: 410_000, platform: "INSTAGRAM" }),
    video({ postId: "p3", caption: "Haul", views: 210_000, platform: "TIKTOK" }),
    video({ postId: "p4", caption: "Unboxing", views: 180_000, platform: "INSTAGRAM" }),
    video({ postId: "p5", caption: "Day in the life", views: 150_000, platform: "TIKTOK" }),
  ],
  trendingVideos: [
    video({ postId: "t1", caption: "fresh climber", views: 120_000, platform: "INSTAGRAM" }),
    video({ postId: "t2", caption: "new hook", views: 88_000, platform: "TIKTOK" }),
    video({ postId: "t3", caption: "serum night", views: 76_000, platform: "INSTAGRAM" }),
    video({ postId: "t4", caption: "GRWM two", views: 64_000, platform: "TIKTOK" }),
    video({ postId: "t5", caption: "routine", views: 51_000, platform: "INSTAGRAM" }),
  ],
  topAccounts: [
    {
      id: "a1",
      platform: "INSTAGRAM",
      username: "janedoe",
      displayName: "Jane",
      profilePictureUrl: null,
      followers: 200_000,
      profileUrl: "https://instagram.com/janedoe",
    },
    {
      id: "a2",
      platform: "TIKTOK",
      username: "janedoe",
      displayName: "Jane",
      profilePictureUrl: null,
      followers: 40_000,
      profileUrl: "https://tiktok.com/@janedoe",
    },
    {
      id: "a3",
      platform: "YOUTUBE",
      username: "janedoefilms",
      displayName: "Jane",
      profilePictureUrl: null,
      followers: 18_000,
      profileUrl: "https://youtube.com/@janedoefilms",
    },
    {
      id: "a4",
      platform: "INSTAGRAM",
      username: "jane.ugc",
      displayName: "Jane UGC",
      profilePictureUrl: null,
      followers: 12_000,
      profileUrl: "https://instagram.com/jane.ugc",
    },
    {
      id: "a5",
      platform: "TIKTOK",
      username: "janeclips",
      displayName: "Jane Clips",
      profilePictureUrl: null,
      followers: 9_400,
      profileUrl: "https://tiktok.com/@janeclips",
    },
  ],
  brands: [
    { key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: "https://glow.co" },
    { key: "Acme", name: "Acme", logoUrl: null, websiteUrl: null },
  ],
  communities: [
    { key: "c1", name: "Creator Catalyst", logoUrl: null, websiteUrl: null },
  ],
  niches: ["beauty", "skincare"],
  viewsSeries: [
    { date: "2026-08-23", views: 1200 },
    { date: "2026-08-24", views: 1800 },
  ],
  platformViews: [
    { platform: "INSTAGRAM", value: 8_200_000, pct: 66 },
    { platform: "TIKTOK", value: 4_200_000, pct: 34 },
    { platform: "YOUTUBE", value: 0, pct: 0 },
    { platform: "FACEBOOK", value: 0, pct: 0 },
  ],
  platformVideos: [
    { platform: "INSTAGRAM", value: 52, pct: 60 },
    { platform: "TIKTOK", value: 35, pct: 40 },
    { platform: "YOUTUBE", value: 0, pct: 0 },
    { platform: "FACEBOOK", value: 0, pct: 0 },
  ],
  viewDistribution: [
    { label: "0", count: 2 },
    { label: "1-100", count: 6 },
    { label: "100-1K", count: 14 },
    { label: "1K-10K", count: 28 },
    { label: "10K-100K", count: 22 },
    { label: "100K-1M", count: 12 },
    { label: "1M+", count: 3 },
  ],
  dealViews: {
    deals: [
      { id: "d1", name: "GlowCo" },
      { id: "d2", name: "Phrasly" },
    ],
    series: [
      { date: "2026-08-22", d1: 400, d2: 120 },
      { date: "2026-08-23", d1: 820, d2: 260 },
      { date: "2026-08-24", d1: 1100, d2: 540 },
    ],
  },
  engagementSeries: [
    { date: "2026-08-22", views: 900, interactions: 40, rate: 0.044 },
    { date: "2026-08-23", views: 1200, interactions: 54, rate: 0.045 },
    { date: "2026-08-24", views: 1800, interactions: 90, rate: 0.05 },
  ],
  totalLikes: 88_000,
  totalComments: 4_200,
  publicEmail: "jane@public.example",
  display: DEFAULT_PORTFOLIO_DISPLAY,
  analyticsPosts: [],
  generatedSiteUrl: "https://jane.rippleugc.com",
  acceptsInquiries: true,
};

export const HARNESS_EDITOR_DATA: CreatorProfileEditorData = {
  hasPortfolio: true,
  slug: "jane-doe",
  status: "PAID",
  settings: {
    hidden: false,
    listed: true,
    tags: ["ugc", "beauty"],
    headline: "Beauty and lifestyle UGC that converts",
    displayName: "Jane Doe",
    bio: "I make scroll-stopping skincare content for DTC brands.",
    tagline: "Convert with UGC",
    niches: ["beauty", "skincare"],
    publicEmail: "jane@public.example",
    display: DEFAULT_PORTFOLIO_DISPLAY,
    curation: {
      featuredPostIds: ["p1"],
      featuredAccountIds: [],
      featuredBrandIds: [],
    },
  },
  preview: HARNESS_PUBLIC_PORTFOLIO,
  pool: {
    videos: [],
    accounts: [],
    brands: [
      { key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: "https://glow.co" },
      { key: "Acme", name: "Acme", logoUrl: null, websiteUrl: null },
    ],
  },
  suggestedNiches: ["Study apps", "Tech", "Fitness"],
};
