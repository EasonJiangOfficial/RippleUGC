/**
 * Unit tests for the Creator-Marketplace public directory builder
 * (`lib/marketplace/directory.ts` — getMarketplaceDirectory + its internal
 * per-creator stats aggregation + portfolio enrichment).
 *
 * The directory powers GET /api/marketplace/creators and the SSR /marketplace
 * page: it returns lean, ranked, PUBLIC-safe cards (no PII/money/tokens) for
 * EVERY non-hidden CREATOR-role user — with or without a portfolio. A creator
 * WITH a (listed/most-recent non-deleted) portfolio inherits its headline,
 * discovery tags, and slug preference; a creator WITHOUT one still appears
 * (name + avatar + live stats + platforms, headline null, tags []). These tests
 * pin the User-based base query, the optional portfolio enrichment, lazy slug
 * generation, stats aggregation, filtering, sorting, pagination, and the
 * edge-case invariants the module's docblock promises.
 *
 * Mocked: `@/lib/prisma` (the data boundary — user.findMany [base],
 * portfolio.findMany [enrichment], connectedAccount.findMany + platformPost
 * .findMany [stats]), `@/lib/marketplace/slug` (getOrCreateMarketplaceSlug —
 * the lazy slug generator), plus the two URL helpers `resolveAvatarUrl` reaches
 * (`@/lib/storage` getPublicUrl + the thumbnail proxy). Those are mocked with
 * marker wrappers so a raw storage path is provably transformed (never echoed
 * as the bare key) — the same discipline as profile.test.ts. The REAL
 * `resolveAvatarUrl` runs through them, and the REAL, pure `buildPlatformVideos`
 * (@/lib/community/dashboard/content) runs through the mocked rows — it's the
 * deduped video-count source of truth, so mocking it would weaken the count
 * assertions.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// getOrCreateMarketplaceSlug: the lazy slug generator. Default returns a
// deterministic generated slug so "missing slug" cases are observable; tests
// that care assert the call args / the resulting card slug.
const mockGetOrCreateSlug = vi.hoisted(() => vi.fn());
vi.mock("@/lib/marketplace/slug", () => ({
  getOrCreateMarketplaceSlug: mockGetOrCreateSlug,
}));

// getPublicUrl: marker wrapper so a raw storage path is provably transformed
// into the CDN URL (never echoed verbatim as the avatar).
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.example.com/${path}`,
}));

// proxiedThumbUrl: identity-ish marker wrapper so a full https avatar provably
// passes through the proxy. Null → null.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied::${url}` : null,
}));

import {
  getMarketplaceDirectory,
  buildDirectoryCardsByUserId,
} from "@/lib/marketplace/directory";
import type { PortfolioFormValues } from "@/lib/portfolio/schema";

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A minimal, schema-VALID portfolio form (PortfolioFormSchema). */
function baseForm(over: Partial<PortfolioFormValues> = {}): PortfolioFormValues {
  return {
    email: "creator@example.com",
    displayName: "Katie Creator",
    preferredSlug: "katie",
    tagline: "I make things go viral",
    bio: "UGC creator for DTC brands.",
    location: "Austin, TX",
    niches: ["beauty", "fitness"],
    handles: [{ platform: "INSTAGRAM", handle: "katie" }],
    ...over,
  } as PortfolioFormValues;
}

/** A CREATOR-role user row as returned by the directory's base findMany. */
function userRow(over: Record<string, unknown> = {}) {
  return {
    id: "creator-1",
    name: "Katie Real Name",
    image: null,
    marketplaceSlug: "katie",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...over,
  };
}

/** A portfolio enrichment row as returned by the directory's portfolio select. */
function portfolioRow(over: Record<string, unknown> = {}) {
  return {
    slug: "katie",
    headline: "Top 1% UGC",
    marketplaceListed: true,
    marketplaceTags: ["beauty"],
    formData: baseForm(),
    userId: "creator-1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...over,
  };
}

