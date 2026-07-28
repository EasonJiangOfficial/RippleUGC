/**
 * Integration tests for GET /api/brand/top-videos — the focused, paginated,
 * range-filtered Top-Videos endpoint behind the brand dashboard's Top-Videos
 * controls.
 *
 * Pinned:
 *   - 401/403 propagates when the caller is not an authenticated brand; a
 *     COMMUNITY org is rejected with 403 (wrong dashboard) before any aggregation.
 *   - Empty brand → 200 zeroed page (no PlatformPost query).
 *   - Every PlatformPost read is brand-scoped (`connectedAccount.campaign.brandId
 *     === brand.brandId`) — the #244 cross-brand leak guard, end-to-end.
 *   - `range` + `offset`/`limit` query params drive the resolved window + the
 *     returned batch + cursor; invalid params clamp/fall back rather than 500.
 *
 * Only prisma + the brand guard + the thumbnail proxy are mocked; the real
 * aggregateTopVideos query logic runs through the mocked prisma.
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

import { GET } from "@/app/api/brand/top-videos/route";

const BRAND = "brand-1";

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/top-videos${qs}`);
}

const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

function makePost(p: {
  id: string;
  userId: string;
  views: number;
  platform?: string;
  uv?: string | null;
  postedAt?: Date;
}) {
  return {
    id: p.id,
    platformPostId: p.id,
    platform: p.platform ?? "INSTAGRAM",
    mediaUrl: `https://cdn/${p.id}.jpg`,
    caption: p.id,
    viewCount: p.views,
    likeCount: 0,
    commentCount: 0,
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
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/top-videos · auth", () => {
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

describe("GET /api/brand/top-videos · empty brand", () => {
  it("returns a zeroed page (200) and never queries posts", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ videos: [], nextOffset: null, total: 0, range: "all" });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/top-videos · brand scope (#244)", () => {
  it("pins the PlatformPost read to this brand's campaign accounts", async () => {
    await GET(req("?range=all"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["creator-a"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
    // Never a concrete campaignId (BUG A guard).
    expect(where).not.toHaveProperty("campaignId");
  });

  it("resolves creatorName from the member identity lookup", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "p1", userId: "creator-a", views: 1000 }),
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.videos[0].creatorName).toBe("Alice");
    expect(body.videos[0].thumbnailUrl).toBe("heal:PLATFORM_POST:p1");
  });
});

describe("GET /api/brand/top-videos · range param", () => {
  it("a known range applies a postedAt window; all-time applies none", async () => {
    await GET(req("?range=week"));
    let where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt?.gte).toBeInstanceOf(Date);

    vi.clearAllMocks();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([{ id: "creator-a", name: "Alice" }]);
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
    // end-of-day inclusive
    expect(where.postedAt.lte.toISOString()).toBe("2026-01-31T23:59:59.999Z");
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
});

describe("GET /api/brand/top-videos · custom range validation", () => {
  // A custom range with a missing/non-ISO/NaN or inverted bound must 400 BEFORE
  // any PlatformPost read — otherwise it would silently degrade to a one-sided
  // or all-time broad in-memory scan.
  it("rejects a custom range with BOTH bounds missing (400, no broad read)", async () => {
    const res = await GET(req("?range=custom"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/start and end/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a custom range missing only `end` (400, no broad read)", async () => {
    const res = await GET(req("?range=custom&start=2026-01-01"));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a custom range missing only `start` (400, no broad read)", async () => {
    const res = await GET(req("?range=custom&end=2026-01-31"));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a non-ISO / NaN bound (400, no broad read)", async () => {
    const res = await GET(req("?range=custom&start=not-a-date&end=2026-01-31"));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects an inverted range where start > end (400, no broad read)", async () => {
    const res = await GET(req("?range=custom&start=2026-02-01&end=2026-01-01"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/start on or before end/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("a valid custom range (start < end) aggregates normally (200)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "p1", userId: "creator-a", views: 1000 }),
    ]);
    const res = await GET(req("?range=custom&start=2026-01-01&end=2026-01-31"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.range).toBe("custom");
    expect(body.videos[0].platformPostId).toBe("p1");
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledOnce();
  });

  it("non-custom ranges never trigger the custom validation (all-time 200)", async () => {
    const res = await GET(req("?range=all"));
    expect(res.status).toBe(200);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledOnce();
  });
});

describe("GET /api/brand/top-videos · sort param", () => {
  // Views ascending while dates descend, so the two sorts produce REVERSED
  // orders — any mix-up is loud.
  function contraryPosts() {
    return [
      makePost({ id: "old-high", userId: "creator-a", views: 9000, postedAt: new Date("2026-01-01T00:00:00Z") }),
      makePost({ id: "new-low", userId: "creator-a", views: 100, postedAt: new Date("2026-06-01T00:00:00Z") }),
    ];
  }

  it("defaults to the views ranking when `sort` is omitted (original behavior)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(contraryPosts());
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.videos.map((v: { platformPostId: string }) => v.platformPostId)).toEqual(
      ["old-high", "new-low"],
    );
  });

  it("?sort=recent orders the same de-duped list by postedAt desc", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(contraryPosts());
    const res = await GET(req("?range=all&sort=recent"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.videos.map((v: { platformPostId: string }) => v.platformPostId)).toEqual(
      ["new-low", "old-high"],
    );
    expect(body.total).toBe(2);
  });

  it("an unknown sort falls back to views (no 500), same as the range fallback", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(contraryPosts());
    const res = await GET(req("?range=all&sort=garbage"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.videos.map((v: { platformPostId: string }) => v.platformPostId)).toEqual(
      ["old-high", "new-low"],
    );
  });
});

describe("GET /api/brand/top-videos · pagination param", () => {
  function manyPosts(n: number) {
    return Array.from({ length: n }, (_, i) =>
      makePost({ id: `v${i}`, userId: "creator-a", views: n - i }),
    );
  }

  it("offset + limit return the right batch + cursor", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    const res = await GET(req("?range=all&offset=10&limit=5"));
    const body = await res.json();
    expect(body.videos.map((v: { platformPostId: string }) => v.platformPostId)).toEqual(
      ["v10", "v11", "v12", "v13", "v14"],
    );
    expect(body.nextOffset).toBe(15);
    expect(body.total).toBe(25);
  });

  it("negative/NaN offset clamps to 0; bad limit falls back to the default", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    const res = await GET(req("?range=all&offset=-5&limit=abc"));
    const body = await res.json();
    expect(body.videos[0].platformPostId).toBe("v0"); // offset clamped to 0
    expect(body.videos).toHaveLength(5); // default page size
    expect(body.nextOffset).toBe(5);
  });

  it("a MISSING limit uses the default page size, not 1 (Number(null)===0 regression)", async () => {
    // The dashboard fetchers omit `limit` entirely; `Number(null)` is 0 (finite),
    // which used to clamp the page to a single row instead of the documented default (now 5).
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.videos).toHaveLength(5);
    expect(body.nextOffset).toBe(5);
  });
});

describe("GET /api/brand/top-videos · campaignId filter", () => {
  it("narrows connectedAccount by campaignId when provided", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "c1", name: "Casey", email: "c@example.com" },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    const res = await GET(req("?campaignId=camp-xyz"));
    expect(res.status).toBe(200);
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
    expect(where.connectedAccount.campaignId).toBe("camp-xyz");
  });
});

