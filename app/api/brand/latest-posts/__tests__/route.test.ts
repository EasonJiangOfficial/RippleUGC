/**
 * Integration tests for GET /api/brand/latest-posts — the paginated
 * newest-first posts endpoint behind the brand dashboard's "Latest Posts"
 * card.
 *
 * Pinned:
 *   - 401/403 propagates when the caller is not an authenticated brand; a
 *     COMMUNITY org is rejected with 403 (wrong dashboard) before any read.
 *   - Empty brand → 200 zeroed page (no PlatformPost query).
 *   - Every PlatformPost read (count + page) is brand-scoped
 *     (`connectedAccount.campaign.brandId === brand.brandId`) — the #244
 *     cross-brand leak guard, end-to-end.
 *   - Rows are ordered postedAt DESC with the `id` tiebreak (deterministic,
 *     total order) and paginated IN THE DATABASE via skip/take.
 *   - NOT de-duped per UnifiedVideo — cross-platform copies of one video are
 *     separate rows BY DESIGN (the de-duped ranking lives at /top-videos).
 *   - `offset`/`limit` params drive the cursor; invalid params clamp rather
 *     than 500.
 *
 * Only prisma + the brand guard + the thumbnail proxy are mocked; the real
 * aggregateLatestPosts query logic runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findUnique: vi.fn() },
  platformPost: { findMany: vi.fn(), count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import { GET } from "@/app/api/brand/latest-posts/route";

const BRAND = "brand-1";

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/latest-posts${qs}`);
}

const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

function makePost(p: {
  id: string;
  platform?: string;
  caption?: string | null;
  views?: number | null;
  likes?: number | null;
  postedAt?: Date;
  username?: string | null;
  mediaUrl?: string | null;
}) {
  return {
    // Row id (PlatformPost PK) — serialized as `postId`, keys the thumbnail
    // self-heal endpoint. Distinct from the platform-native platformPostId.
    id: `row-${p.id}`,
    platformPostId: p.id,
    permalinkUrl: null,
    platform: p.platform ?? "INSTAGRAM",
    mediaUrl: p.mediaUrl === undefined ? `https://cdn/${p.id}.jpg` : p.mediaUrl,
    caption: p.caption === undefined ? p.id : p.caption,
    viewCount: p.views === undefined ? 100 : p.views,
    likeCount: p.likes === undefined ? 5 : p.likes,
    postedAt: p.postedAt ?? new Date("2026-06-01T00:00:00Z"),
    connectedAccount: {
      username: p.username === undefined ? "alice_ig" : p.username,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.count.mockResolvedValue(0);
});

describe("GET /api/brand/latest-posts · auth", () => {
  it("propagates the guard's 401 and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET(req());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 before any aggregation", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/community/i);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/latest-posts · empty brand", () => {
  it("returns a zeroed page (200) and never queries posts", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ posts: [], nextOffset: null, total: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.count).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/latest-posts · brand scope (#244)", () => {
  it("pins BOTH the page read and the total count to this brand's campaign accounts", async () => {
    await GET(req());
    for (const call of [
      mockPrisma.platformPost.findMany.mock.calls[0][0],
      mockPrisma.platformPost.count.mock.calls[0][0],
    ]) {
      const where = call.where;
      expect(where.connectedAccount.userId.in).toEqual(["creator-a"]);
      expect(where.connectedAccount.disconnectedAt).toBeNull();
      expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
      // Never a concrete campaignId (BUG A guard).
      expect(where).not.toHaveProperty("campaignId");
    }
  });
});

describe("GET /api/brand/latest-posts · ordering", () => {
  it("orders postedAt DESC with the id tiebreak (deterministic for the cursor)", async () => {
    // Equal-timestamp rows must sort identically on every call or offset
    // pagination could skip/repeat a row across "View All"/"Show more" batches.
    await GET(req());
    const orderBy = mockPrisma.platformPost.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual([{ postedAt: "desc" }, { id: "asc" }]);
  });
});

describe("GET /api/brand/latest-posts · NOT de-duped (by design)", () => {
  it("returns cross-platform copies of one video as SEPARATE rows", async () => {
    // The reference design shows the same caption on IG and TikTok as two
    // rows — this feed is posting activity, NOT the de-duped video ranking.
    mockPrisma.platformPost.count.mockResolvedValue(2);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({
        id: "tt-copy",
        platform: "TIKTOK",
        caption: "same video",
        postedAt: new Date("2026-06-02T00:00:00Z"),
        username: "alice_tt",
      }),
      makePost({
        id: "ig-copy",
        platform: "INSTAGRAM",
        caption: "same video",
        postedAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(body.posts).toHaveLength(2);
    expect(body.total).toBe(2);
    expect(
      body.posts.map((p: { platformPostId: string }) => p.platformPostId),
    ).toEqual(["tt-copy", "ig-copy"]);
  });
});

describe("GET /api/brand/latest-posts · pagination", () => {
  it("forwards offset/limit as DB skip/take and computes nextOffset from total", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(25);
    mockPrisma.platformPost.findMany.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => makePost({ id: `p${10 + i}` })),
    );
    const res = await GET(req("?offset=10&limit=5"));
    const body = await res.json();
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.skip).toBe(10);
    expect(args.take).toBe(5);
    expect(body.posts).toHaveLength(5);
    expect(body.nextOffset).toBe(15);
    expect(body.total).toBe(25);
  });

  it("the last partial batch exhausts the cursor (nextOffset null)", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(12);
    mockPrisma.platformPost.findMany.mockResolvedValue(
      Array.from({ length: 2 }, (_, i) => makePost({ id: `p${10 + i}` })),
    );
    const res = await GET(req("?offset=10&limit=5"));
    const body = await res.json();
    expect(body.posts).toHaveLength(2);
    expect(body.nextOffset).toBeNull();
    expect(body.total).toBe(12);
  });

  it("negative/NaN offset clamps to 0; bad limit falls back to the default (10)", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(25);
    await GET(req("?offset=-5&limit=abc"));
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.skip).toBe(0);
    expect(args.take).toBe(10);
  });

  it("a MISSING limit uses the default page size, not 1 (Number(null)===0 regression)", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(25);
    await GET(req());
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.skip).toBe(0);
    expect(args.take).toBe(10);
  });

  it("clamps an over-large limit to the max (48)", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(500);
    await GET(req("?limit=9999"));
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.take).toBe(48);
  });
});

describe("GET /api/brand/latest-posts · serialization", () => {
  it("proxies the thumbnail, exposes the account handle, coalesces null counts to 0", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(1);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "p1", views: null, likes: null }),
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(body.posts[0]).toEqual({
      postId: "row-p1",
      platformPostId: "p1",
      permalinkUrl: null,
      platform: "INSTAGRAM",
      username: "alice_ig",
      caption: "p1",
      thumbnailUrl: "heal:PLATFORM_POST:row-p1",
      views: 0,
      likes: 0,
      postedAt: "2026-06-01T00:00:00.000Z",
    });
  });

  it("a missing mediaUrl/username serializes as nulls (placeholder row)", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(1);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "p1", mediaUrl: null, username: null }),
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(body.posts[0].thumbnailUrl).toBeNull();
    expect(body.posts[0].username).toBeNull();
  });
});
