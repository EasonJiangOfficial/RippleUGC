/**
 * GET /api/org/members/[creatorId]/posts/[postId] — the coach slideout read.
 *
 * The gate runs for real: `requireOrgSession` (lib/brand-auth.ts) against a
 * fake DB that applies the seat query's own role/orgType predicates, so an
 * EDITOR / HEAD_EDITOR / VA seat is refused by the data layer, not by a stub.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

type Seat = { userId: string; brandId: string; role: string; orgType: "BRAND" | "COMMUNITY" };
const world = vi.hoisted(() => ({
  seats: [] as Seat[],
  orgs: {} as Record<string, { role: string; orgType: string; brandName: string | null; name: string | null }>,
  members: new Set<string>(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  brandMembership: { findUnique: vi.fn() },
  platformPost: { findFirst: vi.fn(), findMany: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
  postFeedback: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockConn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/discord-digest", () => ({
  resolveOrgDiscordConnection: (...args: unknown[]) => mockConn(...args),
  resolveDigestChannelId: async () => null,
}));

import { GET } from "@/app/api/org/members/[creatorId]/posts/[postId]/route";

const POST_ROW = {
  id: "pp-1",
  platform: "TIKTOK",
  platformPostId: "7300000000000000001",
  caption: "Hook test",
  mediaUrl: null,
  permalinkUrl: null,
  mediaType: "VIDEO",
  viewCount: 500,
  likeCount: 20,
  commentCount: 5,
  shareCount: 2,
  savedCount: 0,
  postedAt: new Date("2026-10-20T15:00:00.000Z"),
  viewsSyncedAt: null,
  scheduledPostTargetId: null,
  scheduledPostTarget: null,
  unifiedVideoLink: null,
  connectedAccount: { username: "francis" },
};

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(creatorId: string, postId: string, query = "?orgKind=community") {
  return [
    new NextRequest(`http://localhost/api/org/members/${creatorId}/posts/${postId}${query}`),
    { params: Promise.resolve({ creatorId, postId }) },
  ] as const;
}

beforeEach(() => {
  vi.clearAllMocks();
  world.seats = [];
  world.orgs = {
    "org-c": { role: "BRAND", orgType: "COMMUNITY", brandName: "User Generated Motion", name: null },
    "org-c2": { role: "BRAND", orgType: "COMMUNITY", brandName: "Other Community", name: null },
    "org-b": { role: "BRAND", orgType: "BRAND", brandName: "Acme", name: null },
  };
  world.members = new Set(["org-c|creator-1", "org-b|creator-1"]);

  // The seat query, simulated with its OWN predicates (role allowlist, orgType).
  mockPrisma.brandTeamMember.findMany.mockImplementation(
    async (args: { where: { userId: string; role?: { in?: string[] }; brand?: { orgType?: string } } }) =>
      world.seats
        .filter((s) => s.userId === args.where.userId)
        .filter((s) => (args.where.role?.in ? args.where.role.in.includes(s.role) : true))
        .filter((s) => (args.where.brand?.orgType ? s.orgType === args.where.brand.orgType : true))
        .map((s) => ({ brandId: s.brandId, role: s.role, brand: { orgType: s.orgType } })),
  );
  mockPrisma.user.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => world.orgs[where.id] ?? null,
  );
  mockPrisma.brandMembership.findUnique.mockImplementation(
    async ({ where }: { where: { brandId_creatorId: { brandId: string; creatorId: string } } }) => {
      const k = where.brandId_creatorId;
      return world.members.has(`${k.brandId}|${k.creatorId}`) ? { id: "mem-1" } : null;
    },
  );
  mockPrisma.platformPost.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; connectedAccount: { userId: string } } }) =>
      where.id === "pp-1" && where.connectedAccount.userId === "creator-1" ? POST_ROW : null,
  );
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);
  mockPrisma.postFeedback.findMany.mockResolvedValue([]);
  mockConn.mockResolvedValue({ messagingId: "msg-1", botToken: "t", orgName: "UGM", isCommunity: true, guildId: "g" });
});

describe("GET · gate matrix", () => {
  it("400s a missing or doubled orgKind before auth", async () => {
    for (const q of ["", "?orgKind=x", "?orgKind=brand&orgKind=community"]) {
      const res = await GET(...req("creator-1", "pp-1", q));
      expect(res.status).toBe(400);
    }
    expect(mockGetServerSession).not.toHaveBeenCalled();
  });

  it("no session -> 401, nothing read", async () => {
    signIn(null);
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(401);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it.each(["EDITOR", "HEAD_EDITOR", "VA"])("a %s seat on the community -> 403", async (role) => {
    signIn("staff-1");
    world.seats = [{ userId: "staff-1", brandId: "org-c", role, orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("the creator themself (no seat) -> 403", async () => {
    signIn("creator-1");
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(403);
  });

  it("the creator themself, even holding a MANAGER seat on that org -> 403", async () => {
    signIn("creator-1");
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("another community's leader -> 403", async () => {
    signIn("org-c2", "BRAND");
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("a BRAND org asking with orgKind=community (wider lens) -> 403", async () => {
    signIn("org-b", "BRAND");
    const res = await GET(...req("creator-1", "pp-1", "?orgKind=community"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("a creator not on this org's roster -> 403", async () => {
    signIn("org-c", "BRAND");
    const res = await GET(...req("creator-9", "pp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("a post outside the org's account lens -> 404", async () => {
    signIn("org-c", "BRAND");
    const res = await GET(...req("creator-1", "pp-of-someone-else"));
    expect(res.status).toBe(404);
    expect(mockPrisma.postFeedback.findMany).not.toHaveBeenCalled();
  });
});

describe("GET · allowed", () => {
  it("the community account gets contract A through the community lens", async () => {
    signIn("org-c", "BRAND");
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    // 2026-10-28 ruling (one block per video): contract A carries the video's
    // `combined` totals, null when the opened post is the video's only copy.
    expect(Object.keys(body).sort()).toEqual(["combined", "copies", "discord", "feedback", "history", "post"]);
    expect(body.combined).toBeNull();
    expect(body.post).toMatchObject({
      postId: "pp-1",
      videoUrl: "https://www.tiktok.com/@francis/video/7300000000000000001",
      importedPost: true,
      metrics: { views: 500, likes: 20, comments: 5, shares: 2, saves: null, engagementRate: 0.05 },
    });
    expect(mockPrisma.platformPost.findFirst.mock.calls[0][0].where).toEqual({
      id: "pp-1",
      connectedAccount: { userId: "creator-1", disconnectedAt: null },
    });
    expect(mockPrisma.postFeedback.findMany.mock.calls[0][0].where.orgId).toBe("org-c");
    expect(JSON.stringify(body)).not.toMatch(/email/i);
  });

  it("a MANAGER seat of the community is served the session org, never another", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(200);
    // 2026-10-23 ruling (review F7): the flags resolve via the send path, keyed on the session org.
    expect(mockConn).toHaveBeenCalledWith("org-c");
  });

  it("a brand org with orgKind=brand reads through the brand lens", async () => {
    signIn("org-b", "BRAND");
    const res = await GET(...req("creator-1", "pp-1", "?orgKind=brand"));
    expect(res.status).toBe(200);
    expect(mockPrisma.platformPost.findFirst.mock.calls[0][0].where.connectedAccount).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      OR: [{ campaign: { brandId: "org-b" } }, { campaignId: null }, { campaign: { brandId: null } }],
    });
  });
});
