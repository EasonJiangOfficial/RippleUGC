/**
 * Unit tests for the Creator-Marketplace public directory builder
 * (`lib/marketplace/directory.ts` — getMarketplaceDirectory + its internal
 * per-creator stats aggregation).
 *
 * The directory powers GET /api/marketplace/creators and the SSR /marketplace
 * page: it returns lean, ranked, PUBLIC-safe cards (no PII/money/tokens) for
 * every LISTED + claimed + non-deleted portfolio, with text/tag/platform
 * filtering, sorting, and pagination. These tests pin the card-mapping,
 * stats-aggregation (across the three bulk queries), filtering, sorting,
 * pagination, and edge-case invariants the module's docblock promises.
 *
 * Mocked: `@/lib/prisma` (the data boundary — portfolio.findMany,
 * connectedAccount.findMany, platformPost.findMany), plus the two URL helpers
 * `resolveAvatarUrl` reaches (`@/lib/storage` getPublicUrl + the thumbnail
 * proxy). Those are mocked with marker wrappers so a raw storage path is
 * provably transformed (never echoed as the bare key) — the same discipline as
 * profile.test.ts. The REAL `resolveAvatarUrl` runs through them, and the REAL,
 * pure `buildPlatformVideos` (@/lib/community/dashboard/content) runs through
 * the mocked rows — it's the deduped video-count source of truth, so mocking it
 * would weaken the count assertions.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockPrisma = vi.hoisted(() => ({
  portfolio: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// getPublicUrl: marker wrapper so a raw storage path is provably transformed
// into the CDN URL (never echoed verbatim as the avatar).
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.example.com/${path}`,
}));

// proxiedThumbUrl: identity-ish marker wrapper so a full https avatar provably
// passes through the proxy. Null → null.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied::${url}` : null,
}));

import { getMarketplaceDirectory } from "@/lib/marketplace/directory";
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

/** A listed-portfolio row as returned by the directory findMany select. */
function listedRow(over: Record<string, unknown> = {}) {
  return {
    slug: "katie",
    headline: "Top 1% UGC",
    marketplaceTags: ["beauty"],
    formData: baseForm(),
    userId: "creator-1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    user: { name: "Katie Real Name", image: null },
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
 * Wire the three bulk reads getMarketplaceDirectory issues:
 *  1. portfolio.findMany — the listed scan.
 *  2. connectedAccount.findMany — per-creator follower/platform stats.
 *  3. platformPost.findMany — per-creator view + deduped-video stats.
 */
function wire(opts: {
  listed?: ReturnType<typeof listedRow>[];
  accounts?: ReturnType<typeof accountRow>[];
  posts?: ReturnType<typeof postRow>[];
}) {
  mockPrisma.portfolio.findMany.mockResolvedValue(opts.listed ?? []);
  mockPrisma.connectedAccount.findMany.mockResolvedValue(opts.accounts ?? []);
  mockPrisma.platformPost.findMany.mockResolvedValue(opts.posts ?? []);
}

beforeEach(() => {
  vi.clearAllMocks();
  wire({});
});

// ─── The listed-scan where filter (always public-safe) ───────────────────────

describe("getMarketplaceDirectory · listed-scan where filter", () => {
  it("always scopes to marketplaceListed:true, claimed (userId not null), non-deleted", async () => {
    await getMarketplaceDirectory({});
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    expect(where.marketplaceListed).toBe(true);
    expect(where.userId).toEqual({ not: null });
    expect(where.status).toEqual({ not: "DELETED" });
  });

  it("does NOT push a tag filter when no tags are given", async () => {
    await getMarketplaceDirectory({});
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    expect(where.marketplaceTags).toBeUndefined();
  });

  it("pushes the tags filter down as marketplaceTags hasSome (lowercased, trimmed)", async () => {
    await getMarketplaceDirectory({ tags: ["  Beauty ", "FITNESS", ""] });
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    // Blank entries are dropped; the rest are trimmed + lowercased.
    expect(where.marketplaceTags).toEqual({ hasSome: ["beauty", "fitness"] });
  });

  it("returns an empty result when there are no listed portfolios", async () => {
    wire({ listed: [] });
    const result = await getMarketplaceDirectory({});
    expect(result).toEqual({ creators: [], total: 0, page: 1, limit: 24 });
    // No listed rows → no stat queries needed (empty id set short-circuits).
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

// ─── Card mapping ────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · card mapping", () => {
  it("takes displayName from the parsed formData (not the User account name)", async () => {
    wire({
      listed: [
        listedRow({
          formData: baseForm({ displayName: "Form Name" }),
          user: { name: "Account Name", image: null },
        }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].displayName).toBe("Form Name");
  });

  it("uses the headline column when present", async () => {
    wire({ listed: [listedRow({ headline: "Column Headline" })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBe("Column Headline");
  });

  it("falls back to formData.tagline for the headline when the column is null", async () => {
    wire({
      listed: [
        listedRow({
          headline: null,
          formData: baseForm({ tagline: "Tagline fallback" }),
        }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBe("Tagline fallback");
  });

  it("headline is null when both the column AND the tagline are absent", async () => {
    wire({
      listed: [
        listedRow({
          headline: null,
          formData: baseForm({ tagline: undefined }),
        }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].headline).toBeNull();
  });

  it("uses marketplaceTags when present", async () => {
    wire({ listed: [listedRow({ marketplaceTags: ["beauty", "skincare"] })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].tags).toEqual(["beauty", "skincare"]);
  });

  it("falls back to formData.niches for tags when marketplaceTags is empty", async () => {
    wire({
      listed: [
        listedRow({
          marketplaceTags: [],
          formData: baseForm({ niches: ["fitness", "wellness"] }),
        }),
      ],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].tags).toEqual(["fitness", "wellness"]);
  });

  it("resolves a raw storage-path avatar via getPublicUrl (never the bare key)", async () => {
    const rawPath = "avatars/u1/p.jpg"; // a Supabase storage path, not a URL
    wire({
      listed: [listedRow({ user: { name: "Katie", image: rawPath } })],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].avatarUrl).not.toBe(rawPath);
    expect(creators[0].avatarUrl).toBe(`https://cdn.example.com/${rawPath}`);
  });

  it("routes a full https avatar through the thumbnail proxy", async () => {
    const httpsImage = "https://lh3.googleusercontent.com/a/pic";
    wire({
      listed: [listedRow({ user: { name: "Katie", image: httpsImage } })],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].avatarUrl).toBe(`proxied::${httpsImage}`);
  });

  it("yields a null avatarUrl for a null User.image (no crash, no leak)", async () => {
    wire({ listed: [listedRow({ user: { name: "Katie", image: null } })] });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].avatarUrl).toBeNull();
  });

  it("maps the full card shape (slug + all stats keys)", async () => {
    wire({
      listed: [listedRow({ slug: "katie", userId: "creator-1" })],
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

// ─── Stats aggregation across the three bulk queries ─────────────────────────

describe("getMarketplaceDirectory · stats aggregation", () => {
  it("totalViews sums a creator's post viewCounts", async () => {
    wire({
      listed: [listedRow()],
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
      listed: [listedRow()],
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
      listed: [listedRow()],
      posts: [
        // Two copies of one video (cross-posted) share uv-1 → one video.
        postRow({
          platform: "INSTAGRAM",
          unifiedVideoLink: { unifiedVideoId: "uv-1" },
        }),
        postRow({
          platform: "TIKTOK",
          unifiedVideoLink: { unifiedVideoId: "uv-1" },
        }),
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
      listed: [listedRow()],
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
      listed: [listedRow()],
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
      listed: [listedRow()],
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
      listed: [listedRow()],
      accounts: [accountRow({ followersCount: 777 })],
      posts: [],
    });
    const { creators } = await getMarketplaceDirectory({});
    expect(creators[0].totalViews).toBe(0);
    expect(creators[0].videoCount).toBe(0);
    expect(creators[0].followers).toBe(777);
  });

  it("a creator ABSENT from both stat queries → all-zero stats (zero fallback)", async () => {
    // The listed creator has no accounts and no posts in either result set.
    wire({
      listed: [listedRow({ userId: "creator-lonely" })],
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
      listed: [
        listedRow({ slug: "a", userId: "creator-a", marketplaceTags: ["x"] }),
        listedRow({ slug: "b", userId: "creator-b", marketplaceTags: ["x"] }),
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
      listed: [listedRow()],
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
});

// ─── Filtering ───────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · filtering", () => {
  function threeCreators() {
    wire({
      listed: [
        listedRow({
          slug: "a",
          userId: "creator-a",
          headline: "Beauty expert",
          marketplaceTags: ["beauty", "skincare"],
          formData: baseForm({ displayName: "Alice" }),
        }),
        listedRow({
          slug: "b",
          userId: "creator-b",
          headline: "Fitness coach",
          marketplaceTags: ["fitness"],
          formData: baseForm({ displayName: "Bob" }),
        }),
        listedRow({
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

  it("a tags filter is forwarded to the prisma where as marketplaceTags hasSome", async () => {
    threeCreators();
    await getMarketplaceDirectory({ tags: ["beauty"] });
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    expect(where.marketplaceTags).toEqual({ hasSome: ["beauty"] });
  });
});

// ─── Sorting ─────────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · sorting", () => {
  /** Three creators with controllable stats + tied metrics for tiebreak proof. */
  function rankable() {
    wire({
      listed: [
        listedRow({
          slug: "zed",
          userId: "u-zed",
          createdAt: new Date("2026-03-01T00:00:00Z"),
          marketplaceTags: ["x"],
        }),
        listedRow({
          slug: "amy",
          userId: "u-amy",
          createdAt: new Date("2026-02-01T00:00:00Z"),
          marketplaceTags: ["x"],
        }),
        listedRow({
          slug: "bob",
          userId: "u-bob",
          createdAt: new Date("2026-01-01T00:00:00Z"),
          marketplaceTags: ["x"],
        }),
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

  it("newest sorts by createdAt desc", async () => {
    rankable();
    const { creators } = await getMarketplaceDirectory({ sort: "newest" });
    // createdAt: zed (Mar) > amy (Feb) > bob (Jan).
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
  /** N listed creators, sortable deterministically by slug (s00..sNN). */
  function manyCreators(n: number) {
    const listed = Array.from({ length: n }, (_, i) => {
      const idx = String(i).padStart(3, "0");
      return listedRow({
        slug: `s${idx}`,
        userId: `u${idx}`,
        marketplaceTags: ["x"],
        // newest order would be by createdAt; give them all the same view stat
        // and rely on `views` sort (slug tiebreak) for a deterministic order.
        createdAt: new Date("2026-01-01T00:00:00Z"),
      });
    });
    wire({ listed, accounts: [], posts: [] });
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

// ─── Edge cases ──────────────────────────────────────────────────────────────

describe("getMarketplaceDirectory · edge cases", () => {
  it("SKIPS a row whose stored formData fails PortfolioFormSchema (no crash)", async () => {
    wire({
      listed: [
        listedRow({ slug: "good", userId: "u-good", marketplaceTags: ["x"] }),
        // Invalid stored brief — must be skipped, not throw.
        listedRow({
          slug: "bad",
          userId: "u-bad",
          marketplaceTags: ["x"],
          formData: { not: "a valid form" },
        }),
      ],
    });
    const { creators, total } = await getMarketplaceDirectory({});
    expect(creators.map((c) => c.slug)).toEqual(["good"]);
    expect(total).toBe(1);
  });

  it("the post + account stat queries are scoped to the listed userIds", async () => {
    wire({
      listed: [
        listedRow({ slug: "a", userId: "creator-a", marketplaceTags: ["x"] }),
        listedRow({ slug: "b", userId: "creator-b", marketplaceTags: ["x"] }),
      ],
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