/** A connectedAccount stats row (the directory's account select). */
function accountRow(over: Partial<{
  userId: string;
  platform: string;
  followersCount: number | null;
}> = {}) {
  return {
    userId: "creator-1",
    platform: "INSTAGRAM",
    followersCount: 100,
    ...over,
  };
}

/** A platformPost stats row (the directory's post select). */
function postRow(over: Partial<{
  viewCount: number;
  platform: string;
  connectedAccount: { userId: string } | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}> = {}) {
  return {
    viewCount: 0,
    platform: "INSTAGRAM",
    connectedAccount: { userId: "creator-1" },
    unifiedVideoLink: null,
    ...over,
  };
}

/**
 * Wire the bulk reads getMarketplaceDirectory issues:
 *  1. user.findMany — the creator scan (the base).
 *  2. portfolio.findMany — optional per-creator enrichment.
 *  3. connectedAccount.findMany — per-creator follower/platform stats.
 *  4. platformPost.findMany — per-creator view + deduped-video stats.
 */
function wire(opts: {
  users?: ReturnType<typeof userRow>[];
  portfolios?: ReturnType<typeof portfolioRow>[];
  accounts?: ReturnType<typeof accountRow>[];
  posts?: ReturnType<typeof postRow>[];
}) {
  mockPrisma.user.findMany.mockResolvedValue(opts.users ?? []);
  mockPrisma.portfolio.findMany.mockResolvedValue(opts.portfolios ?? []);
  mockPrisma.connectedAccount.findMany.mockResolvedValue(opts.accounts ?? []);
  mockPrisma.platformPost.findMany.mockResolvedValue(opts.posts ?? []);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: every user already has a slug, so the lazy generator isn't hit.
  // Tests that drop marketplaceSlug:null assert this fallback fires.
  mockGetOrCreateSlug.mockImplementation(async (userId: string) => `gen-${userId}`);
  wire({});
});

// ─── The creator-scan where filter (always public-safe) ──────────────────────

