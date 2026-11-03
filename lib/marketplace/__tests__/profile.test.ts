/**
 * Unit tests for the Creator-Marketplace profile builder + save logic
 * (`lib/marketplace/profile.ts`).
 *
 * The "profile == portfolio" model: one creator profile is auto-pulled LIVE
 * from the creator's connected accounts + posts, curated by their hand-picked
 * selection, and keyed on their listed portfolio's `slug`. These tests pin the
 * public-safety, stats-accuracy, curation, eligibility-gate, and IDOR
 * invariants the feature's docblock promises.
 *
 * Mocked: `@/lib/prisma` (the data boundary), `@/lib/inspiration/thumbnail-proxy`
 * (proxiedThumbUrl), `@/lib/account-profile-url` (buildProfileUrlMap — async,
 * returns a Map), and `@/lib/storage` (getPublicUrl). The pure
 * `buildPlatformVideos` de-dupe (from @/lib/community/dashboard/content) runs
 * FOR REAL through the mocked rows — it's the deduped video-count source of
 * truth and pure, so mocking it would weaken the count assertions.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockPrisma = vi.hoisted(() => ({
  user: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  portfolio: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  connectedAccount: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  niche: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// proxiedThumbUrl: identity-ish marker wrapper so we can prove a thumbnail
// always passes through the proxy (never the raw stored mediaUrl). Null → null.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied::${url}` : null,
  // Mirrors the real null-contract: no stored media → null (placeholder),
  // otherwise the PUBLIC self-heal endpoint keyed by post id.
  marketplaceThumbUrl: (postId: string, url: string | null | undefined) =>
    url && url.trim() ? `/api/marketplace/thumbnail?postId=${postId}` : null,
}));

// buildProfileUrlMap is async + returns a Map keyed by account id. The builder
// awaits it, so the mock must resolve a Map (an object would break `.get`).
const mockBuildProfileUrlMap = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-profile-url", () => ({
  buildProfileUrlMap: (...args: unknown[]) => mockBuildProfileUrlMap(...args),
}));

// getPublicUrl: marker wrapper so a raw storage path is provably transformed
// into the CDN URL (never echoed verbatim as the avatar).
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.example.com/${path}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  getPublicCreatorProfile,
  getCreatorProfileEditorData,
  savePortfolioProfile,
  savePortfolioProfileSchema,
  CREATOR_BIO_MAX,
} from "@/lib/marketplace/profile";
import type { PortfolioFormValues } from "@/lib/portfolio/schema";

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A SECRET email/token we seed across rows, then assert never appears in the
 *  public DTO via JSON.stringify (the leak canary). */
const SECRET_EMAIL = "secret-creator@private.example";
const SECRET_TOKEN = "oauth-token-DO-NOT-LEAK-abc123";

/** A minimal, schema-VALID portfolio form (PortfolioFormSchema). Any field can
 *  be overridden; curation is set per-test. */
function baseForm(over: Partial<PortfolioFormValues> = {}): PortfolioFormValues {
  return {
    email: SECRET_EMAIL,
    displayName: "Katie Creator",
    preferredSlug: "katie",
    tagline: "I make things go viral",
    bio: "UGC creator for DTC brands.",
    location: "Austin, TX",
    niches: ["beauty", "fitness"],
    handles: [{ platform: "INSTAGRAM", handle: "katie" }],
    contactEmail: "katie@public.example",
    brands: [
      { brandId: "brand-1", name: "TurboAI", websiteUrl: "https://turbo.ai" },
      { name: "GlowCo", websiteUrl: "https://glow.co" },
    ],
    ...over,
  } as PortfolioFormValues;
}

/** A portfolio row as returned by the PORTFOLIO_SELECT findFirst (form is the
 *  raw JSON `formData`; the builder parses it). */
function portfolioRow(over: Record<string, unknown> = {}) {
  return {
    id: "portfolio-1",
    slug: "katie",
    status: "PAID",
    headline: "Top 1% UGC",
    marketplaceTags: ["beauty"],
    marketplaceListed: true,
    subdomain: "katie.rippleugc.com",
    customDomain: null,
    customDomainVerified: false,
    vercelDeploymentUrl: "https://katie.vercel.app",
    formData: baseForm(),
    userId: "creator-1",
    user: {
      name: "Katie Real Name",
      image: "https://lh3.googleusercontent.com/a/pic",
      marketplaceSlug: "katie",
    },
    ...over,
  };
}

/** An account row (loadAccounts select). */
function account(over: Partial<{
  id: string;
  platform: string;
  username: string;
  platformUserId: string | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
}> = {}) {
  return {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "katie",
    platformUserId: null,
    displayName: "Katie",
    profilePictureUrl: null,
    followersCount: 100,
    ...over,
  };
}

/** A full display-post row (DISPLAY_POST_SELECT). */
function displayPost(over: Partial<{
  id: string;
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  mediaUrl: string | null;
  permalinkUrl: string | null;
  caption: string | null;
  postedAt: Date;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}> = {}) {
  return {
    id: "post-1",
    platform: "INSTAGRAM",
    viewCount: 1000,
    likeCount: 10,
    commentCount: 2,
    mediaUrl: "https://scontent.cdninstagram.com/p1.jpg",
    permalinkUrl: "https://instagram.com/p/1",
    caption: "hi",
    postedAt: new Date("2026-01-01T00:00:00Z"),
    unifiedVideoLink: null,
    ...over,
  };
}

/** A light stats row (loadStatsRows select). */
function statsRow(over: Partial<{
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  viewsSyncedAt: Date | null;
  connectedAccount: { campaignId: string | null } | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  postedAt: Date;
}> = {}) {
  return {
    platform: "INSTAGRAM",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    viewsSyncedAt: null,
    connectedAccount: { campaignId: null, campaign: null },
    unifiedVideoLink: null,
    postedAt: new Date("2026-08-01T00:00:00.000Z"),
    ...over,
  };
}

/** A brand account row (loadCampaignBrands brandSelect). */
function brand(over: Partial<{
  id: string;
  brandName: string | null;
  brandLogo: string | null;
  orgType: string | null;
}> = {}) {
  return {
    id: "brand-acc-1",
    brandName: "CampaignCo",
    brandLogo: null,
    orgType: "BRAND",
    ...over,
  };
}

/**
 * Wire up the live-data reads the assembler issues in parallel. The builder
 * issues:
 *  - connectedAccount.findMany TWICE: loadAccounts (select followersCount…) and
 *    loadCampaignBrands (select campaign). We dispatch by the select shape.
 *  - platformPost.findMany: stats pass (no take/orderBy), display pass (take +
 *    orderBy, no postedAt), trending pass (take + postedAt.gte), and the byId
 *    fetch (id.in) only when featured ids fall outside the display cap.
 *  - brandMembership.findMany: the explicit-membership half of loadCampaignBrands.
 */
