import type {
  CreatorProfileEditorData,
  CreatorPublicProfile,
} from "@/lib/marketplace/types";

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
  ],
  trendingVideos: [
    video({ postId: "t1", caption: "fresh climber", views: 120_000, platform: "INSTAGRAM" }),
    video({ postId: "t2", caption: "new hook", views: 88_000, platform: "TIKTOK" }),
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
  publicEmail: "jane@public.example",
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
    curation: {
      featuredPostIds: ["p1"],
      featuredAccountIds: [],
      featuredBrandIds: [],
    },
  },
  preview: HARNESS_PUBLIC_PORTFOLIO,
  pool: { videos: [], accounts: [], brands: [] },
  suggestedNiches: ["Study apps", "Tech", "Fitness"],
};
