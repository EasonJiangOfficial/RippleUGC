/**
 * Integration tests for GET /api/dashboard/top-videos — the CREATOR port of
 * the brand/community interactive Top-Videos endpoint (owner correction
 * 2026-07-20: the dashboard reuses the shared BrandTopVideos section,
 * rerouted to the signed-in creator).
 *
 * Pinned:
 *  - 401 propagates when there is no session (resolveActingUserId error); no
 *    DB read.
 *  - Custom range validation: missing/invalid/inverted bounds → 400 before
 *    any aggregation.
 *  - CREATOR scope (self): the PlatformPost read covers ONLY the acting
 *    user's accounts — NO `campaign` pin and NO markedIrrelevantAt filter
 *    (creator lens keeps disowned videos; only earnings drop them).
 *  - View-as tenant scope: when impersonating, the account filter is ANDed
 *    with `connectedAccountScopeWhere(scopeOrgId, userId)` — the same F3-r4
 *    relation predicate the rest of /api/dashboard uses.
 *  - De-dup + ranking + pagination run for real; thumbnails go through the
 *    SELF-HEALING proxy (never the raw mediaUrl — the broken-thumbnail bug
 *    this route replaces), the creator's name resolves, and creatorEmail is
 *    null (creator-facing surface).
 *
 * Only prisma + the acting-user resolver + the scope helper + the thumbnail
 * proxy are mocked; the real aggregateTopVideos runs through mocked prisma.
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
  user: { findUnique: vi.fn() },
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

import { GET } from "@/app/api/dashboard/top-videos/route";

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/dashboard/top-videos${qs}`);
}

const selfActing = {
  actingUserId: "user-1",
  sessionUserId: "user-1",
  scopeOrgId: null,
  impersonating: false,
  leaderId: null,
  error: null,
};

function makePost(p: {
  id: string;
  views: number;
  platform?: string;
  uv?: string | null;
  postedAt?: Date;
}) {
  return {
    id: `row-${p.id}`,
    platformPostId: p.id,
    platform: p.platform ?? "INSTAGRAM",
    mediaUrl: `https://cdn/${p.id}.jpg`,
    permalinkUrl: null,
    caption: p.id,
    viewCount: p.views,
    likeCount: 0,
    commentCount: 0,
    postedAt: p.postedAt ?? new Date("2026-06-01T00:00:00Z"),
    connectedAccount: { userId: "user-1", username: "jess" },
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveActingUserId.mockResolvedValue(selfActing);
  mockPrisma.user.findUnique.mockResolvedValue({ name: "Jess" });
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/dashboard/top-videos · auth", () => {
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
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/dashboard/top-videos · custom range validation", () => {
  it.each([
    ["missing end", "?range=custom&start=2026-01-01"],
    ["missing start", "?range=custom&end=2026-01-31"],
    ["inverted", "?range=custom&start=2026-02-01&end=2026-01-01"],
  ])("rejects %s with 400 and no aggregation", async (_l, qs) => {
    const res = await GET(req(qs));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/dashboard/top-videos · creator scope", () => {
  it("reads ONLY the acting user's accounts — no campaign pin, no irrelevant filter", async () => {
    await GET(req());
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["user-1"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    // The brand route pins `campaign` and drops marked-irrelevant posts; the
    // creator lens does neither (the creator's own dashboard keeps them).
    expect(where.connectedAccount.campaign).toBeUndefined();
    expect(where.markedIrrelevantAt).toBeUndefined();
    // Self-session never builds the impersonation scope.
    expect(mockConnectedAccountScopeWhere).not.toHaveBeenCalled();
  });

  it("under View-as, ANDs the tenant scope onto the account filter (F3-r4 parity)", async () => {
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
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.campaign).toEqual(scopeCampaign);
    expect(where.connectedAccount.userId).toBe("user-1");
    // Tenant scope must not smuggle in the brand lens.
    expect(where.markedIrrelevantAt).toBeUndefined();
  });
});

describe("GET /api/dashboard/top-videos · ranking + serialization", () => {
  it("de-dupes per UnifiedVideo, pages with nextOffset, and serializes SELF-HEALING thumbnails", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // One cross-posted video (uv1): the 300-view TikTok copy represents it.
      makePost({ id: "p1", views: 100, uv: "uv1" }),
      makePost({ id: "p2", views: 300, platform: "TIKTOK", uv: "uv1" }),
      // Two standalone videos.
      makePost({ id: "p3", views: 200 }),
      makePost({ id: "p4", views: 50 }),
    ]);

    const res = await GET(req("?limit=2"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.total).toBe(3); // de-duped: uv1 + p3 + p4
    expect(
      body.videos.map((v: { platformPostId: string }) => v.platformPostId),
    ).toEqual(["p2", "p3"]);
    expect(body.nextOffset).toBe(2);
    // The thumbnail is the SELF-HEALING proxy URL keyed by the ROW id — never
    // the raw (expiring) mediaUrl the removed topPosts payload exposed.
    expect(body.videos[0].thumbnailUrl).toBe("heal:PLATFORM_POST:row-p2");
    expect(JSON.stringify(body)).not.toContain("https://cdn/");
    // Creator identity: own name; email DELIBERATELY absent (null).
    expect(body.videos[0]).toMatchObject({
      creatorId: "user-1",
      creatorName: "Jess",
      creatorEmail: null,
      username: "jess",
      views: 300,
    });
  });
});