function wireReads(opts: {
  accounts?: ReturnType<typeof account>[];
  stats?: ReturnType<typeof statsRow>[];
  display?: ReturnType<typeof displayPost>[];
  trending?: ReturnType<typeof displayPost>[];
  byId?: ReturnType<typeof displayPost>[];
  /** Brands attached via brand-sponsored campaigns (loadCampaignBrands). */
  campaignBrands?: ReturnType<typeof brand>[];
  /** Brands attached via explicit BrandMembership rows. */
  membershipBrands?: ReturnType<typeof brand>[];
  /** Creator-owned UGC deals (join or create) from campaign.findMany. */
  createdDeals?: {
    id: string;
    name: string;
    logo?: string | null;
    masterCampaignId?: string | null;
    brand?: ReturnType<typeof brand> | null;
  }[];
  /** Open joinable catalog rows for showcase verification. */
  joinableCatalog?: Record<string, unknown>[];
}) {
  mockPrisma.connectedAccount.findMany.mockImplementation((arg: any) => {
    // loadCampaignBrands selects `campaign`; loadAccounts selects followersCount.
    if (arg?.select?.campaign) {
      return Promise.resolve(
        (opts.campaignBrands ?? []).map((b) => ({ campaign: { brand: b } })),
      );
    }
    return Promise.resolve(opts.accounts ?? []);
  });
  mockPrisma.brandMembership.findMany.mockResolvedValue(
    (opts.membershipBrands ?? []).map((b) => ({ brand: b })),
  );
  mockPrisma.campaign.findMany.mockImplementation((arg: { where?: { isJoinable?: boolean } }) => {
    if (arg?.where?.isJoinable) {
      return Promise.resolve(opts.joinableCatalog ?? []);
    }
    return Promise.resolve(
      (opts.createdDeals ?? []).map((d) => ({
        id: d.id,
        name: d.name,
        logo: d.logo ?? null,
        masterCampaignId: d.masterCampaignId ?? null,
        brand: d.brand ?? null,
      })),
    );
  });
  mockPrisma.platformPost.findMany.mockImplementation((arg: any) => {
    // The byId fetch is the only one with an `id: { in: [...] }` filter.
    if (arg?.where?.id?.in) return Promise.resolve(opts.byId ?? []);
    // Trending has a postedAt.gte window filter (and a take).
    if (arg?.where?.postedAt?.gte) return Promise.resolve(opts.trending ?? []);
    // The stats pass has NO orderBy/take; the display pass has both.
    if (arg?.take) return Promise.resolve(opts.display ?? []);
    return Promise.resolve(opts.stats ?? []);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBuildProfileUrlMap.mockResolvedValue(new Map());
  // Default: no creator resolves by marketplaceSlug, so the legacy
  // listed-portfolio-slug fallback path runs (which the existing happy-path +
  // security tests exercise). The marketplaceSlug describe block overrides this.
  mockPrisma.user.findFirst.mockResolvedValue(null);
  // The editor loads the session creator's identity + opt-out via findUnique.
  // Default to a non-hidden creator; tests override per-case.
  mockPrisma.user.findUnique.mockResolvedValue({
    name: "Katie Real Name",
    email: "katie@example.com",
    image: "https://lh3.googleusercontent.com/a/pic",
    marketplaceHidden: false,
    marketplaceSlug: "katie",
  });
  mockPrisma.user.update.mockResolvedValue({});
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.niche.findMany.mockResolvedValue([]);
  // Default $transaction runner: invokes the callback with a tx that proxies
  // to the same portfolio mock fns (updateMany + update).
  mockPrisma.$transaction.mockImplementation(async (fn: any) =>
    fn({
      user: {
        update: (a: unknown) => mockPrisma.user.update(a),
      },
      portfolio: {
        updateMany: (a: unknown) => mockPrisma.portfolio.updateMany(a),
        update: (a: unknown) => mockPrisma.portfolio.update(a),
      },
    }),
  );
  mockPrisma.portfolio.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.portfolio.update.mockResolvedValue({});
});

// ─── getPublicCreatorProfile · null/guard cases ──────────────────────────────

describe("getPublicCreatorProfile · returns null when no public match", () => {
  it("the legacy portfolio fallback filters by listed + non-deleted + non-hidden creator", async () => {
    // No marketplaceSlug match → the portfolio-slug fallback runs.
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    await getPublicCreatorProfile("katie");
    const where = mockPrisma.portfolio.findFirst.mock.calls[0][0].where;
    expect(where.slug).toBe("katie");
    expect(where.marketplaceListed).toBe(true);
    expect(where.status).toEqual({ not: "DELETED" });
    // Owner must still be a non-hidden creator (defense-in-depth).
    expect(where.user).toEqual({
      is: { role: "CREATOR", marketplaceHidden: false },
    });
  });

  it("returns null when neither the slug nor a listed portfolio resolves", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    expect(await getPublicCreatorProfile("nope")).toBeNull();
    // No resolved creator → no content reads at all.
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("returns null when the fallback portfolio row has a null userId", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({ userId: null }),
    );
    expect(await getPublicCreatorProfile("katie")).toBeNull();
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });

  it("returns null when a fallback portfolio's stored formData is invalid", async () => {
    // The fallback resolves the creator but the portfolio fails to parse → the
    // creator has no usable portfolio, so a DEFAULT profile is built from live
    // data (NOT null — every resolved creator gets a profile). The slug-only
    // null case is covered above; here we assert the default-build behavior.
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({ formData: { not: "a valid form" } }),
    );
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile).not.toBeNull();
    expect(profile!.headline).toBeNull(); // default profile — no portfolio fields
  });
});

// ─── getPublicCreatorProfile · resolve by marketplaceSlug ────────────────────

/** A User row as returned by the marketplaceSlug findFirst select. */
function creatorUser(over: Record<string, unknown> = {}) {
  return {
    id: "creator-1",
    name: "Katie From User",
    image: "https://lh3.googleusercontent.com/a/pic",
    marketplaceSlug: "katie",
    ...over,
  };
}

describe("getPublicCreatorProfile · resolve by marketplaceSlug", () => {
  it("resolves a creator by User.marketplaceSlug (CREATOR + not hidden)", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(creatorUser());
    // The creator has a listed portfolio (loadCreatorPortfolio findFirst).
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [account()], stats: [statsRow({ viewCount: 9 })], display: [displayPost()] });

    const profile = await getPublicCreatorProfile("katie");
    expect(profile).not.toBeNull();
    expect(profile!.slug).toBe("katie");
    // The user query was scoped to a non-hidden CREATOR by marketplaceSlug.
    const userWhere = mockPrisma.user.findFirst.mock.calls[0][0].where;
    expect(userWhere).toEqual({
      marketplaceSlug: "katie",
      role: "CREATOR",
      marketplaceHidden: false,
    });
    // loadCreatorPortfolio scopes by the resolved userId + non-deleted,
    // listed first then most recent.
    const pfArg = mockPrisma.portfolio.findFirst.mock.calls[0][0];
    expect(pfArg.where.userId).toBe("creator-1");
    expect(pfArg.where.status).toEqual({ not: "DELETED" });
    expect(pfArg.where.marketplaceListed).toBeUndefined();
    expect(pfArg.orderBy).toEqual([
      { marketplaceListed: "desc" },
      { createdAt: "desc" },
    ]);
  });

  it("returns null when the slug belongs to a HIDDEN/missing/non-creator user AND no listed portfolio matches", async () => {
    // findFirst already excludes hidden/non-creator (where role+hidden), so a
    // hidden creator simply doesn't resolve here; the portfolio fallback (also
    // guarded on a non-hidden creator) returns null too → null.
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    expect(await getPublicCreatorProfile("hidden-katie")).toBeNull();
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});

// ─── getPublicCreatorProfile · DEFAULT (portfolio-less) profile ──────────────

