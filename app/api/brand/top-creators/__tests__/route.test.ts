/**
 * Integration tests for GET /api/brand/top-creators — the focused, paginated,
 * range-filtered Top-Creators endpoint behind the brand dashboard's Top Creators
 * section (the creator-level companion to /api/brand/top-videos).
 *
 * Pinned:
 *   - 401/403 propagates when the caller is not an authenticated brand; a
 *     COMMUNITY org is rejected with 403 before any aggregation.
 *   - Empty brand → 200 zeroed page (no PlatformPost query).
 *   - Every PlatformPost read is brand-scoped (`connectedAccount.campaign.brandId
 *     === brand.brandId`) — the #244 cross-brand leak guard, end-to-end.
 *   - `range` + custom validation + `offset`/`limit` drive the window + batch +
 *     cursor; invalid params clamp/fall back rather than 500.
 *
 * Only prisma + the brand guard + the image resolver are mocked; the real
 * aggregateTopCreators rollup runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  platformPost: { findMany: vi.fn() },
  // Account-handle lookup for the page slice (TopCreator.accounts).
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (img: string | null) =>
    Promise.resolve(img ? `resolved:${img}` : null),
}));

import { GET } from "@/app/api/brand/top-creators/route";

const BRAND = "brand-1";
const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/top-creators${qs}`);
}

let postSeq = 0;
function makePost(p: {
  userId: string;
  views: number;
  uv?: string | null;
  postedAt?: Date;
}) {
  // The real select carries the row id; groupSameVideo keys videos on it.
  const id = `pp-${++postSeq}`;
  return {
    id,
    platform: "INSTAGRAM",
    platformPostId: id,
    viewCount: p.views,
    postedAt: p.postedAt ?? new Date("2026-06-01T00:00:00Z"),
    connectedAccount: { userId: p.userId },
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice", email: "alice@ex.com", image: "a.jpg" },
    { id: "creator-b", name: "Bob", email: "bob@ex.com", image: null },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/top-creators · auth", () => {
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

describe("GET /api/brand/top-creators · empty brand", () => {
  it("returns a zeroed page (200) and never queries posts", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      creators: [],
      nextOffset: null,
      total: 0,
      range: "all",
    });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/top-creators · brand scope (#244)", () => {
  it("pins the PlatformPost read to this brand's campaign accounts", async () => {
    await GET(req("?range=all"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
    expect(where).not.toHaveProperty("campaignId");
  });

  it("resolves creator name + image from the member identity lookup", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ userId: "creator-a", views: 1000 }),
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.creators[0].name).toBe("Alice");
    expect(body.creators[0].image).toBe("resolved:a.jpg");
    expect(body.creators[0].views).toBe(1000);
  });
});

describe("GET /api/brand/top-creators · range param", () => {
  it("a known range applies a postedAt window; all-time applies none", async () => {
    await GET(req("?range=week"));
    let where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt?.gte).toBeInstanceOf(Date);

    vi.clearAllMocks();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
    ]);
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req("?range=all"));
    where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toBeUndefined();
  });

  it("an unknown range falls back to all-time (no 500)", async () => {
    const res = await GET(req("?range=garbage"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.range).toBe("all");
  });

  it("custom range forwards start/end into the window", async () => {
    await GET(req("?range=custom&start=2026-01-01&end=2026-01-31"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-01-31T23:59:59.999Z");
  });
});

describe("GET /api/brand/top-creators · custom range validation", () => {
  it("rejects a custom range with BOTH bounds missing (400, no read)", async () => {
    const res = await GET(req("?range=custom"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/start and end/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a non-ISO / NaN bound (400, no read)", async () => {
    const res = await GET(req("?range=custom&start=not-a-date&end=2026-01-31"));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects an inverted range where start > end (400, no read)", async () => {
    const res = await GET(req("?range=custom&start=2026-02-01&end=2026-01-01"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/start on or before end/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("a same-day custom range (start === end) is valid (one-day window)", async () => {
    const res = await GET(req("?range=custom&start=2026-01-05&end=2026-01-05"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.range).toBe("custom");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-01-05T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-01-05T23:59:59.999Z");
  });

  it("a valid custom range aggregates normally (200)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ userId: "creator-a", views: 1000 }),
    ]);
    const res = await GET(req("?range=custom&start=2026-01-01&end=2026-01-31"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creators[0].creatorId).toBe("creator-a");
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledOnce();
  });
});

describe("GET /api/brand/top-creators · pagination param", () => {
  function manyPosts(n: number) {
    return Array.from({ length: n }, (_, i) =>
      makePost({ userId: `c${String(i).padStart(3, "0")}`, views: n - i }),
    );
  }

  it("offset + limit return the right batch + cursor", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    mockPrisma.brandMembership.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({
        creatorId: `c${String(i).padStart(3, "0")}`,
      })),
    );
    mockPrisma.user.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({
        id: `c${String(i).padStart(3, "0")}`,
        name: `C${i}`,
        image: null,
      })),
    );
    const res = await GET(req("?range=all&offset=10&limit=5"));
    const body = await res.json();
    expect(
      body.creators.map((c: { creatorId: string }) => c.creatorId),
    ).toEqual(["c010", "c011", "c012", "c013", "c014"]);
    expect(body.nextOffset).toBe(15);
    expect(body.total).toBe(25);
  });

  it("negative/NaN offset clamps to 0; bad limit falls back to the default", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    mockPrisma.brandMembership.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({
        creatorId: `c${String(i).padStart(3, "0")}`,
      })),
    );
    mockPrisma.user.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({
        id: `c${String(i).padStart(3, "0")}`,
        name: `C${i}`,
        image: null,
      })),
    );
    const res = await GET(req("?range=all&offset=-5&limit=abc"));
    const body = await res.json();
    expect(body.creators[0].creatorId).toBe("c000");
    expect(body.creators).toHaveLength(12); // default page size
    expect(body.nextOffset).toBe(12);
  });

  it("a MISSING limit uses the default page size, not 1 (Number(null)===0 regression)", async () => {
    // The dashboard fetcher omits `limit` entirely; `Number(null)` is 0
    // (finite), which used to clamp the page to a single row instead of the
    // documented 12.
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    mockPrisma.brandMembership.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({
        creatorId: `c${String(i).padStart(3, "0")}`,
      })),
    );
    mockPrisma.user.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({
        id: `c${String(i).padStart(3, "0")}`,
        name: `C${i}`,
        image: null,
      })),
    );
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.creators).toHaveLength(12);
    expect(body.nextOffset).toBe(12);
  });
});

describe("GET /api/brand/top-creators · hand-computed fixture (scope + range END-TO-END)", () => {
  /**
   * A cross-brand fixture the prisma mock FILTERS with the route's actual
   * where clause (brand pin + member ids + postedAt window + the
   * markedIrrelevantAt-null lens), so the assertions prove the produced
   * ranking — not just the shape of the query.
   *
   * brand-1 posts:            creator-a: 500 (Jun 5) + 300 (May 20) = 800
   *                           creator-b: 400 (Jun 6) + 100 (Apr 1)  = 500
   * brand-1 marked-irrelevant: creator-b: 1,000 (Jun 7) — must NOT count
   * brand-2 (foreign) post:   creator-a: 9,999 (Jun 5) — must NEVER appear
   */
  const FIXTURE = [
    { brandId: BRAND, userId: "creator-a", views: 500, postedAt: new Date("2026-06-05T12:00:00Z"), irrelevant: false },
    { brandId: BRAND, userId: "creator-a", views: 300, postedAt: new Date("2026-05-20T12:00:00Z"), irrelevant: false },
    { brandId: BRAND, userId: "creator-b", views: 400, postedAt: new Date("2026-06-06T12:00:00Z"), irrelevant: false },
    { brandId: BRAND, userId: "creator-b", views: 100, postedAt: new Date("2026-04-01T12:00:00Z"), irrelevant: false },
    { brandId: BRAND, userId: "creator-b", views: 1000, postedAt: new Date("2026-06-07T12:00:00Z"), irrelevant: true },
    { brandId: "brand-2", userId: "creator-a", views: 9999, postedAt: new Date("2026-06-05T12:00:00Z"), irrelevant: false },
  ];

  beforeEach(() => {
    mockPrisma.platformPost.findMany.mockImplementation(
      async (args: {
        where: {
          connectedAccount: {
            userId: { in: string[] };
            campaign?: { brandId: string };
          };
          postedAt?: { gte?: Date; lte?: Date };
          markedIrrelevantAt?: null;
        };
      }) => {
        const w = args.where;
        return FIXTURE.filter(
          (p) =>
            p.brandId === w.connectedAccount.campaign?.brandId &&
            w.connectedAccount.userId.in.includes(p.userId) &&
            (!w.postedAt?.gte || p.postedAt >= w.postedAt.gte) &&
            (!w.postedAt?.lte || p.postedAt <= w.postedAt.lte) &&
            // The brand lens pins markedIrrelevantAt: null — honor it.
            (w.markedIrrelevantAt !== null || !p.irrelevant),
        ).map((p) =>
          makePost({ userId: p.userId, views: p.views, postedAt: p.postedAt }),
        );
      },
    );
  });

  it("ranks THIS brand's creators by all-time views, excluding the foreign brand's post and the marked-irrelevant post", async () => {
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(
      body.creators.map((c: { creatorId: string; views: number; videos: number }) => ({
        creatorId: c.creatorId,
        views: c.views,
        videos: c.videos,
      })),
    ).toEqual([
      { creatorId: "creator-a", views: 800, videos: 2 }, // NOT 9,999 + 800
      { creatorId: "creator-b", views: 500, videos: 2 }, // NOT + the 1,000 irrelevant
    ]);
    expect(body.total).toBe(2);
  });

  it("a FOREIGN brand session sees NOTHING (its lens matches none of brand-1's posts)", async () => {
    // brand-3 shares the same creators but has no posts of its own.
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-3",
      brandId: "brand-3",
      teamRole: "OWNER" as const,
      error: null,
    });
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creators).toEqual([]);
    expect(body.total).toBe(0);
  });

  it("a custom range keeps only the in-window posts (hand-computed June totals)", async () => {
    const res = await GET(req("?range=custom&start=2026-06-01&end=2026-06-30"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(
      body.creators.map((c: { creatorId: string; views: number; videos: number }) => ({
        creatorId: c.creatorId,
        views: c.views,
        videos: c.videos,
      })),
    ).toEqual([
      { creatorId: "creator-a", views: 500, videos: 1 }, // May post out of window
      { creatorId: "creator-b", views: 400, videos: 1 }, // April post out of window
    ]);
  });
});