describe("getMarketplaceDirectory · creator-scan where filter", () => {
  it("scopes the base query to CREATOR-role, non-hidden users", async () => {
    await getMarketplaceDirectory({});
    const where = mockPrisma.user.findMany.mock.calls[0][0].where;
    expect(where.role).toBe("CREATOR");
    expect(where.marketplaceHidden).toBe(false);
  });

  it("gates the crawlable scan to VERIFIED + ESTABLISHED creators (anti-crawl)", async () => {
    // The /marketplace scan is Google's discovery entry point. It must exclude
    // (a) unverified self-signup shells and (b) empty creators (no connected
    // account AND no real portfolio) so an abusive throwaway profile can never be
    // CRAWLED into the index. Prisma is mocked, so we assert the exact where-clause
    // the DB would filter on. Dropping `emailVerified` or the established `OR` makes
    // these assertions RED — the intended mutation tripwires.
    await getMarketplaceDirectory({});
    const where = mockPrisma.user.findMany.mock.calls[0][0].where;
    expect(where.emailVerified).toBe(true);
    expect(where.OR).toEqual([
      { connectedAccounts: { some: { disconnectedAt: null } } },
      { portfolios: { some: { status: { not: "DELETED" } } } },
    ]);
  });

  it("does NOT push any tag filter down to the User query", async () => {
    // Tags live on the optional portfolio, not the user — the filter is applied
    // in memory, so the base query must stay tag-agnostic.
    await getMarketplaceDirectory({ tags: ["beauty"] });
    const where = mockPrisma.user.findMany.mock.calls[0][0].where;
    expect(where.marketplaceTags).toBeUndefined();
  });

  it("scopes the enrichment query to non-deleted portfolios for the scanned creators", async () => {
    wire({ users: [userRow({ id: "creator-a" }), userRow({ id: "creator-b" })] });
    await getMarketplaceDirectory({});
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    expect(where.userId).toEqual({ in: ["creator-a", "creator-b"] });
    expect(where.status).toEqual({ not: "DELETED" });
  });

  it("returns an empty result when there are no creators", async () => {
    wire({ users: [] });
    const result = await getMarketplaceDirectory({});
    expect(result).toEqual({ creators: [], total: 0, page: 1, limit: 24 });
    // No creators → no enrichment / stat queries needed (empty id set short-circuits).
    expect(mockPrisma.portfolio.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

// ─── Creators WITHOUT a portfolio (the all-creators model) ───────────────────

describe("getMarketplaceDirectory · portfolio-less creators", () => {
  it("lists a creator with NO portfolio: null headline, [] tags, but live stats", async () => {
    wire({
      users: [userRow({ id: "creator-1", name: "Nora No-Portfolio" })],
      portfolios: [], // no portfolio at all
      accounts: [accountRow({ followersCount: 321 })],
      posts: [postRow({ viewCount: 99 })],
    });
    const { creators, total } = await getMarketplaceDirectory({});
    expect(total).toBe(1);
    expect(creators[0]).toMatchObject({
      slug: "katie", // from User.marketplaceSlug
      displayName: "Nora No-Portfolio", // from User.name (no portfolio formData)
      headline: null,
      tags: [],
      totalViews: 99,
      followers: 321,
      videoCount: 1,
      platforms: ["INSTAGRAM"],
    });
  });

  it("displayName falls back to the slug when neither a portfolio nor a User.name exists", async () => {
    wire({
      users: [userRow({ id: "creator-1", name: null, marketplaceSlug: "katie" })],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].displayName).toBe("katie");
  });
});

// ─── Portfolio enrichment ────────────────────────────────────────────────────

describe("getMarketplaceDirectory · portfolio enrichment", () => {
  it("applies the portfolio headline + tags + displayName when a portfolio exists", async () => {
    wire({
      users: [userRow({ id: "creator-1", name: "Account Name" })],
      portfolios: [
        portfolioRow({
          headline: "Column Headline",
          marketplaceTags: ["beauty", "skincare"],
          formData: baseForm({ displayName: "Form Name" }),
        }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBe("Column Headline");
    expect(creators[0].tags).toEqual(["beauty", "skincare"]);
    // displayName prefers the portfolio formData over the User account name.
    expect(creators[0].displayName).toBe("Form Name");
  });

  it("falls back to formData.tagline for the headline when the column is null", async () => {
    wire({
      users: [userRow()],
      portfolios: [
        portfolioRow({ headline: null, formData: baseForm({ tagline: "Tagline fallback" }) }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBe("Tagline fallback");
  });

  it("headline is null when both the column AND the tagline are absent", async () => {
    wire({
      users: [userRow()],
      portfolios: [
        portfolioRow({ headline: null, formData: baseForm({ tagline: undefined }) }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBeNull();
  });

  it("falls back to formData.niches for tags when marketplaceTags is empty", async () => {
    wire({
      users: [userRow()],
      portfolios: [
        portfolioRow({ marketplaceTags: [], formData: baseForm({ niches: ["fitness", "wellness"] }) }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].tags).toEqual(["fitness", "wellness"]);
  });

  it("prefers the LISTED portfolio over a newer non-listed one (orderBy contract)", async () => {
    // The directory orders listed-first, newest-second, and takes the first row
    // per user. We hand it rows already in that order and assert the first wins.
    wire({
      users: [userRow({ id: "creator-1" })],
      portfolios: [
        portfolioRow({
          slug: "listed-one",
          marketplaceListed: true,
          headline: "Listed headline",
        }),
        portfolioRow({
          slug: "newer-unlisted",
          marketplaceListed: false,
          headline: "Unlisted headline",
        }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBe("Listed headline");
    // Requests listed-first ordering from the DB.
    const orderBy = mockPrisma.portfolio.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual([
      { marketplaceListed: "desc" },
      { createdAt: "desc" },
    ]);
  });

  it("uses an invalid-brief portfolio's headline but falls back to [] tags + User.name", async () => {
    wire({
      users: [userRow({ id: "creator-1", name: "Real Name" })],
      portfolios: [
        portfolioRow({
          headline: "Still has a headline",
          marketplaceTags: [], // no DB tags; formData niches unavailable (invalid)
          formData: { not: "a valid form" },
        }),
      ],
    });
    const { creators, total } = await getMarketplaceDirectory({});
    // Creator still appears (the all-creators model never drops a row).
    expect(total).toBe(1);
    expect(creators[0].headline).toBe("Still has a headline");
    expect(creators[0].tags).toEqual([]);
    expect(creators[0].displayName).toBe("Real Name");
  });
});

// ─── Avatar resolution ───────────────────────────────────────────────────────

describe("getMarketplaceDirectory · avatar resolution", () => {
  it("resolves a raw storage-path avatar via getPublicUrl (never the bare key)", async () => {
    const rawPath = "avatars/u1/p.jpg"; // a Supabase storage path, not a URL
    wire({ users: [userRow({ image: rawPath })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].avatarUrl).not.toBe(rawPath);
    expect(creators[0].avatarUrl).toBe(`https://cdn.example.com/${rawPath}`);
  });

  it("routes a full https avatar through the thumbnail proxy", async () => {
    const httpsImage = "https://lh3.googleusercontent.com/a/pic";
    wire({ users: [userRow({ image: httpsImage })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].avatarUrl).toBe(`proxied::${httpsImage}`);
  });

  it("yields a null avatarUrl for a null User.image (no crash, no leak)", async () => {
    wire({ users: [userRow({ image: null })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].avatarUrl).toBeNull();
  });
});

// ─── Slug resolution (canonical + lazy gen) ──────────────────────────────────

describe("getMarketplaceDirectory · slug resolution", () => {
  it("uses User.marketplaceSlug as the canonical card slug (no lazy gen)", async () => {
    wire({ users: [userRow({ id: "creator-1", marketplaceSlug: "canonical" })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].slug).toBe("canonical");
    expect(mockGetOrCreateSlug).not.toHaveBeenCalled();
  });

  it("lazily generates + persists a slug for a creator missing one", async () => {
    mockGetOrCreateSlug.mockResolvedValueOnce("freshly-generated");
    wire({ users: [userRow({ id: "creator-x", marketplaceSlug: null })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(mockGetOrCreateSlug).toHaveBeenCalledWith("creator-x");
    expect(creators[0].slug).toBe("freshly-generated");
  });

  it("falls back to a synthetic slug when lazy generation returns null", async () => {
    mockGetOrCreateSlug.mockResolvedValueOnce(null);
    wire({ users: [userRow({ id: "creator-y", marketplaceSlug: null })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].slug).toBe("creator-creator-y");
  });
});

// ─── Card shape ──────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · card mapping", () => {
  it("maps the full card shape (slug + all stats keys)", async () => {
    wire({
      users: [userRow({ id: "creator-1", marketplaceSlug: "katie" })],
      portfolios: [portfolioRow()],
      accounts: [accountRow({ followersCount: 500 })],
      posts: [postRow({ viewCount: 42 })],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0]).toMatchObject({
      slug: "katie",
      displayName: "Katie Creator",
      totalViews: 42,
      followers: 500,
      videoCount: 1,
      platforms: ["INSTAGRAM"],
    });
  });
});

// ─── Stats aggregation across the bulk queries ───────────────────────────────

describe("getMarketplaceDirectory · stats aggregation", () => {
  it("totalViews sums a creator's post viewCounts", async () => {
    wire({
      users: [userRow()],
      posts: [
        postRow({ viewCount: 100 }),
        postRow({ viewCount: 200 }),
        postRow({ viewCount: 300 }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].totalViews).toBe(600);
  });

  it("followers sum the creator's accounts' followersCount (null coalesced to 0)", async () => {
    wire({
      users: [userRow()],
      accounts: [
        accountRow({ platform: "INSTAGRAM", followersCount: 1000 }),
        accountRow({ platform: "TIKTOK", followersCount: 250 }),
        accountRow({ platform: "YOUTUBE", followersCount: null }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].followers).toBe(1250);
  });

  it("videoCount is DEDUPED — two cross-posts sharing one unifiedVideoId count once", async () => {
    wire({
      users: [userRow()],
      posts: [
        // Two copies of one video (cross-posted) share uv-1 → one video.
        postRow({ platform: "INSTAGRAM", unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        postRow({ platform: "TIKTOK", unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        // A standalone post counts on its own.
        postRow({ platform: "YOUTUBE", unifiedVideoLink: null }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    // 1 deduped cross-post + 1 standalone = 2 distinct works.
    expect(creators[0].videoCount).toBe(2);
  });

  it("standalone posts each count toward videoCount", async () => {
    wire({
      users: [userRow()],
      posts: [
        postRow({ platform: "INSTAGRAM", unifiedVideoLink: null }),
        postRow({ platform: "TIKTOK", unifiedVideoLink: null }),
        postRow({ platform: "YOUTUBE", unifiedVideoLink: null }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].videoCount).toBe(3);
  });

  it("platforms = the SET of the creator's account platforms (FACEBOOK included)", async () => {
    wire({
      users: [userRow()],
      accounts: [
        accountRow({ platform: "INSTAGRAM" }),
        accountRow({ platform: "INSTAGRAM" }), // duplicate → still one entry
        accountRow({ platform: "FACEBOOK" }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect([...creators[0].platforms].sort()).toEqual(["FACEBOOK", "INSTAGRAM"]);
  });

  it("an unknown account platform doesn't crash and isn't added to platforms", async () => {
    wire({
      users: [userRow()],
      accounts: [
        accountRow({ platform: "INSTAGRAM", followersCount: 100 }),
        accountRow({ platform: "PINTEREST", followersCount: 50 }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    // Followers still include the unknown platform's count…
    expect(creators[0].followers).toBe(150);
    // …but the platform set carries only the known one.
    expect(creators[0].platforms).toEqual(["INSTAGRAM"]);
  });

  it("a creator WITH accounts but NO posts → views 0, videoCount 0, followers summed", async () => {
    wire({
      users: [userRow()],
      accounts: [accountRow({ followersCount: 777 })],
      posts: [],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].totalViews).toBe(0);
    expect(creators[0].videoCount).toBe(0);
    expect(creators[0].followers).toBe(777);
  });

  it("a creator ABSENT from both stat queries → all-zero stats (zero fallback)", async () => {
    wire({
      users: [userRow({ id: "creator-lonely" })],
      accounts: [],
      posts: [],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0]).toMatchObject({
      totalViews: 0,
      followers: 0,
      videoCount: 0,
      platforms: [],
    });
  });

  it("attributes stats to the right creator across a multi-creator scan", async () => {
    wire({
      users: [
        userRow({ id: "creator-a", marketplaceSlug: "a" }),
        userRow({ id: "creator-b", marketplaceSlug: "b" }),
      ],
      accounts: [
        accountRow({ userId: "creator-a", platform: "INSTAGRAM", followersCount: 10 }),
        accountRow({ userId: "creator-b", platform: "TIKTOK", followersCount: 20 }),
      ],
      posts: [
        postRow({ viewCount: 5, connectedAccount: { userId: "creator-a" } }),
        postRow({ viewCount: 9, connectedAccount: { userId: "creator-b" } }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    const a = creators.find((c) => c.slug === "a")!;
    const b = creators.find((c) => c.slug === "b")!;
    expect(a.followers).toBe(10);
    expect(a.totalViews).toBe(5);
    expect(a.platforms).toEqual(["INSTAGRAM"]);
    expect(b.followers).toBe(20);
    expect(b.totalViews).toBe(9);
    expect(b.platforms).toEqual(["TIKTOK"]);
  });

  it("ignores a post row whose connectedAccount is null (no userId to attribute)", async () => {
    wire({
      users: [userRow()],
      posts: [
        postRow({ viewCount: 50, connectedAccount: { userId: "creator-1" } }),
        postRow({ viewCount: 999, connectedAccount: null }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    // The orphan post (null account) is skipped — only the owned 50 counts.
    expect(creators[0].totalViews).toBe(50);
    expect(creators[0].videoCount).toBe(1);
  });

  it("the post + account stat queries are scoped to the scanned userIds", async () => {
    wire({
      users: [userRow({ id: "creator-a" }), userRow({ id: "creator-b" })],
    });
    await getMarketplaceDirectory({});
    const acctWhere = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(acctWhere.userId).toEqual({ in: ["creator-a", "creator-b"] });
    expect(acctWhere.disconnectedAt).toBeNull();

    const postWhere = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(postWhere.connectedAccount.userId).toEqual({
      in: ["creator-a", "creator-b"],
    });
  });
});

// ─── Filtering ───────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · filtering", () => {
  /** Three portfolio-backed creators with distinct tags/headlines/names. */
  function threeCreators() {
    wire({
      users: [
        userRow({ id: "creator-a", marketplaceSlug: "a" }),
        userRow({ id: "creator-b", marketplaceSlug: "b" }),
        userRow({ id: "creator-c", marketplaceSlug: "c" }),
      ],
      portfolios: [
        portfolioRow({
          slug: "a",
          userId: "creator-a",
          headline: "Beauty expert",
          marketplaceTags: ["beauty", "skincare"],
          formData: baseForm({ displayName: "Alice" }),
        }),
        portfolioRow({
          slug: "b",
          userId: "creator-b",
          headline: "Fitness coach",
          marketplaceTags: ["fitness"],
          formData: baseForm({ displayName: "Bob" }),
        }),
        portfolioRow({
          slug: "c",
          userId: "creator-c",
          headline: "Travel vlogger",
          marketplaceTags: ["travel"],
          formData: baseForm({ displayName: "Carol" }),
        }),
      ],
      accounts: [
        accountRow({ userId: "creator-a", platform: "INSTAGRAM" }),
        accountRow({ userId: "creator-b", platform: "TIKTOK" }),
        accountRow({ userId: "creator-c", platform: "YOUTUBE" }),
      ],
    });
  }

  it("q matches the display name (case-insensitive)", async () => {
    threeCreators();
    const { creators, total } = await getMarketplaceDirectory({ q: "ALICE" });
    expect(creators.map((c) => c.slug)).toEqual(["a"]);
    expect(total).toBe(1);
  });

  it("q matches the headline (case-insensitive)", async () => {
    threeCreators();
    const { creators } = await getMarketplaceDirectory({ q: "fitness" });
    expect(creators.map((c) => c.slug)).toEqual(["b"]);
  });

  it("q matches a tag (case-insensitive)", async () => {
    threeCreators();
    const { creators } = await getMarketplaceDirectory({ q: "SKINcare" });
    expect(creators.map((c) => c.slug)).toEqual(["a"]);
  });

  it("a whitespace-only q is treated as no filter", async () => {
    threeCreators();
    const { total } = await getMarketplaceDirectory({ q: "   " });
    expect(total).toBe(3);
  });

  it("platform filter keeps only creators whose platforms include it", async () => {
    threeCreators();
    const { creators } = await getMarketplaceDirectory({ platform: "TIKTOK" });
    expect(creators.map((c) => c.slug)).toEqual(["b"]);
  });

  it("a tags filter is applied in memory (matches portfolio-derived tags)", async () => {
    threeCreators();
    const { creators, total } = await getMarketplaceDirectory({ tags: ["beauty"] });
    expect(creators.map((c) => c.slug)).toEqual(["a"]);
    expect(total).toBe(1);
  });

  it("a tags filter EXCLUDES portfolio-less creators (they carry no tags)", async () => {
    // One portfolio-backed creator (tagged), one bare creator (no portfolio).
    wire({
      users: [
        userRow({ id: "creator-a", marketplaceSlug: "a" }),
        userRow({ id: "creator-bare", marketplaceSlug: "bare" }),
      ],
      portfolios: [
        portfolioRow({ slug: "a", userId: "creator-a", marketplaceTags: ["beauty"] }),
      ],
    });
    const { creators, total } = await getMarketplaceDirectory({ tags: ["beauty"] });
    // Only the tagged, portfolio-backed creator survives the tag filter.
    expect(creators.map((c) => c.slug)).toEqual(["a"]);
    expect(total).toBe(1);
  });
});

// ─── Sorting ─────────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · sorting", () => {
  /** Three creators with controllable stats + tied metrics for tiebreak proof. */
  function rankable() {
    wire({
      users: [
        userRow({ id: "u-zed", marketplaceSlug: "zed", createdAt: new Date("2026-03-01T00:00:00Z") }),
        userRow({ id: "u-amy", marketplaceSlug: "amy", createdAt: new Date("2026-02-01T00:00:00Z") }),
        userRow({ id: "u-bob", marketplaceSlug: "bob", createdAt: new Date("2026-01-01T00:00:00Z") }),
      ],
      accounts: [
        accountRow({ userId: "u-zed", platform: "INSTAGRAM", followersCount: 50 }),
        accountRow({ userId: "u-amy", platform: "INSTAGRAM", followersCount: 50 }),
        accountRow({ userId: "u-bob", platform: "INSTAGRAM", followersCount: 10 }),
      ],
      posts: [
        // zed + amy tie on views (100); bob lower (10).
        postRow({ viewCount: 100, connectedAccount: { userId: "u-zed" } }),
        postRow({ viewCount: 100, connectedAccount: { userId: "u-amy" } }),
        postRow({ viewCount: 10, connectedAccount: { userId: "u-bob" } }),
        // video counts: zed 2, amy 1, bob 1.
        postRow({ viewCount: 0, connectedAccount: { userId: "u-zed" } }),
      ],
    });
  }

  it("views sorts descending with a stable slug tiebreak", async () => {
    rankable();
    const { creators } = await getMarketplaceDirectory({ sort: "views" });
    // zed(100) & amy(100) tie → slug asc (amy before zed); bob(10) last.
    expect(creators.map((c) => c.slug)).toEqual(["amy", "zed", "bob"]);
  });

  it("followers sorts descending with a stable slug tiebreak", async () => {
    rankable();
    const { creators } = await getMarketplaceDirectory({ sort: "followers" });
    // zed(50) & amy(50) tie → slug asc; bob(10) last.
    expect(creators.map((c) => c.slug)).toEqual(["amy", "zed", "bob"]);
  });

  it("videos sorts descending with a stable slug tiebreak", async () => {
    rankable();
    const { creators } = await getMarketplaceDirectory({ sort: "videos" });
    // zed has 2 videos; amy & bob have 1 each (tie → slug asc).
    expect(creators.map((c) => c.slug)).toEqual(["zed", "amy", "bob"]);
  });

  it("newest sorts by User.createdAt desc", async () => {
    rankable();
    const { creators } = await getMarketplaceDirectory({ sort: "newest" });
    // User.createdAt: zed (Mar) > amy (Feb) > bob (Jan).
    expect(creators.map((c) => c.slug)).toEqual(["zed", "amy", "bob"]);
  });

  it("defaults to newest when no sort is given", async () => {
    rankable();
    const { creators } = await getMarketplaceDirectory({});
    expect(creators.map((c) => c.slug)).toEqual(["zed", "amy", "bob"]);
  });
});

// ─── Pagination ──────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · pagination", () => {
  /** N creators, sortable deterministically by slug (s00..sNN). */
  function manyCreators(n: number) {
    const users = Array.from({ length: n }, (_, i) => {
      const idx = String(i).padStart(3, "0");
      return userRow({
        id: `u${idx}`,
        marketplaceSlug: `s${idx}`,
        // All same createdAt → rely on `views` sort (slug tiebreak) for a
        // deterministic order.
        createdAt: new Date("2026-01-01T00:00:00Z"),
      });
    });
    wire({ users, accounts: [], posts: [] });
  }

  it("slices the page by page/limit; total is the filtered count BEFORE pagination", async () => {
    manyCreators(30);
    const result = await getMarketplaceDirectory({
      sort: "views",
      page: 2,
      limit: 10,
    });
    expect(result.total).toBe(30); // pre-pagination filtered count
    expect(result.page).toBe(2);
    expect(result.limit).toBe(10);
    expect(result.creators).toHaveLength(10);
    // All zero-view → slug-asc tiebreak; page 2 of 10 = s010..s019.
    expect(result.creators[0].slug).toBe("s010");
    expect(result.creators[9].slug).toBe("s019");
  });

  it("returns an empty page when the page is past the end (total unchanged)", async () => {
    manyCreators(5);
    const result = await getMarketplaceDirectory({ page: 10, limit: 10 });
    expect(result.total).toBe(5);
    expect(result.creators).toHaveLength(0);
  });

  it("clamps limit to the max of 60", async () => {
    manyCreators(70);
    const result = await getMarketplaceDirectory({ limit: 9999 });
    expect(result.limit).toBe(60);
    expect(result.creators).toHaveLength(60);
  });

  it("floors a fractional limit and clamps it to >=1", async () => {
    manyCreators(5);
    const zero = await getMarketplaceDirectory({ limit: 0 });
    expect(zero.limit).toBe(1);
    const frac = await getMarketplaceDirectory({ limit: 3.9 });
    expect(frac.limit).toBe(3);
  });

  it("floors page to >= 1", async () => {
    manyCreators(5);
    const zero = await getMarketplaceDirectory({ page: 0 });
    expect(zero.page).toBe(1);
    const neg = await getMarketplaceDirectory({ page: -7 });
    expect(neg.page).toBe(1);
    const frac = await getMarketplaceDirectory({ page: 2.9, limit: 2 });
    expect(frac.page).toBe(2);
  });

  it("defaults to page 1, limit 24 when unspecified", async () => {
    manyCreators(30);
    const result = await getMarketplaceDirectory({});
    expect(result.page).toBe(1);
    expect(result.limit).toBe(24);
    expect(result.creators).toHaveLength(24);
  });
});

// ─── buildDirectoryCardsByUserId (brand shortlist) · same visibility gate ─────

describe("buildDirectoryCardsByUserId · verified + established gate", () => {
  it("scopes the by-id scan to non-hidden CREATORs who are verified + established", async () => {
    wire({ users: [] });
    await buildDirectoryCardsByUserId(["creator-a", "creator-b"]);
    const where = mockPrisma.user.findMany.mock.calls[0][0].where;
    expect(where.id).toEqual({ in: ["creator-a", "creator-b"] });
    expect(where.role).toBe("CREATOR");
    expect(where.marketplaceHidden).toBe(false);
    expect(where.emailVerified).toBe(true);
    expect(where.OR).toEqual([
      { connectedAccounts: { some: { disconnectedAt: null } } },
      { portfolios: { some: { status: { not: "DELETED" } } } },
    ]);
  });

  it("short-circuits with no query for an empty id set", async () => {
    const out = await buildDirectoryCardsByUserId([]);
    expect(out.size).toBe(0);
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });
});