describe("getPublicCreatorProfile · default (portfolio-less) profile", () => {
  /** A creator resolved by marketplaceSlug with NO listed portfolio. */
  function wirePortfolioLess() {
    mockPrisma.user.findFirst.mockResolvedValue(creatorUser());
    // loadCreatorPortfolio finds nothing → default profile.
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
  }

  it("builds a default profile entirely from live data (null headline/bio, empty tags)", async () => {
    wirePortfolioLess();
    wireReads({
      accounts: [account({ followersCount: 42 })],
      stats: [statsRow({ viewCount: 500 })],
      display: [displayPost({ id: "viral-1", viewCount: 500 })],
      trending: [displayPost({ id: "trend-1", viewCount: 50 })],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile).not.toBeNull();
    expect(profile!.slug).toBe("katie");
    expect(profile!.displayName).toBe("Katie From User"); // User.name
    expect(profile!.headline).toBeNull();
    expect(profile!.bio).toBeNull();
    expect(profile!.location).toBeNull();
    expect(profile!.tags).toEqual([]);
    expect(profile!.generatedSiteUrl).toBeNull();
    expect(profile!.followers).toBe(42);
    expect(profile!.totalViews).toBe(500);
    expect(profile!.campaignViews).toBe(0);
    expect(profile!.engagementRate).toBe(0);
    expect(profile!.acceptsInquiries).toBe(false);
    // Avatar comes from the User image (proxied https).
    expect(profile!.avatarUrl).toBe(
      "proxied::https://lh3.googleusercontent.com/a/pic",
    );
  });

  it("falls back to the slug for displayName when User.name is null", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(creatorUser({ name: null }));
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.displayName).toBe("katie");
  });

  it("shows User.creatorHeadline and creatorBio on the public page when there is no listed portfolio", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(
      creatorUser({
        creatorHeadline: "Beauty UGC from User",
        creatorBio: "I make skincare demos.",
      }),
    );
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.headline).toBe("Beauty UGC from User");
    expect(profile!.bio).toBe("I make skincare demos.");
    expect(profile!.acceptsInquiries).toBe(false);
  });

  it("viral (topVideos) is the all-time top set; trending is the recent set — DISTINCT", async () => {
    wirePortfolioLess();
    wireReads({
      accounts: [],
      stats: [statsRow()],
      // All-time top (display pass, views-desc): an OLD mega-hit leads.
      display: [
        displayPost({ id: "old-viral", viewCount: 1_000_000 }),
        displayPost({ id: "mid", viewCount: 500 }),
      ],
      // Recent window (trending pass): a fresh climber the old hit isn't in.
      trending: [displayPost({ id: "fresh-climber", viewCount: 9_000 })],
    });
    const profile = await getPublicCreatorProfile("katie");
    // Viral = all-time top.
    expect(profile!.topVideos[0].postId).toBe("old-viral");
    expect(profile!.topVideos.map((v) => v.postId)).not.toContain(
      "fresh-climber",
    );
    // Trending = the recent set.
    expect(profile!.trendingVideos.map((v) => v.postId)).toEqual([
      "fresh-climber",
    ]);
  });

  it("trending de-dupes cross-posts of one clip down to a single tile", async () => {
    wirePortfolioLess();
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [],
      trending: [
        displayPost({ id: "ig", platform: "INSTAGRAM", viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        displayPost({ id: "tt", platform: "TIKTOK", viewCount: 80, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        displayPost({ id: "standalone", viewCount: 30, unifiedVideoLink: null }),
      ],
    });
    const profile = await getPublicCreatorProfile("katie");
    // The two cross-posts collapse to one (highest views wins).
    expect(profile!.trendingVideos.map((v) => v.postId)).toEqual([
      "ig",
      "standalone",
    ]);
  });

  it("a de-duped tile shows each figure's best platform, never the sum (owner 2026-11-03)", async () => {
    wirePortfolioLess();
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [],
      trending: [
        displayPost({ id: "yt", platform: "YOUTUBE", viewCount: 662, likeCount: 4, commentCount: 0, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        displayPost({ id: "tt", platform: "TIKTOK", viewCount: 505, likeCount: 11, commentCount: 1, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      ],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.trendingVideos).toHaveLength(1);
    const v = profile!.trendingVideos[0];
    expect(v.postId).toBe("yt");
    expect([v.views, v.likes, v.comments]).toEqual([662, 11, 1]);
  });

  it("includes campaign brands (from campaigns + memberships), name + logo only", async () => {
    wirePortfolioLess();
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      trending: [],
      campaignBrands: [
        brand({ id: "b-camp", brandName: "CampaignBrand", brandLogo: "brands/b-camp/logo.png" }),
      ],
      membershipBrands: [
        brand({ id: "b-mem", brandName: "MembershipBrand", brandLogo: null }),
      ],
    });
    const profile = await getPublicCreatorProfile("katie");
    const names = profile!.brands.map((b) => b.name).sort();
    expect(names).toEqual(["CampaignBrand", "MembershipBrand"]);
    const camp = profile!.brands.find((b) => b.name === "CampaignBrand")!;
    // The storage-path logo is resolved to the public CDN URL, never the raw key.
    expect(camp.logoUrl).toBe("https://cdn.example.com/brands/b-camp/logo.png");
    expect(camp.key).toBe("b-camp"); // keyed by brand account id
    // Public-safe: brand carries ONLY key/name/logoUrl/websiteUrl.
    expect(Object.keys(camp).sort()).toEqual([
      "key",
      "logoUrl",
      "name",
      "websiteUrl",
    ]);
  });

  it("dedupes a brand reached via BOTH a campaign and a membership", async () => {
    wirePortfolioLess();
    const dual = brand({ id: "b-dual", brandName: "DualBrand" });
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      trending: [],
      campaignBrands: [dual],
      membershipBrands: [dual],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.brands.filter((b) => b.name === "DualBrand")).toHaveLength(1);
  });

  it("the default DTO carries NO PII (no email/userId/token via JSON.stringify)", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(
      creatorUser({
        // A hostile/extra column that must never be echoed.
        email: SECRET_EMAIL,
        passwordHash: SECRET_TOKEN,
      }),
    );
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({
      accounts: [account({ profilePictureUrl: "https://x/pic.jpg" })],
      stats: [statsRow({ viewCount: 5 })],
      display: [displayPost({ caption: "clean" })],
      trending: [displayPost({ id: "t", caption: "clean trend" })],
      campaignBrands: [brand({ brandName: "PublicBrand" })],
    });
    const profile = await getPublicCreatorProfile("katie");
    const serialized = JSON.stringify(profile);
    expect(serialized).not.toContain(SECRET_EMAIL);
    expect(serialized).not.toContain(SECRET_TOKEN);
    expect(profile).not.toHaveProperty("email");
    expect(profile).not.toHaveProperty("userId");
    expect(profile).not.toHaveProperty("contactEmail");
  });
});

// ─── getPublicCreatorProfile · happy path + security ─────────────────────────

describe("getPublicCreatorProfile · happy path", () => {
  it("assembles a public profile with the right slug/displayName/tags", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [account()],
      stats: [statsRow({ viewCount: 1000 })],
      display: [displayPost()],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile).not.toBeNull();
    expect(profile!.slug).toBe("katie");
    expect(profile!.displayName).toBe("Katie Creator"); // form.displayName wins
    // marketplaceTags present → used over niches.
    expect(profile!.tags).toEqual(["beauty"]);
    expect(profile!.headline).toBe("Top 1% UGC");
  });

  it("uses the form displayName verbatim (the creatorName/slug fallback is defensive)", async () => {
    // NOTE: PortfolioFormSchema requires displayName min(1), so a blank
    // displayName makes the stored formData fail the parse → the creator falls
    // back to a DEFAULT (portfolio-less) profile (the `|| creatorName || slug`
    // fallback in assemble() is therefore defensive — unreachable via a
    // schema-valid stored form). Here we just pin that a present form
    // displayName wins over the User account name.
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({ displayName: "Form Name" }),
        user: { name: "Account Name", image: null, marketplaceSlug: "katie" },
      }),
    );
    wireReads({ accounts: [account()], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.displayName).toBe("Form Name");
  });

  it("falls back to portfolio.form.niches for tags when marketplaceTags is empty", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({ marketplaceTags: [] }),
    );
    wireReads({ accounts: [], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.tags).toEqual(["beauty", "fitness"]);
  });

  it("resolves generatedSiteUrl from the subdomain on a LIVE status", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.generatedSiteUrl).toBe("https://katie.rippleugc.com");
  });

  it("returns a null generatedSiteUrl when the status is not live", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({ status: "COMPLETE" }),
    );
    wireReads({ accounts: [], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.generatedSiteUrl).toBeNull();
  });

  it("a portfolio-enriched profile ALSO carries trending + merged campaign brands", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          brands: [{ brandId: "brand-1", name: "TurboAI", websiteUrl: "https://turbo.ai" }],
        }),
      }),
    );
    wireReads({
      accounts: [account()],
      stats: [statsRow({ viewCount: 10 })],
      display: [displayPost({ id: "viral-1", viewCount: 10 })],
      trending: [displayPost({ id: "trend-1", viewCount: 3 })],
      // A campaign brand the portfolio does NOT already list → it ADDS.
      campaignBrands: [brand({ id: "brand-2", brandName: "CampaignOnly" })],
    });
    const profile = await getPublicCreatorProfile("katie");
    // Trending split present alongside the curated viral set.
    expect(profile!.trendingVideos.map((v) => v.postId)).toEqual(["trend-1"]);
    expect(profile!.topVideos.map((v) => v.postId)).toEqual(["viral-1"]);
    // Live memberships only. Form-saved TurboAI does not stay on the slider.
    expect(profile!.brands.map((b) => b.name)).toEqual(["CampaignOnly"]);
  });

  it("form-saved brands do not keep a left deal on the public slider", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          brands: [{ brandId: "brand-1", name: "TurboAI (curated)", websiteUrl: "https://turbo.ai" }],
        }),
      }),
    );
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [displayPost()],
      campaignBrands: [brand({ id: "brand-1", brandName: "TurboAI (campaign)" })],
    });
    const joined = await getPublicCreatorProfile("katie");
    expect(joined!.brands.filter((b) => b.key === "brand-1")).toHaveLength(1);
    expect(joined!.brands[0].name).toBe("TurboAI (campaign)");
    wireReads({ accounts: [], stats: [statsRow()], display: [displayPost()] });
    const left = await getPublicCreatorProfile("katie");
    expect(left!.brands.map((b) => b.key)).not.toContain("brand-1");
  });
});

