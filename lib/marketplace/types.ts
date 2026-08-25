/**
 * Client-safe DTO types for the Creator Marketplace.
 *
 * TYPES ONLY — no prisma/server import, so this module is safe to bundle into
 * client components (the public directory, the public profile page, the in-app
 * profile editor). The server builders live in `lib/marketplace/profile.ts`
 * (server-only). Every value here is already serialized (numbers/strings/ISO
 * dates) — no Prisma.Decimal or Date ever reaches the client.
 *
 * SECURITY: a public profile DTO NEVER carries the login User.email, payout/
 * payment figures, OAuth tokens, storage paths, or the internal creator user id
 * — the public identifier is the portfolio `slug`. Opted-in publicEmail (from
 * formData.contactEmail) is the only email that may appear. See
 * `buildCreatorProfile`.
 */

import type { PortfolioDisplay } from "./profile-display";
import type { PublicAnalyticsPost } from "./public-analytics";

/** The four platforms the marketplace surfaces (mirrors OverviewPlatformSplit). */
export type MarketplacePlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

/** Per-platform follower split shown under the audience stat. */
export interface MarketplacePlatformSplit {
  INSTAGRAM: number;
  TIKTOK: number;
  YOUTUBE: number;
  FACEBOOK: number;
}

/** One featured piece of work on a public profile (a top-performing post). */
export interface MarketplaceVideo {
  /** PlatformPost id — opaque cuid, also the curation key (featuredPostIds). */
  postId: string;
  platform: MarketplacePlatform;
  /** Proxied thumbnail (signed/durable) or null when none is available. */
  thumbnailUrl: string | null;
  /** Canonical public permalink to the post, or null. */
  permalinkUrl: string | null;
  caption: string | null;
  views: number;
  likes: number;
  comments: number;
  /** ISO date the post went live. */
  postedAt: string;
}

/** One connected social account featured on a public profile. */
export interface MarketplaceAccount {
  /** ConnectedAccount id — opaque cuid, the curation key (featuredAccountIds). */
  id: string;
  platform: MarketplacePlatform;
  username: string;
  displayName: string | null;
  profilePictureUrl: string | null;
  followers: number;
  /** Resolved working public profile URL (via buildProfileUrlMap), or null. */
  profileUrl: string | null;
}

/**
 * One brand the creator has worked with. Sourced from the curated portfolio
 * brands AND/OR the creator's campaign memberships (a brand-sponsored Campaign
 * the creator's accounts belong to, or an explicit BrandMembership). Public-safe
 * by construction — only the brand's name + logo + (curated) website ever cross
 * the boundary; NEVER any payment/payout figure, deal terms, or the brand's
 * internal user id.
 */
export interface MarketplaceBrand {
  /** Stable key for curation/dedupe — the admin brandId when matched, else the name. */
  key: string;
  name: string;
  logoUrl: string | null;
  websiteUrl: string | null;
}

/**
 * The PUBLIC creator portfolio — what /portfolio/[slug] and the directory card
 * are built from. Public-safe by construction (no PII, no money, no tokens).
 * Keyed on `slug`, never the internal user id.
 */
export interface CreatorPublicProfile {
  slug: string;
  displayName: string;
  headline: string | null;
  bio: string | null;
  location: string | null;
  avatarUrl: string | null;
  tags: string[];

  // Live aggregate stats (computed at read time from the creator's content).
  totalViews: number;
  /**
   * Sum of viewCount on owned posts whose connected account is attached to a
   * campaign (`ConnectedAccount.campaignId`). PlatformPost has no campaignId
   * column — membership is on the account.
   */
  campaignViews: number;
  /**
   * (likes + comments) / views across owned posts. Fraction in 0–1. 0 when
   * views are 0 (never NaN). Format in the UI as a percent (e.g. 4.2%).
   */
  engagementRate: number;
  /** De-duplicated video count (one cross-posted UnifiedVideo counts once). */
  videoCount: number;
  followers: number;
  followersByPlatform: MarketplacePlatformSplit;

  // Curated content.
  /**
   * Top-performing / "viral" work — all-time top posts by views (curation may
   * reorder it). Named `topVideos` for backward-compatibility with the existing
   * page + tests; rendered under the "Top performing" heading.
   */
  topVideos: MarketplaceVideo[];
  /**
   * Recently-trending work — the creator's recent posts (within the trending
   * window) ranked by views. A DISTINCT concept from `topVideos`: an old viral
   * hit can top `topVideos` while never appearing here, and a fresh climber can
   * trend here without being an all-time best. Empty when the creator has no
   * recent posts.
   */
  trendingVideos: MarketplaceVideo[];
  topAccounts: MarketplaceAccount[];
  brands: MarketplaceBrand[];
  /** Community orgs the creator is in (orgType COMMUNITY). Never mixed into brands. */
  communities: MarketplaceBrand[];
  /** Creator-entered niches (form.niches / marketplace tags). Hidden when empty. */
  niches: string[];
  /** Public-safe 30-day views series. No earnings. Empty-of-data when all zeros. */
  viewsSeries: { date: string; views: number }[];
  /** All-time views share by platform. Same donut the creator analytics page uses. */
  platformViews: { platform: MarketplacePlatform; value: number; pct: number }[];
  /** Deduped video count share by platform. */
  platformVideos: { platform: MarketplacePlatform; value: number; pct: number }[];
  /** Posts grouped into the same view-count buckets as creator analytics. */
  viewDistribution: { label: string; count: number }[];
  /**
   * Views by UGC deal over the last 30 days. Deal names only. No pay, CPM,
   * or earnings fields.
   */
  dealViews: {
    deals: { id: string; name: string }[];
    series: Record<string, number | string>[];
  };
  /** Per-day (likes + comments) / views. Rate is a 0-1 fraction. */
  engagementSeries: {
    date: string;
    views: number;
    interactions: number;
    rate: number;
  }[];
  totalLikes: number;
  totalComments: number;
  /**
   * Opted-in public contact email (Portfolio formData.contactEmail). NEVER the
   * login User.email. Null when the creator has not set one.
   */
  publicEmail: string | null;
  /** Hero stat + analytics chart visibility. Defaults all on. */
  display: PortfolioDisplay;
  /**
   * Compact public-safe posts for client-side time-range charts.
   * postedAt is ISO. No pay fields.
   */
  analyticsPosts: PublicAnalyticsPost[];

