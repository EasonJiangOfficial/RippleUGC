/**
 * Integration tests for GET /api/dashboard/latest-posts — the CREATOR port of
 * the brand/community Latest-Posts feed endpoint (owner correction
 * 2026-07-20: the dashboard reuses the shared LatestPostsSection, rerouted to
 * the signed-in creator).
 *
 * Pinned:
 *  - 401 propagates when there is no session (resolveActingUserId error); no
 *    DB read.
 *  - Pagination params clamp like the brand/community routes (missing limit →
 *    default 10, capped at the max batch size; bad offsets → 0).
 *  - CREATOR scope (self) on BOTH the count and the page read: ONLY the
 *    acting user's accounts — NO `campaign` pin.
 *  - View-as tenant scope: when impersonating, the account filter is ANDed
 *    with `connectedAccountScopeWhere(scopeOrgId, userId)` on both reads —
 *    the same F3-r4 relation predicate the rest of /api/dashboard uses.
 *  - Rows serialize newest-first with SELF-HEALING proxied thumbnails (never
 *    the raw mediaUrl) and a working cursor.
 *
 * Only prisma + the acting-user resolver + the scope helper + the thumbnail
 * proxy are mocked; the real aggregateLatestPosts runs through mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));

const mockConnectedAccountScopeWhere = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/session-scope", () => ({
  connectedAccountScopeWhere: (scopeOrgId: string, userId: string) =>
    mockConnectedAccountScopeWhere(scopeOrgId, userId),
}));

const mockPrisma = vi.hoisted(() => ({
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

import { GET } from "@/app/api/dashboard/latest-posts/route";

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/dashboard/latest-posts${qs}`);
}

const selfActing = {
  actingUserId: "user-1",
  sessionUserId: "user-1",
  scopeOrgId: null,
  impersonating: false,
  leaderId: null,
  error: null,
};

function makeRow(id: string, views = 10) {
  return {
    id: `row-${id}`,
    platformPostId: id,
    platform: "INSTAGRAM",
    mediaUrl: `https://cdn/${id}.jpg`,
    permalinkUrl: null,
    caption: `caption ${id}`,
    viewCount: views,
    likeCount: 2,
    postedAt: new Date("2026-06-01T00:00:00Z"),
    connectedAccount: { username: "jess" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveActingUserId.mockResolvedValue(selfActing);
  mockPrisma.platformPost.count.mockResolvedValue(0);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/dashboard/latest-posts · auth", () => {
  it("propagates the resolver's error and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      sessionUserId: null,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: unauthorized,
    });
    const res = await GET(req());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.count).not.toHaveBeenCalled();
  });
});

describe("GET /api/dashboard/latest-posts · pagination clamps", () => {
  it("defaults to the 10-row first page when limit is missing", async () => {
    await GET(req());
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.skip).toBe(0);
    expect(args.take).toBe(10);
  });

  it("caps an oversized limit at the max batch size (48)", async () => {
    await GET(req("?limit=9999"));
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.take).toBe(48);
  });

  it("coerces a negative/garbage offset to 0", async () => {
    await GET(req("?offset=-5"));
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].skip).toBe(0);
  });
});

describe("GET /api/dashboard/latest-posts · creator scope", () => {
  it("reads ONLY the acting user's accounts on count + page — no campaign pin", async () => {
    await GET(req());
    for (const where of [
      mockPrisma.platformPost.count.mock.calls[0][0].where,
      mockPrisma.platformPost.findMany.mock.calls[0][0].where,
    ]) {
      expect(where.connectedAccount.userId.in).toEqual(["user-1"]);
      expect(where.connectedAccount.disconnectedAt).toBeNull();
      expect(where.connectedAccount.campaign).toBeUndefined();
    }
    expect(mockConnectedAccountScopeWhere).not.toHaveBeenCalled();
  });

  it("under View-as, ANDs the tenant scope onto BOTH reads (F3-r4 parity)", async () => {
    mockResolveActingUserId.mockResolvedValue({
      ...selfActing,
      scopeOrgId: "org-1",
      impersonating: true,
      leaderId: "leader-1",
    });
    const scopeCampaign = {
      OR: [{ brandId: "org-1" }, { brandId: null, masterCampaignId: { in: [] } }],
    };
    mockConnectedAccountScopeWhere.mockResolvedValue({
      userId: "user-1",
      campaign: scopeCampaign,
    });

    await GET(req());

    expect(mockConnectedAccountScopeWhere).toHaveBeenCalledWith(
      "org-1",
      "user-1",
    );
    for (const where of [
      mockPrisma.platformPost.count.mock.calls[0][0].where,
      mockPrisma.platformPost.findMany.mock.calls[0][0].where,
    ]) {
      expect(where.connectedAccount.campaign).toEqual(scopeCampaign);
      expect(where.connectedAccount.userId).toBe("user-1");
    }
  });
});

describe("GET /api/dashboard/latest-posts · payload", () => {
  it("serializes rows with SELF-HEALING thumbnails and a working cursor", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(12);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makeRow("p1", 100),
      makeRow("p2", 50),
    ]);
    const res = await GET(req("?limit=2"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.total).toBe(12);
    expect(body.nextOffset).toBe(2);
    expect(body.posts[0]).toMatchObject({
      platformPostId: "p1",
      platform: "INSTAGRAM",
      username: "jess",
      // The self-heal proxy keyed by the ROW id — never the raw mediaUrl.
      thumbnailUrl: "heal:PLATFORM_POST:row-p1",
      views: 100,
      likes: 2,
    });
    expect(JSON.stringify(body)).not.toContain("https://cdn/");
  });
});