describe("getPublicCreatorProfile · SECURITY (no PII / tokens / raw paths)", () => {
  it("the public DTO never contains the seeded secret email or token", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        // Seed secrets in places the row carries them (these must be stripped).
        formData: baseForm({
          email: SECRET_EMAIL,
          contactEmail: "katie@public.example",
        }),
        // A hostile/extra column that must never be echoed.
        oauthAccessToken: SECRET_TOKEN,
      }),
    );
    wireReads({
      accounts: [account({ profilePictureUrl: "https://x/pic.jpg" })],
      stats: [statsRow({ viewCount: 5 })],
      display: [displayPost({ caption: "clean caption" })],
    });
    const profile = await getPublicCreatorProfile("katie");
    const serialized = JSON.stringify(profile);
    expect(serialized).not.toContain(SECRET_EMAIL);
    expect(serialized).not.toContain(SECRET_TOKEN);
    expect(profile!.publicEmail).toBe("katie@public.example");
    expect(serialized).not.toMatch(/contactEmail/i);
    expect(profile).not.toHaveProperty("email");
    expect(profile).not.toHaveProperty("contactEmail");
    expect(profile).not.toHaveProperty("userId");
  });

  it("avatarUrl is NEVER the raw stored User.image storage path", async () => {
    const rawPath = "avatars/u1/p.jpg"; // a Supabase storage path, not a URL
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        user: { name: "Katie", image: rawPath, marketplaceSlug: "katie" },
      }),
    );
    wireReads({ accounts: [], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    // Must be the getPublicUrl CDN result, never the bare key.
    expect(profile!.avatarUrl).not.toBe(rawPath);
    expect(profile!.avatarUrl).toBe(`https://cdn.example.com/${rawPath}`);
  });

  it("a full https User.image goes through the thumbnail proxy, not raw", async () => {
    const httpsImage = "https://lh3.googleusercontent.com/a/pic";
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        user: { name: "Katie", image: httpsImage, marketplaceSlug: "katie" },
      }),
    );
    wireReads({ accounts: [], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.avatarUrl).toBe(`proxied::${httpsImage}`);
  });

  it("a null User.image yields a null avatarUrl (no crash, no leak)", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        user: { name: "Katie", image: null, marketplaceSlug: "katie" },
      }),
    );
    wireReads({ accounts: [], stats: [], display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.avatarUrl).toBeNull();
  });

  it("video thumbnails use the public self-heal endpoint (never the raw stored mediaUrl)", async () => {
    const rawMedia = "https://scontent.cdninstagram.com/raw.jpg";
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [displayPost({ mediaUrl: rawMedia })],
    });
    const profile = await getPublicCreatorProfile("katie");
    // The self-heal proxy (recovers + durably mirrors expired IG/TikTok CDN
    // URLs), NOT the raw signed URL and NOT the pass-through byte forwarder.
    expect(profile!.topVideos[0].thumbnailUrl).toBe(
      "/api/marketplace/thumbnail?postId=post-1",
    );
    // Leak canary: the raw signed CDN URL must never appear anywhere in the
    // public payload.
    expect(JSON.stringify(profile)).not.toContain(`"${rawMedia}"`);
  });
});

// ─── Stats (uncapped totals, deduped count) ──────────────────────────────────

describe("getPublicCreatorProfile · stats accuracy", () => {
  it("totalViews sums the UNCAPPED stats rows, not the (smaller) display set", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    // Stats pass: 5 rows summing to 1500. Display pass: only 1 row (smaller),
    // proving totals never come from the capped display fetch.
    wireReads({
      accounts: [],
      stats: [
        statsRow({ viewCount: 100 }),
        statsRow({ viewCount: 200 }),
        statsRow({ viewCount: 300 }),
        statsRow({ viewCount: 400 }),
        statsRow({ viewCount: 500 }),
      ],
      display: [displayPost({ viewCount: 999999 })],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.totalViews).toBe(1500);
    expect(profile!.campaignViews).toBe(0);
    expect(profile!.engagementRate).toBe(0);
  });

  it("campaignViews sums views on posts whose connected account has a campaignId", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [
        statsRow({
          viewCount: 100,
          connectedAccount: { campaignId: "camp-1" },
        }),
        statsRow({
          viewCount: 50,
          connectedAccount: { campaignId: "camp-1" },
        }),
        statsRow({
          viewCount: 999,
          connectedAccount: { campaignId: null },
        }),
      ],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.totalViews).toBe(1149);
    expect(profile!.campaignViews).toBe(150);
    expect(profile!.platformViews.find((s) => s.platform === "INSTAGRAM")?.value).toBe(1149);
    expect(JSON.stringify(profile)).not.toMatch(/earning|cpm|payout/i);
  });

  it("engagementRate is (likes+comments)/views, and 0 when views are 0", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [
        statsRow({ viewCount: 100, likeCount: 3, commentCount: 1 }),
        statsRow({ viewCount: 100, likeCount: 4, commentCount: 0 }),
      ],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    // (3+1 + 4+0) / 200 = 0.04
    expect(profile!.engagementRate).toBeCloseTo(0.04, 8);
  });

  it("engagementRate is 0 (not NaN) when views are 0", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [statsRow({ viewCount: 0, likeCount: 10, commentCount: 2 })],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.engagementRate).toBe(0);
    expect(Number.isNaN(profile!.engagementRate)).toBe(false);
  });

  it("videoCount de-dupes cross-posts that share one unifiedVideoId", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    // Three rows: two share uv-1 (one video), one standalone → 2 distinct works.
    wireReads({
      accounts: [],
      stats: [
        statsRow({ platform: "INSTAGRAM", unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        statsRow({ platform: "TIKTOK", unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        statsRow({ platform: "YOUTUBE", unifiedVideoLink: null }),
      ],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.videoCount).toBe(2);
    expect(profile!.platformVideos.reduce((s, r) => s + r.value, 0)).toBe(3);
  });

  it("stats query includes synced posts with no mediaUrl; display query still requires one", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [statsRow({ viewCount: 800, viewsSyncedAt: new Date("2026-08-01") })],
      display: [],
    });
    await getPublicCreatorProfile("katie");
    const calls = mockPrisma.platformPost.findMany.mock.calls.map(
      (c) => c[0] as { where?: Record<string, unknown>; take?: number },
    );
    const statsCall = calls.find(
      (c) => !c.take && !(c.where as { postedAt?: unknown } | undefined)?.postedAt,
    );
    const displayCall = calls.find((c) => c.take);
    expect(statsCall?.where).toBeDefined();
    expect(statsCall?.where).not.toHaveProperty("mediaUrl");
    expect(displayCall?.where).toMatchObject({ mediaUrl: { not: null } });
  });

  it("includes a synced post without a media URL in counts and views when it has a real reading", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [
        statsRow({
          viewCount: 800,
          likeCount: 8,
          commentCount: 2,
          viewsSyncedAt: new Date("2026-08-01"),
        }),
      ],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.totalViews).toBe(800);
    expect(profile!.videoCount).toBe(1);
    expect(profile!.engagementRate).toBeCloseTo(10 / 800, 8);
  });

  it("does not treat a missing view reading as 0 in totals, engagement, or the 0-view bucket", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [
        statsRow({
          viewCount: 100,
          likeCount: 5,
          commentCount: 1,
          viewsSyncedAt: new Date("2026-08-01"),
        }),
        statsRow({
          viewCount: 0,
          likeCount: 99,
          commentCount: 9,
          viewsSyncedAt: null,
        }),
      ],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.totalViews).toBe(100);
    // CORRECTED EXPECTATION, NOT A WEAKENED ONE. This used to assert 0.06 —
    // (5 + 1) / 100 — because the row whose VIEWS never synced was dropped
    // WHOLE, taking its 99 likes and 9 comments with it. `viewsSyncedAt` says
    // nothing about likes/comments: those are real provider readings. The
    // correct numerator is every interaction on every row, (5 + 1 + 99 + 9),
    // over the views we actually know about. Every other assertion in this
    // test is unchanged — totalViews still excludes the unknown reading.
    expect(profile!.engagementRate).toBeCloseTo(114 / 100, 8);
    expect(profile!.viewDistribution.find((b) => b.label === "0")?.count).toBe(0);
    expect(profile!.videoCount).toBe(2);
    expect(profile!.analyticsPosts?.some((p) => p.viewCount == null)).toBe(true);
  });

  /**
   * A public portfolio is a sales document a creator sends to brands. It used
   * to render TWO engagement totals, one above the other, from two independent
   * sums over the same rows: the KPI tile's rate dropped whole rows on
   * `hasNoViewReading`, the chart card's "N likes · M comments" subtitle
   * dropped none. Measured on production 2026-08-25: 3968 likes and 705
   * comments discarded across 1927 rows; the worst single portfolio printed
   * "38384 likes · 2946 comments" beside a rate computed from 36769
   * interactions (3.94% instead of 4.43%).
   *
   * The rate is now DERIVED from the chart totals, so the fix is not "both
   * happen to agree today" — there is only one sum left to disagree with.
   */
  it("engagement rate and the likes/comments subtitle come from ONE sum", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [
        statsRow({
          viewCount: 1000,
          likeCount: 40,
          commentCount: 10,
          viewsSyncedAt: new Date("2026-08-01"),
        }),
        // Views never synced. Its 99 likes / 9 comments are real readings and
        // must reach BOTH numbers.
        statsRow({
          viewCount: 0,
          likeCount: 99,
          commentCount: 9,
          viewsSyncedAt: null,
        }),
      ],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");

    expect(profile!.totalLikes).toBe(139);
    expect(profile!.totalComments).toBe(19);
    // The tile's rate must be exactly the subtitle's numbers over known views.
    expect(profile!.engagementRate).toBeCloseTo(
      (profile!.totalLikes! + profile!.totalComments!) / profile!.totalViews,
      10,
    );
    // The literal defect: the numerator short by the dropped row's 108.
    expect(profile!.engagementRate).not.toBeCloseTo(50 / 1000, 8);
  });

  it("keeps every stats row on analyticsPosts and all-time series (no 400 cap)", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    const stats = Array.from({ length: 450 }, (_, i) =>
      statsRow({
        viewCount: 2,
        postedAt: new Date(Date.UTC(2024, 0, 1 + (i % 28), (i % 12) + 1)),
      }),
    );
    wireReads({ accounts: [], stats, display: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.analyticsPosts).toHaveLength(450);
    expect(profile!.totalViews).toBe(900);
    expect(profile!.viewsSeries.reduce((s, p) => s + p.views, 0)).toBe(900);
    expect(
      profile!.platformViews.reduce((s, r) => s + r.value, 0),
    ).toBe(900);
  });

  it("drops a fake showcase brand that is not in the open UGC Deal catalog", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(
      creatorUser({
        marketplaceProfile: {
          showcaseBrands: [
            {
              key: "fake-nike",
              name: "Nike",
              logoUrl: "https://evil.example/n.png",
              websiteUrl: "https://evil.example",
            },
          ],
        },
      }),
    );
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [], stats: [], display: [], joinableCatalog: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.brands.map((b) => b.key)).not.toContain("fake-nike");
    expect(profile!.brands.map((b) => b.name)).not.toContain("Nike");
  });
});