  /** Link to the bespoke generated portfolio site — only when it is live. */
  generatedSiteUrl: string | null;
  /**
   * True when this creator has a non-deleted Portfolio row inquiries can
   * attach to (CreatorInquiry.portfolioId is required). The public form is
   * omitted when false.
   */
  acceptsInquiries: boolean;
}

/** Inbox lifecycle of an inquiry (mirrors the Prisma CreatorInquiryStatus). */
export type InquiryStatus = "NEW" | "READ" | "ARCHIVED" | "SPAM";

/** One inquiry as the receiving creator sees it in their inbox. The creator may
 *  see the sender's name/email/message — it was addressed to them — but the DTO
 *  never carries the sourceIpHash or any internal field. */
export interface CreatorInquiryDTO {
  id: string;
  fromName: string;
  fromEmail: string;
  fromBrand: string | null;
  message: string;
  status: InquiryStatus;
  /** ISO timestamp. */
  createdAt: string;
}

/** One creator card in the public discovery directory (/marketplace). A lean
 *  slice of the full profile — enough to rank + preview, keyed on slug. */
export interface MarketplaceDirectoryCard {
  slug: string;
  displayName: string;
  headline: string | null;
  avatarUrl: string | null;
  tags: string[];
  totalViews: number;
  followers: number;
  /** De-duplicated video count. */
  videoCount: number;
  /** Platforms the creator is active on (for the card's platform glyphs). */
  platforms: MarketplacePlatform[];
}

/** Sort options for the directory. `newest` = most-recently-listed. */
export type MarketplaceSort = "views" | "followers" | "videos" | "newest";

/** A page of directory results + pagination envelope. */
export interface MarketplaceDirectoryResult {
  creators: MarketplaceDirectoryCard[];
  total: number;
  page: number;
  limit: number;
}

/**
 * The creator's editable profile settings (their OWN view, session-scoped).
 * Mirrors the persisted columns + the curated formData subset.
 *
 * Under the all-creators marketplace, EVERY creator is listed by default; the
 * only visibility control is `hidden` (the User.marketplaceHidden opt-OUT). The
 * portfolio-only fields (tags/headline/curation, …) ENRICH the profile when a
 * portfolio exists but never gate marketplace presence.
 */
export interface CreatorProfileSettings {
  /**
   * marketplaceHidden — opt-OUT of the public marketplace. true = hidden
   * (their /portfolio/[slug] 404s + they're dropped from the directory).
   * false (default) = shown. The only visibility control.
   */
  hidden: boolean;
  /**
   * marketplaceListed — whether a LISTED portfolio enriches the profile. Legacy
   * opt-in flag; no longer gates visibility (kept so a portfolio's curated
   * headline/bio/tags layer onto the profile). false when the creator has no
   * portfolio.
   */
  listed: boolean;
  tags: string[];
  headline: string | null;
  displayName: string;
  bio: string | null;
  tagline: string | null;
  niches: string[];
  /** Opted-in public contact email. Empty string in the editor means unset. */
  publicEmail: string | null;
  display: PortfolioDisplay;
  curation: {
    featuredPostIds: string[];
    featuredAccountIds: string[];
    featuredBrandIds: string[];
    /** Live memberships the creator hid from the public UGC deals slider. */
    hiddenBrandIds?: string[];
    /** Catalog extras to show on the public portfolio (not a membership join). */
    showcaseBrands?: MarketplaceBrand[];
  };
}

/**
 * Full payload for the in-app profile editor (GET /api/portfolio/profile).
 * Carries current settings (incl. the `hidden` opt-out), the live preview, and
 * the full pools the creator picks from. Session-scoped to the creator — safe
 * to include their own content; still never their email/payout data.
 *
 * EVERY creator (with OR without a portfolio) gets a payload they can edit: a
 * portfolio-less creator has `hasPortfolio:false` + empty portfolio fields, but
 * still carries their `settings.hidden` state + a live `preview`, so the Hide
 * toggle + preview always render.
 */
export interface CreatorProfileEditorData {
  /**
   * False when the session user has no claimed portfolio. The portfolio-only
   * fields (tags/headline/curation, listing) are then empty/disabled, but the
   * creator can still toggle `hidden` and see their live preview.
   */
  hasPortfolio: boolean;
  slug: string | null;
  /** PortfolioStatus string (e.g. "PAID", "LIVE_TRIAL"), or null. */
  status: string | null;
  settings: CreatorProfileSettings;
  /** The resolved public profile as it would render with current curation. */
  preview: CreatorPublicProfile | null;
  /** The full candidate pools the creator curates from. */
  pool: {
    videos: MarketplaceVideo[];
    accounts: MarketplaceAccount[];
    brands: MarketplaceBrand[];
  };
  /** Names from the existing Niche taxonomy, for the settings picker. */
  suggestedNiches: string[];
}
