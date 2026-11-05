/**
 * GET /api/org/members/[creatorId]/daily-targets — the coach calendar read.
 *
 * The gate runs for real (`requireOrgMemberGate` -> `requireOrgSession`)
 * against a fake DB that applies the seat query's own role/orgType
 * predicates, as the post-detail route test does, so an EDITOR / HEAD_EDITOR /
 * VA seat is refused by the data layer, not by a stub.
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
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
// The post-detail module (the gate's home) imports the Discord resolver.
vi.mock("@/lib/community/discord-digest", () => ({ resolveDigestDiscordStatus: vi.fn() }));

import { GET } from "@/app/api/org/members/[creatorId]/daily-targets/route";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(creatorId: string, query = "?orgKind=community") {
  return [
    new NextRequest(`http://localhost/api/org/members/${creatorId}/daily-targets${query}`),
    { params: Promise.resolve({ creatorId }) },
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

  mockPrisma.brandTeamMember.findMany.mockImplementation(
    async (args: { where: { userId: string; role?: { in?: string[] }; brand?: { orgType?: string } } }) =>
      world.seats
        .filter((s) => s.userId === args.where.userId)
        .filter((s) => (args.where.role?.in ? args.where.role.in.includes(s.role) : true))
        .filter((s) => (args.where.brand?.orgType ? s.orgType === args.where.brand.orgType : true))
        .map((s) => ({ brandId: s.brandId, role: s.role, brand: { orgType: s.orgType } })),
  );
  // One findUnique serves the gate's org re-read and the calendar's creator
  // zone read; the creator row carries only the zone columns.
  mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    world.orgs[where.id] ??
    (where.id === "creator-1" ? { timezone: "America/New_York", driveWatchFolders: [] } : null),
  );
  mockPrisma.brandMembership.findUnique.mockImplementation(
    async ({ where }: { where: { brandId_creatorId: { brandId: string; creatorId: string } } }) => {
      const k = where.brandId_creatorId;
      return world.members.has(`${k.brandId}|${k.creatorId}`) ? { id: "mem-1" } : null;
    },
  );
  mockPrisma.campaign.findMany.mockResolvedValue([
    { id: "deal-a", userId: "creator-1", brandId: "org-b", dailyVideos: 1, createdAt: new Date("2026-09-01T12:00:00Z"), archivedAt: null },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
});

const nothingRead = () => {
  expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
};

describe("GET · gate matrix", () => {
  it("400s a missing, unknown or doubled orgKind before auth", async () => {
    for (const q of ["", "?orgKind=x", "?orgKind=brand&orgKind=community"]) {
      const res = await GET(...req("creator-1", q));
      expect(res.status).toBe(400);
    }
    expect(mockGetServerSession).not.toHaveBeenCalled();
  });

  it("no session -> 401, nothing read", async () => {
    signIn(null);
    const res = await GET(...req("creator-1"));
    expect(res.status).toBe(401);
    nothingRead();
  });

  it.each(["EDITOR", "HEAD_EDITOR", "VA"])("a %s seat on the community -> 403", async (role) => {
    signIn("staff-1");
    world.seats = [{ userId: "staff-1", brandId: "org-c", role, orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1"));
    expect(res.status).toBe(403);
    nothingRead();
  });

  it("the creator themself -> 403, even holding a MANAGER seat", async () => {
    signIn("creator-1");
    expect((await GET(...req("creator-1"))).status).toBe(403);
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await GET(...req("creator-1"))).status).toBe(403);
    nothingRead();
  });

  it("another community's leader -> 403", async () => {
    signIn("org-c2", "BRAND");
    expect((await GET(...req("creator-1"))).status).toBe(403);
    nothingRead();
  });

  it("a BRAND org asking with orgKind=community (wider lens) -> 403", async () => {
    signIn("org-b", "BRAND");
    expect((await GET(...req("creator-1", "?orgKind=community"))).status).toBe(403);
    nothingRead();
  });

  it("a creator not on this org's roster -> 403", async () => {
    signIn("org-c", "BRAND");
    expect((await GET(...req("creator-9"))).status).toBe(403);
    nothingRead();
  });

  it("400s a bad or doubled month after the gate", async () => {
    signIn("org-c", "BRAND");
    for (const q of ["&month=2026-13", "&month=26-10", "&month=2026-10-01", "&month=2026-10&month=2026-09"]) {
      const res = await GET(...req("creator-1", `?orgKind=community${q}`));
      expect(res.status).toBe(400);
    }
    nothingRead();
  });
});

describe("GET · allowed", () => {
  it("the community account gets contract C through the community lens", async () => {
    signIn("org-c", "BRAND");
    const res = await GET(...req("creator-1", "?orgKind=community&month=2026-10"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["days", "month", "summary", "timeZone", "today"]);
    expect(body).toMatchObject({ month: "2026-10", timeZone: "America/New_York" });
    expect(body.days).toHaveLength(31);
    // Since 2026-11-04 the deal read needs no bound account; the lens scopes the posts.
    expect(mockPrisma.campaign.findMany.mock.calls[0][0].where.connectedAccounts).toBeUndefined();
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.connectedAccount).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
    });
    expect(JSON.stringify(body)).not.toMatch(/email/i);
  });

  it("a MANAGER seat of the community is served the session org's lens", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1"));
    expect(res.status).toBe(200);
  });

  it("a brand org with orgKind=brand reads through the brand lens", async () => {
    signIn("org-b", "BRAND");
    const res = await GET(...req("creator-1", "?orgKind=brand&month=2026-10"));
    expect(res.status).toBe(200);
    expect(mockPrisma.campaign.findMany.mock.calls[0][0].where.OR).toEqual([{ brandId: null }, { brandId: "org-b" }]);
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.connectedAccount).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      OR: [{ campaign: { brandId: "org-b" } }, { campaignId: null }, { campaign: { brandId: null } }],
    });
  });
});