// ─── Followers ───────────────────────────────────────────────────────────────

describe("getPublicCreatorProfile · followers split", () => {
  it("sums followers and splits by platform (FACEBOOK included)", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [
        account({ id: "a", platform: "INSTAGRAM", followersCount: 1000 }),
        account({ id: "b", platform: "TIKTOK", followersCount: 250 }),
        account({ id: "c", platform: "YOUTUBE", followersCount: 70 }),
        account({ id: "d", platform: "FACEBOOK", followersCount: 30 }),
        account({ id: "e", platform: "INSTAGRAM", followersCount: null }),
      ],
      stats: [],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.followers).toBe(1350);
    expect(profile!.followersByPlatform).toEqual({
      INSTAGRAM: 1000,
      TIKTOK: 250,
      YOUTUBE: 70,
      FACEBOOK: 30,
    });
  });

  it("an unknown platform value doesn't crash and isn't added to the split", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [
        account({ id: "a", platform: "INSTAGRAM", followersCount: 100 }),
        account({ id: "x", platform: "PINTEREST", followersCount: 50 }),
      ],
      stats: [],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    // followers total still includes the unknown platform's count…
    expect(profile!.followers).toBe(150);
    // …but the per-platform split only carries the four known platforms.
    expect(profile!.followersByPlatform).toEqual({
      INSTAGRAM: 100,
      TIKTOK: 0,
      YOUTUBE: 0,
      FACEBOOK: 0,
    });
  });
});

// ─── Curation ordering ───────────────────────────────────────────────────────

describe("getPublicCreatorProfile · curation ordering", () => {
  it("featuredPostIds put those posts first in topVideos", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          profileCuration: {
            featuredPostIds: ["post-c", "post-a"],
            featuredAccountIds: [],
            featuredBrandIds: [],
          },
        }),
      }),
    );
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [
        displayPost({ id: "post-a", viewCount: 10 }),
        displayPost({ id: "post-b", viewCount: 9 }),
        displayPost({ id: "post-c", viewCount: 8 }),
      ],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.topVideos.map((v) => v.postId)).toEqual([
      "post-c",
      "post-a",
      "post-b",
    ]);
  });

  it("a FOREIGN/unknown featured id contributes nothing (never surfaces other content)", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          profileCuration: {
            featuredPostIds: ["post-from-another-creator"],
            featuredAccountIds: [],
            featuredBrandIds: [],
          },
        }),
      }),
    );
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [displayPost({ id: "post-a" })],
      byId: [], // owned-scope fetch for the foreign id returns NOTHING
    });
    const profile = await getPublicCreatorProfile("katie");
    // Only the creator's own post survives; the foreign id added zero rows.
    expect(profile!.topVideos.map((v) => v.postId)).toEqual(["post-a"]);
  });

  it("a featured id OUTSIDE the display cap is fetched (loadPostsByIds) and still appears first", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          profileCuration: {
            featuredPostIds: ["post-deep"],
            featuredAccountIds: [],
            featuredBrandIds: [],
          },
        }),
      }),
    );
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [displayPost({ id: "post-a" }), displayPost({ id: "post-b" })],
      // post-deep is outside the display set → loadPostsByIds returns it.
      byId: [displayPost({ id: "post-deep", viewCount: 1 })],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.topVideos.map((v) => v.postId)).toEqual([
      "post-deep",
      "post-a",
      "post-b",
    ]);
    // And the loadPostsByIds query was scoped by id AND the owned-post where.
    const byIdCall = mockPrisma.platformPost.findMany.mock.calls.find(
      (c: any) => c[0]?.where?.id?.in,
    );
    expect(byIdCall).toBeDefined();
    expect(byIdCall![0].where.id.in).toEqual(["post-deep"]);
    expect(byIdCall![0].where.connectedAccount.userId).toBe("creator-1");
  });

  it("featuredAccountIds reorder the accounts", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          profileCuration: {
            featuredPostIds: [],
            featuredAccountIds: ["acc-low"],
            featuredBrandIds: [],
          },
        }),
      }),
    );
    wireReads({
      accounts: [
        account({ id: "acc-high", followersCount: 9000 }),
        account({ id: "acc-low", followersCount: 1 }),
      ],
      stats: [],
      display: [],
    });
    const profile = await getPublicCreatorProfile("katie");
    // Default order is followers desc (acc-high first); curation pins acc-low.
    expect(profile!.topAccounts.map((a) => a.id)).toEqual([
      "acc-low",
      "acc-high",
    ]);
  });

  it("featuredBrandIds do not hide new joins or inject form-only brands", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          brands: [
            { brandId: "brand-1", name: "TurboAI" },
            { name: "GlowCo" },
          ],
          profileCuration: {
            featuredPostIds: [],
            featuredAccountIds: [],
            featuredBrandIds: ["GlowCo"],
          },
        }),
      }),
    );
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      membershipBrands: [brand({ id: "folk-brand", brandName: "Folk" })],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.brands.map((b) => b.name)).toEqual(["Folk"]);
  });

  it("joining a UGC deal appears on the public portfolio without a settings save", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        formData: baseForm({
          profileCuration: {
            featuredPostIds: [],
            featuredAccountIds: [],
            featuredBrandIds: ["GlowCo"],
          },
        }),
      }),
    );
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      membershipBrands: [brand({ id: "folk-brand", brandName: "Folk" })],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.brands.some((b) => b.name === "Folk")).toBe(true);
  });

  it("leaving a UGC deal drops it from the public portfolio", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      membershipBrands: [brand({ id: "folk-brand", brandName: "Folk" })],
    });
    const joined = await getPublicCreatorProfile("katie");
    expect(joined!.brands.map((b) => b.name)).toContain("Folk");
    wireReads({ accounts: [], stats: [], display: [], membershipBrands: [] });
    const left = await getPublicCreatorProfile("katie");
    expect(left!.brands.map((b) => b.name)).not.toContain("Folk");
  });

  it("creating a UGC deal appears on the public portfolio without a settings save", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      createdDeals: [
        {
          id: "deal-folk",
          name: "Folk Summer",
          logo: null,
          masterCampaignId: null,
          brand: null,
        },
      ],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.brands.map((b) => b.name)).toContain("Folk Summer");
  });

  it("hiddenBrandIds hide a live membership from the public slider", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({
        user: {
          name: "Katie Real Name",
          image: "https://lh3.googleusercontent.com/a/pic",
          marketplaceSlug: "katie",
          marketplaceProfile: { hiddenBrandIds: ["folk-brand"] },
        },
      }),
    );
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      membershipBrands: [brand({ id: "folk-brand", brandName: "Folk" })],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.brands.map((b) => b.name)).not.toContain("Folk");
  });

  it("with no curation, topVideos keeps the default (display) order", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [statsRow()],
      display: [
        displayPost({ id: "post-a" }),
        displayPost({ id: "post-b" }),
        displayPost({ id: "post-c" }),
      ],
    });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.topVideos.map((v) => v.postId)).toEqual([
      "post-a",
      "post-b",
      "post-c",
    ]);
    // No featured ids → no loadPostsByIds query at all.
    const byIdCall = mockPrisma.platformPost.findMany.mock.calls.find(
      (c: any) => c[0]?.where?.id?.in,
    );
    expect(byIdCall).toBeUndefined();
  });
});

