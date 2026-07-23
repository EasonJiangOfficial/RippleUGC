/**
 * Tests for GET /api/brand/creators/[id]/latest-posts — the per-creator
 * "Latest posts" block on the brand creator-detail page (owner: "I should be
 * able to see their most recent posts as well as their top posts").
 *
 * Covers:
 *  - 401 unauthenticated propagates without any membership/aggregate call.
 *  - 403 when the creator is not a CURRENT member of the caller's brand (no
 *    leak — aggregateLatestPosts never runs).
 *  - the aggregate is scoped to exactly ONE creator (memberIds === [id]),
 *    never the whole brand roster.
 *  - the account scope is the member-visibility lens (this brand's campaign
 *    accounts PLUS the member's personal/no-campaign accounts) via
 *    memberVisibleAccountWhere — NOT the plain campaign.brandId pin.
 *  - pagination (offset/limit) parses + clamps identically to the sibling
 *    /api/brand/latest-posts route.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockAggregateLatestPosts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/dashboard/latest-posts", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/community/dashboard/latest-posts")
  >("@/lib/community/dashboard/latest-posts");
  return {
    ...actual,
    aggregateLatestPosts: mockAggregateLatestPosts,
  };
});

import { GET } from "@/app/api/brand/creators/[id]/latest-posts/route";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function req(query = "") {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/latest-posts${query}`,
  );
}

const brandOk = {
  userId: BRAND_ID,
  brandId: BRAND_ID,
  teamRole: "OWNER" as const,
  error: null,
};

const emptyPage = { posts: [], nextOffset: null, total: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mockAggregateLatestPosts.mockResolvedValue(emptyPage);
});

describe("GET /api/brand/creators/[id]/latest-posts · auth", () => {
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
    const res = await GET(req(), params());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockAggregateLatestPosts).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/creators/[id]/latest-posts · tenancy (403)", () => {
  it("403s when the creator is not a member of the caller's brand — no aggregate call", async () => {
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/not a member/i);
    expect(mockAggregateLatestPosts).not.toHaveBeenCalled();
  });

  it("looks up membership keyed on THIS brand + THIS creator (no IDOR)", async () => {
    await GET(req(), params("foreign-creator"));
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: {
        brandId_creatorId: { brandId: BRAND_ID, creatorId: "foreign-creator" },
      },
      select: { id: true },
    });
  });
});

describe("GET /api/brand/creators/[id]/latest-posts · scope", () => {
  it("scopes the aggregate to exactly ONE creator, never the whole roster", async () => {
    await GET(req(), params());
    expect(mockAggregateLatestPosts).toHaveBeenCalledTimes(1);
    const [memberIds] = mockAggregateLatestPosts.mock.calls[0];
    expect(memberIds).toEqual([CREATOR_ID]);
  });

  it("passes NO scopeBrandId (that would strip the member's personal/no-campaign accounts) and a member-visible accountWhere instead", async () => {
    await GET(req(), params());
    const [, , scopeBrandId, accountWhere] = mockAggregateLatestPosts.mock.calls[0];
    expect(scopeBrandId).toBeUndefined();
    expect(accountWhere).toEqual({
      userId: CREATOR_ID,
      disconnectedAt: null,
      OR: [
        { campaign: { brandId: BRAND_ID } },
        { campaignId: null },
        { campaign: { brandId: null } },
      ],
    });
  });

  it("returns the aggregate's page verbatim", async () => {
    const page = { posts: [{ postId: "p1" }], nextOffset: 5, total: 6 };
    mockAggregateLatestPosts.mockResolvedValue(page);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body).toEqual(page);
  });
});

describe("GET /api/brand/creators/[id]/latest-posts · pagination", () => {
  it("forwards offset/limit through to the aggregate query", async () => {
    await GET(req("?offset=10&limit=5"), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query).toEqual({ offset: 10, limit: 5 });
  });

  it("negative/NaN offset clamps to 0; bad limit falls back to the default (10)", async () => {
    await GET(req("?offset=-5&limit=abc"), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query).toEqual({ offset: 0, limit: 10 });
  });

  it("a MISSING limit uses the default page size, not 1 (Number(null)===0 regression)", async () => {
    await GET(req(), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query.limit).toBe(10);
  });

  it("clamps an over-large limit to the max (48)", async () => {
    await GET(req("?limit=9999"), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query.limit).toBe(48);
  });
});