// ─── getCreatorProfileEditorData ─────────────────────────────────────────────

describe("getCreatorProfileEditorData", () => {
  it("returns hasPortfolio:false BUT a usable payload (hidden + preview) when the creator has no portfolio", async () => {
    // Under the all-creators marketplace, a portfolio-less creator is STILL a
    // member: they get their hidden state + a DEFAULT live preview, never a
    // dead-end "create a portfolio first".
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({
      name: "Solo Katie",
      image: null,
      marketplaceHidden: false,
      marketplaceSlug: "katie",
      creatorHeadline: "Beauty UGC",
      creatorBio: "I make skincare content.",
    });
    wireReads({
      accounts: [account({ followersCount: 7 })],
      stats: [statsRow({ viewCount: 90 })],
      display: [displayPost()],
      trending: [],
    });
    const data = await getCreatorProfileEditorData("creator-1");
    expect(data.hasPortfolio).toBe(false);
    // The Hide toggle binds to settings.hidden — present even with no portfolio.
    expect(data.settings.hidden).toBe(false);
    expect(data.settings.listed).toBe(false);
    expect(data.slug).toBe("katie");
    // A live preview is built so the editor can render it (NOT null).
    expect(data.preview).not.toBeNull();
    expect(data.preview!.followers).toBe(7);
    expect(data.preview!.totalViews).toBe(90);
    // displayName seeds from the User name so the form isn't blank.
    expect(data.settings.displayName).toBe("Solo Katie");
    expect(data.settings.headline).toBe("Beauty UGC");
    expect(data.settings.bio).toBe("I make skincare content.");
    expect(data.preview!.headline).toBe("Beauty UGC");
    expect(data.preview!.bio).toBe("I make skincare content.");
  });

  it("reflects a HIDDEN portfolio-less creator's opt-out state", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({
      name: "Hidden Katie",
      image: null,
      marketplaceHidden: true,
      marketplaceSlug: "katie",
    });
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const data = await getCreatorProfileEditorData("creator-1");
    expect(data.hasPortfolio).toBe(false);
    expect(data.settings.hidden).toBe(true);
  });

  it("scopes the editor queries to the session creatorId (no IDOR), excluding deleted", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    await getCreatorProfileEditorData("creator-1");
    const where = mockPrisma.portfolio.findFirst.mock.calls[0][0].where;
    expect(where.userId).toBe("creator-1");
    expect(where.status).toEqual({ not: "DELETED" });
    // The identity/opt-out read is also scoped to the session creator.
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "creator-1" } }),
    );
  });

  it("returns hasPortfolio:false (still with hidden + preview) when stored formData is invalid", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({ formData: { junk: true } }),
    );
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const data = await getCreatorProfileEditorData("creator-1");
    expect(data.hasPortfolio).toBe(false);
    // Falls back to the default-profile build, not a dead end.
    expect(data.preview).not.toBeNull();
    expect(data.settings.hidden).toBe(false);
  });

  it("builds full editor data (settings incl. hidden, preview) on a healthy portfolio", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    mockPrisma.user.findUnique.mockResolvedValue({
      name: "Katie Real Name",
      image: null,
      marketplaceHidden: true,
      marketplaceSlug: "katie",
    });
    wireReads({
      accounts: [account()],
      stats: [
        statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-2" } }),
        statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-3" } }),
      ],
      display: [displayPost()],
    });
    const data = await getCreatorProfileEditorData("creator-1");
    expect(data.hasPortfolio).toBe(true);
    expect(data.slug).toBe("katie");
    expect(data.settings.displayName).toBe("Katie Creator");
    expect(data.preview!.videoCount).toBe(3);
    // hidden comes from User.marketplaceHidden, not the portfolio.
    expect(data.settings.hidden).toBe(true);
    expect(data.settings.publicEmail).toBe("katie@public.example");
    expect(data.suggestedNiches).toEqual([]);
    expect(data.pool.accounts).toHaveLength(1);
  });

  it("no longer reports any eligibility gate (listing is not gated)", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-1" } })],
      display: [],
    });
    const data = await getCreatorProfileEditorData("creator-1");
    // The payload no longer carries an eligibility object at all.
    expect(data).not.toHaveProperty("eligibility");
    expect(data.hasPortfolio).toBe(true);
  });

  it("mints a marketplaceSlug on editor load when the creator has none", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockImplementation(
      (arg: { where?: { id?: string; marketplaceSlug?: string } }) => {
        if (arg?.where?.id) {
          return Promise.resolve({
            name: "Solo Katie",
            email: "solo@example.com",
            image: null,
            marketplaceHidden: false,
            marketplaceSlug: null,
          });
        }
        // isSlugTaken lookup — free.
        return Promise.resolve(null);
      },
    );
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const data = await getCreatorProfileEditorData("creator-1");
    expect(data.slug).toBe("solo-katie");
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: { marketplaceSlug: "solo-katie" },
    });
  });
});

// ─── savePortfolioProfileSchema (input validation) ───────────────────────────

describe("savePortfolioProfileSchema", () => {
  const valid = {
    hidden: false,
    listed: false,
    tags: ["Beauty"],
    headline: "hi",
    displayName: "Katie",
    bio: "bio",
    tagline: "tag",
    niches: ["beauty"],
    curation: {
      featuredPostIds: ["p1"],
      featuredAccountIds: ["a1"],
      featuredBrandIds: ["b1"],
    },
  };

  it("accepts a valid payload", () => {
    expect(savePortfolioProfileSchema.safeParse(valid).success).toBe(true);
  });

  it("requires the hidden flag", () => {
    const { hidden, ...rest } = valid;
    expect(savePortfolioProfileSchema.safeParse(rest).success).toBe(false);
  });

  it("accepts hidden:true", () => {
    expect(
      savePortfolioProfileSchema.safeParse({ ...valid, hidden: true }).success,
    ).toBe(true);
  });

  it("rejects a missing displayName", () => {
    const { displayName, ...rest } = valid;
    expect(savePortfolioProfileSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects an empty displayName", () => {
    expect(
      savePortfolioProfileSchema.safeParse({ ...valid, displayName: "" }).success,
    ).toBe(false);
  });

  it("accepts empty niches", () => {
    expect(
      savePortfolioProfileSchema.safeParse({ ...valid, niches: [] }).success,
    ).toBe(true);
  });

  it("rejects more than 10 tags (over cap)", () => {
    const tags = Array.from({ length: 11 }, (_, i) => `tag${i}`);
    expect(
      savePortfolioProfileSchema.safeParse({ ...valid, tags }).success,
    ).toBe(false);
  });

  it("rejects curation arrays over cap (>12 featuredPostIds)", () => {
    const featuredPostIds = Array.from({ length: 13 }, (_, i) => `p${i}`);
    expect(
      savePortfolioProfileSchema.safeParse({
        ...valid,
        curation: { ...valid.curation, featuredPostIds },
      }).success,
    ).toBe(false);
  });

  it("rejects a bio over the creatorBio 1000-char cap", () => {
    expect(
      savePortfolioProfileSchema.safeParse({
        ...valid,
        bio: "x".repeat(CREATOR_BIO_MAX + 1),
      }).success,
    ).toBe(false);
  });

  it("accepts a bio at the 1000-char cap", () => {
    expect(
      savePortfolioProfileSchema.safeParse({
        ...valid,
        bio: "x".repeat(CREATOR_BIO_MAX),
      }).success,
    ).toBe(true);
  });

    it("applies defaults for omitted optional fields (incl. listed→false)", () => {
    const parsed = savePortfolioProfileSchema.parse({
      hidden: true,
      displayName: "Katie",
      niches: ["beauty"],
    });
    expect(parsed.listed).toBe(false);
    expect(parsed.tags).toEqual([]);
    expect(parsed.headline).toBeNull();
    expect(parsed.bio).toBeNull();
    expect(parsed.tagline).toBeNull();
    expect(parsed.publicEmail).toBeNull();
    expect(parsed.curation).toEqual({
      featuredPostIds: [],
      featuredAccountIds: [],
      featuredBrandIds: [],
      hiddenBrandIds: [],
      showcaseBrands: [],
    });
  });
});

// ─── savePortfolioProfile ────────────────────────────────────────────────────

const goodInput = savePortfolioProfileSchema.parse({
  hidden: false,
  listed: false,
  // Mixed-case + duplicate tags exercise normalizeTags (lowercase + de-dupe).
  // (The schema trims + rejects blanks, so blank-stripping can't be tested via
  // a parsed input — it's defense-in-depth inside normalizeTags.)
  tags: ["Beauty", "beauty", "FITNESS"],
  headline: "new headline",
  displayName: "Katie Updated",
  bio: "new bio",
  tagline: "new tagline",
  niches: ["beauty", "fitness"],
  publicEmail: "hi@public.example",
  curation: {
    featuredPostIds: ["post-1"],
    featuredAccountIds: ["acc-1"],
    featuredBrandIds: ["brand-1"],
  },
});

describe("savePortfolioProfile · hidden opt-out (no portfolio required, no IDOR)", () => {
  it("persists marketplaceHidden via user.update scoped to the session creatorId", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [], stats: [], display: [] });
    await savePortfolioProfile("creator-1", { ...goodInput, hidden: true });
    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    const updateArg = mockPrisma.user.update.mock.calls[0][0];
    // Scoped to the SESSION creator id (never a client-supplied id) → no IDOR.
    expect(updateArg.where).toEqual({ id: "creator-1" });
    expect(updateArg.data).toEqual({
      marketplaceHidden: true,
      name: "Katie Updated",
      creatorHeadline: "new headline",
      creatorBio: "new bio",
      marketplaceProfile: {
        niches: ["beauty", "fitness"],
        publicEmail: "hi@public.example",
        display: {
          stats: {
            totalViews: true,
            campaignViews: true,
            videos: true,
            followers: true,
            engagement: true,
          },
          charts: {
            viewsOverTime: true,
            engagement: true,
            dealViews: true,
            platformViews: true,
            platformVideos: true,
            viewDistribution: true,
          },
        },
        featuredBrandIds: ["brand-1"],
        hiddenBrandIds: [],
        showcaseBrands: [],
      },
    });
  });

  it("writes the opt-out even when the creator has NO portfolio (still ok:true)", async () => {
    // No portfolio row at all — the hide flag must still persist.
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({
      name: "Solo Katie",
      image: null,
      marketplaceHidden: true,
      marketplaceSlug: "katie",
    });
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      hidden: true,
    });
    expect(res.ok).toBe(true);
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: {
        marketplaceHidden: true,
        name: "Katie Updated",
        creatorHeadline: "new headline",
        creatorBio: "new bio",
      marketplaceProfile: {
        niches: ["beauty", "fitness"],
        publicEmail: "hi@public.example",
        display: {
          stats: {
            totalViews: true,
            campaignViews: true,
            videos: true,
            followers: true,
            engagement: true,
          },
          charts: {
            viewsOverTime: true,
            engagement: true,
            dealViews: true,
            platformViews: true,
            platformVideos: true,
            viewDistribution: true,
          },
        },
        featuredBrandIds: ["brand-1"],
        hiddenBrandIds: [],
        showcaseBrands: [],
      },
      },
    });
    // No portfolio → no portfolio write at all.
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.portfolio.update).not.toHaveBeenCalled();
  });

  it("rejects unknown showcase UGC Deal ids", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [], stats: [], display: [], joinableCatalog: [] });
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      curation: {
        ...goodInput.curation,
        showcaseBrands: [
          {
            key: "fake-nike",
            name: "Nike",
            logoUrl: "https://evil.example/n.png",
            websiteUrl: "https://evil.example",
          },
        ],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.error).toMatch(/UGC Deal/);
    }
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("persists a catalog UGC Deal extra with catalog name, not the client name", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [],
      stats: [],
      display: [],
      joinableCatalog: [
        {
          id: "master-folk",
          name: "Folk",
          logo: null,
          brandId: "folk-brand",
          isMaster: true,
          userId: "folk-brand",
          brand: { brandName: "Folk", brandLogo: null, orgType: "BRAND" },
        },
      ],
    });
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      curation: {
        ...goodInput.curation,
        showcaseBrands: [
          {
            key: "folk-brand",
            name: "Definitely Nike",
            logoUrl: "https://evil.example/n.png",
            websiteUrl: "https://evil.example",
          },
        ],
      },
    });
    expect(res.ok).toBe(true);
    const updateArg = mockPrisma.user.update.mock.calls[0][0];
    expect(updateArg.data.marketplaceProfile.showcaseBrands).toEqual([
      {
        key: "folk-brand",
        name: "Folk",
        logoUrl: null,
        websiteUrl: null,
      },
    ]);
  });

    it("only ever queries the portfolio by the session creatorId", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    await savePortfolioProfile("creator-1", goodInput);
    const where = mockPrisma.portfolio.findFirst.mock.calls[0][0].where;
    expect(where.userId).toBe("creator-1");
    expect(where.status).toEqual({ not: "DELETED" });
  });

  it("returns 409 (and does NOT touch the portfolio) when a stored formData is invalid", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(
      portfolioRow({ formData: { junk: true } }),
    );
    const res = await savePortfolioProfile("creator-1", goodInput);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    // The bad portfolio row aborts BEFORE any write (the hide flag isn't saved
    // either — it's an all-or-nothing data error).
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

describe("savePortfolioProfile · no eligibility gate (listing is not gated)", () => {
  it("saves listed:true with ZERO content (no 422, the portfolio still writes)", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    // No accounts + no works — under the old model this 422'd; now it saves.
    wireReads({ accounts: [], stats: [statsRow()], display: [] });
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      listed: true,
    });
    expect(res.ok).toBe(true);
    expect(mockPrisma.portfolio.update).toHaveBeenCalled();
    const updateArg = mockPrisma.portfolio.update.mock.calls[0][0];
    expect(updateArg.data.marketplaceListed).toBe(true);
  });

  it("a listed save NEVER returns a 422 'not eligible' result", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [], stats: [], display: [] });
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      listed: true,
    });
    expect(res.ok).toBe(true);
    // Defensive: the result shape carries no eligibility reasons path anymore.
    if (res.ok) expect(res.data).not.toHaveProperty("eligibility");
  });
});

describe("savePortfolioProfile · happy save (write shape)", () => {
  /** Make BOTH the save findFirst and the post-save getCreatorProfileEditorData
   *  findFirst resolve a healthy portfolio with content. */
  function wireEligibleSave() {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({
      accounts: [account()],
      stats: [
        statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-2" } }),
        statsRow({ unifiedVideoLink: { unifiedVideoId: "uv-3" } }),
      ],
      display: [displayPost()],
    });
  }

  it("also persists the hidden opt-out alongside the portfolio write", async () => {
    wireEligibleSave();
    await savePortfolioProfile("creator-1", {
      ...goodInput,
      hidden: true,
      listed: true,
    });
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: {
        marketplaceHidden: true,
        name: "Katie Updated",
        creatorHeadline: "new headline",
        creatorBio: "new bio",
      marketplaceProfile: {
        niches: ["beauty", "fitness"],
        publicEmail: "hi@public.example",
        display: {
          stats: {
            totalViews: true,
            campaignViews: true,
            videos: true,
            followers: true,
            engagement: true,
          },
          charts: {
            viewsOverTime: true,
            engagement: true,
            dealViews: true,
            platformViews: true,
            platformVideos: true,
            viewDistribution: true,
          },
        },
        featuredBrandIds: ["brand-1"],
        hiddenBrandIds: [],
        showcaseBrands: [],
      },
      },
    });
    expect(mockPrisma.portfolio.update).toHaveBeenCalled();
  });

  it("writes normalized tags (lowercased + de-duped + blank-stripped)", async () => {
    wireEligibleSave();
    await savePortfolioProfile("creator-1", { ...goodInput, listed: true });
    const updateArg = mockPrisma.portfolio.update.mock.calls[0][0];
    // "Beauty","beauty","FITNESS","  " → ["beauty","fitness"]
    expect(updateArg.data.marketplaceTags).toEqual(["beauty", "fitness"]);
  });

  it("writes marketplaceListed + headline and increments briefVersion", async () => {
    wireEligibleSave();
    await savePortfolioProfile("creator-1", { ...goodInput, listed: true });
    const updateArg = mockPrisma.portfolio.update.mock.calls[0][0];
    expect(updateArg.where).toEqual({ id: "portfolio-1" });
    expect(updateArg.data.marketplaceListed).toBe(true);
    expect(updateArg.data.headline).toBe("new headline");
    expect(updateArg.data.briefVersion).toEqual({ increment: 1 });
  });

  it("merges the editable subset + profileCuration into the stored formData", async () => {
    wireEligibleSave();
    await savePortfolioProfile("creator-1", { ...goodInput, listed: true });
    const updateArg = mockPrisma.portfolio.update.mock.calls[0][0];
    const form = updateArg.data.formData;
    expect(form.displayName).toBe("Katie Updated");
    expect(form.bio).toBe("new bio");
    expect(form.tagline).toBe("new tagline");
    expect(form.niches).toEqual(["beauty", "fitness"]);
    expect(form.contactEmail).toBe("hi@public.example");
    expect(form.profileCuration).toEqual({
      featuredPostIds: ["post-1"],
      featuredAccountIds: ["acc-1"],
      featuredBrandIds: ["brand-1"],
    });
    // Untouched fields are preserved from the original form.
    expect(form.preferredSlug).toBe("katie");
  });

  it("unlists the creator's OTHER portfolios in the same transaction when listing", async () => {
    wireEligibleSave();
    await savePortfolioProfile("creator-1", { ...goodInput, listed: true });
    expect(mockPrisma.portfolio.updateMany).toHaveBeenCalledTimes(1);
    const unlistArg = mockPrisma.portfolio.updateMany.mock.calls[0][0];
    expect(unlistArg.where).toEqual({
      userId: "creator-1",
      id: { not: "portfolio-1" },
      marketplaceListed: true,
    });
    expect(unlistArg.data).toEqual({ marketplaceListed: false });
  });

  it("does NOT unlist other portfolios when saving as unlisted", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    wireReads({ accounts: [], stats: [], display: [] });
    await savePortfolioProfile("creator-1", { ...goodInput, listed: false });
    expect(mockPrisma.portfolio.updateMany).not.toHaveBeenCalled();
    const updateArg = mockPrisma.portfolio.update.mock.calls[0][0];
    expect(updateArg.data.marketplaceListed).toBe(false);
  });

  it("runs User and Portfolio writes on the same transaction client", async () => {
    wireEligibleSave();
    const txUser = vi.fn().mockResolvedValue({});
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        user: { update: txUser },
        portfolio: {
          updateMany: (a: unknown) => mockPrisma.portfolio.updateMany(a),
          update: (a: unknown) => mockPrisma.portfolio.update(a),
        },
      }),
    );
    await savePortfolioProfile("creator-1", { ...goodInput, listed: true });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(txUser).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.portfolio.update).toHaveBeenCalled();
  });

  it("does not keep User visibility when the Portfolio write fails", async () => {
    wireEligibleSave();
    const txUser = vi.fn().mockResolvedValue({});
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        user: { update: txUser },
        portfolio: {
          updateMany: (a: unknown) => mockPrisma.portfolio.updateMany(a),
          update: () => Promise.reject(new Error("portfolio write failed")),
        },
      }),
    );
    await expect(
      savePortfolioProfile("creator-1", { ...goodInput, listed: true }),
    ).rejects.toThrow("portfolio write failed");
    expect(txUser).toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("returns { ok:true, data } with freshly-rebuilt editor data", async () => {
    wireEligibleSave();
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      listed: true,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.hasPortfolio).toBe(true);
      expect(res.data.slug).toBe("katie");
    }
  });
});

// ─── Stress ──────────────────────────────────────────────────────────────────

describe("getPublicCreatorProfile · stress", () => {
  it("handles a large content set (5000 posts) and caps topVideos at 12", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(portfolioRow());
    const bigStats = Array.from({ length: 5000 }, (_, i) =>
      statsRow({ viewCount: 1, unifiedVideoLink: { unifiedVideoId: `uv-${i}` } }),
    );
    const bigDisplay = Array.from({ length: 48 }, (_, i) =>
      displayPost({ id: `post-${i}`, viewCount: 48 - i }),
    );
    wireReads({ accounts: [], stats: bigStats, display: bigDisplay });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.totalViews).toBe(5000);
    expect(profile!.videoCount).toBe(5000);
    expect(profile!.topVideos).toHaveLength(12);
  });
});

describe("savePortfolioProfile · public contact email overlay", () => {
  it("persists public contact email on User.marketplaceProfile when there is no portfolio", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({
      name: "Solo Katie",
      image: null,
      marketplaceHidden: false,
      marketplaceSlug: "katie",
    });
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const res = await savePortfolioProfile("creator-1", {
      ...goodInput,
      publicEmail: "work@brand.example",
    });
    expect(res.ok).toBe(true);
    const updateArg = mockPrisma.user.update.mock.calls[0][0];
    expect(updateArg.data.marketplaceProfile.publicEmail).toBe("work@brand.example");
    expect(updateArg.data.marketplaceProfile.niches).toEqual(["beauty", "fitness"]);
    expect(mockPrisma.portfolio.update).not.toHaveBeenCalled();
  });
});

describe("getPublicCreatorProfile · overlay email (no login leak)", () => {
  it("shows the saved public email on a portfolio-less profile", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(
      creatorUser({
        marketplaceProfile: {
          niches: ["beauty"],
          publicEmail: "work@brand.example",
        },
      }),
    );
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.publicEmail).toBe("work@brand.example");
    expect(JSON.stringify(profile)).not.toMatch(/secret-creator@private/i);
  });

  it("does not invent a public email from the login address", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(
      creatorUser({ marketplaceProfile: null, email: "secret-creator@private.example" }),
    );
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    wireReads({ accounts: [], stats: [], display: [], trending: [] });
    const profile = await getPublicCreatorProfile("katie");
    expect(profile!.publicEmail).toBeNull();
    expect(JSON.stringify(profile)).not.toMatch(/secret-creator@private/i);
  });
});
