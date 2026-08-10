/**
 * Tests for lib/community/member-progress-log.ts — the DB-helper module
 * behind the member-facing self-report routes (mirrors self-todos.ts having
 * its own logic separated from the route).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  progressLogEntry: {
    findMany: vi.fn(),
    create: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  getProgressLogEntriesForMember,
  getMemberCommunityOrgs,
  resolveMemberOrgId,
  createMemberProgressLogEntry,
  updateMemberProgressLogEntry,
  deleteMemberProgressLogEntry,
} from "@/lib/community/member-progress-log";

const NOW = new Date("2026-07-22T15:00:00.000Z");

function entryRow(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    brandId: "community-A",
    creatorId: "member-1",
    authorRole: "MEMBER",
    authorUserId: "member-1",
    entryDate: new Date("2026-07-22T00:00:00.000Z"),
    body: "Posted a reel today",
    visibility: "SHARED",
    createdAt: new Date("2026-07-22T09:00:00.000Z"),
    updatedAt: new Date("2026-07-22T09:00:00.000Z"),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getProgressLogEntriesForMember", () => {
  it("returns [] when the member has no community memberships", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const result = await getProgressLogEntriesForMember("member-1", NOW);
    expect(result).toEqual([]);
    expect(mockPrisma.progressLogEntry.findMany).not.toHaveBeenCalled();
  });

  it("aggregates entries ACROSS ≥2 community memberships (union, not just the first)", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { name: null, brandName: "Alpha Community" } },
      { brandId: "community-B", brand: { name: null, brandName: "Beta Community" } },
    ]);
    mockPrisma.progressLogEntry.findMany.mockResolvedValue([
      entryRow({ id: "e1", brandId: "community-A" }),
      entryRow({ id: "e2", brandId: "community-B" }),
    ]);

    const result = await getProgressLogEntriesForMember("member-1", NOW);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.orgId).sort()).toEqual(["community-A", "community-B"]);
    expect(result.find((r) => r.orgId === "community-A")?.orgName).toBe("Alpha Community");
    expect(result.find((r) => r.orgId === "community-B")?.orgName).toBe("Beta Community");

    const call = mockPrisma.progressLogEntry.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      creatorId: "member-1",
      brandId: { in: ["community-A", "community-B"] },
      // *** THE PRIVACY LINE ***. This is the ONLY read that puts progress-log
      // entries in front of the creator they are about, so the whole scope
      // must be part of the WHERE — asserted here as an exact object so that
      // DELETING the scope fails this test rather than merely returning more
      // rows a mocked Prisma would happily hand back anyway. BOTH clauses
      // matter: `visibility` hides Discord's `/note` (owner 08-09), `AND
      // authorRole` hides every other leader note including the ones the web
      // composer already stored as SHARED (owner 08-10).
      visibility: "SHARED",
      AND: { authorRole: "MEMBER" },
    });
  });

  it("marks the caller's own entries editable per the same rule as the leader surface", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { name: null, brandName: "Alpha" } },
    ]);
    mockPrisma.progressLogEntry.findMany.mockResolvedValue([
      entryRow({ id: "e1", entryDate: new Date("2026-07-22T00:00:00.000Z") }),
      entryRow({ id: "e2", entryDate: new Date("2026-07-20T00:00:00.000Z") }),
    ]);
    const result = await getProgressLogEntriesForMember("member-1", NOW);
    expect(result.find((r) => r.id === "e1")?.editable).toBe(true);
    expect(result.find((r) => r.id === "e2")?.editable).toBe(false);
  });
});

describe("getMemberCommunityOrgs", () => {
  it("returns [] when the member has no COMMUNITY memberships", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "brand-X", brand: { orgType: "BRAND", name: null, brandName: "Brand X" } },
    ]);
    const orgs = await getMemberCommunityOrgs("member-1");
    expect(orgs).toEqual([]);
  });

  it("returns every COMMUNITY membership (not just ones with entries), excluding BRAND orgs", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { orgType: "COMMUNITY", name: null, brandName: "Alpha" } },
      { brandId: "community-B", brand: { orgType: "COMMUNITY", name: null, brandName: "Beta" } },
      { brandId: "brand-X", brand: { orgType: "BRAND", name: null, brandName: "Brand X" } },
    ]);
    const orgs = await getMemberCommunityOrgs("member-1");
    expect(orgs).toEqual([
      { orgId: "community-A", orgName: "Alpha" },
      { orgId: "community-B", orgName: "Beta" },
    ]);
  });
});

describe("resolveMemberOrgId", () => {
  it("400s when the member has zero community memberships", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const r = await resolveMemberOrgId("member-1", undefined);
    expect(r.error).toBe("Join a community to log an update.");
    expect(r.status).toBe(400);
  });

  it("auto-resolves when the member has exactly ONE community membership", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { orgType: "COMMUNITY" } },
    ]);
    const r = await resolveMemberOrgId("member-1", undefined);
    expect(r.error).toBeNull();
    expect(r.orgId).toBe("community-A");
  });

  it("400s a missing orgId when the member has >1 community membership", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { orgType: "COMMUNITY" } },
      { brandId: "community-B", brand: { orgType: "COMMUNITY" } },
    ]);
    const r = await resolveMemberOrgId("member-1", undefined);
    expect(r.error).not.toBeNull();
    expect(r.status).toBe(400);
  });

  it("403s an orgId the caller does NOT belong to (tenant-isolation)", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { orgType: "COMMUNITY" } },
      { brandId: "community-B", brand: { orgType: "COMMUNITY" } },
    ]);
    const r = await resolveMemberOrgId("member-1", "community-foreign");
    expect(r.error).not.toBeNull();
    expect(r.status).toBe(403);
  });

  it("403s an orgId naming a BRAND org (community-first — not silently accepted)", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { orgType: "COMMUNITY" } },
      { brandId: "brand-X", brand: { orgType: "BRAND" } },
    ]);
    const r = await resolveMemberOrgId("member-1", "brand-X");
    expect(r.error).not.toBeNull();
    expect(r.status).toBe(403);
  });

  it("accepts an explicit orgId matching one of the caller's own community memberships", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { brandId: "community-A", brand: { orgType: "COMMUNITY" } },
      { brandId: "community-B", brand: { orgType: "COMMUNITY" } },
    ]);
    const r = await resolveMemberOrgId("member-1", "community-B");
    expect(r.error).toBeNull();
    expect(r.orgId).toBe("community-B");
  });
});

describe("createMemberProgressLogEntry", () => {
  it("always creates a MEMBER entry stamped 'today'", async () => {
    mockPrisma.progressLogEntry.create.mockResolvedValue(entryRow());
    const result = await createMemberProgressLogEntry(
      "member-1",
      "community-A",
      "Posted a reel today",
      NOW,
    );
    expect(result.authorRole).toBe("MEMBER");

    const create = mockPrisma.progressLogEntry.create.mock.calls[0][0];
    expect(create.data).toMatchObject({
      brandId: "community-A",
      creatorId: "member-1",
      authorRole: "MEMBER",
      authorUserId: "member-1",
      body: "Posted a reel today",
    });
    expect(create.data.entryDate.toISOString()).toBe("2026-07-22T00:00:00.000Z");
  });
});

describe("updateMemberProgressLogEntry", () => {
  it("404s when no row is found for (id, memberId, MEMBER)", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(null);
    const r = await updateMemberProgressLogEntry("e1", "member-1", "edited", NOW);
    expect(r.error).not.toBeNull();
    expect(r.status).toBe(404);
    expect(mockPrisma.progressLogEntry.updateMany).not.toHaveBeenCalled();
  });

  it("the ownership lookup requires authorUserId === caller AND authorRole === MEMBER (a member can never edit a leader's note)", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(null);
    await updateMemberProgressLogEntry("e1", "member-1", "edited", NOW);
    const lookup = mockPrisma.progressLogEntry.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({
      id: "e1",
      authorUserId: "member-1",
      authorRole: "MEMBER",
      // Redundant with authorRole=MEMBER (a member entry can never be PRIVATE),
      // and carried anyway so EVERY creator-facing predicate in that module
      // looks identical — no blessed exceptions for a reader to have to trust.
      // The scope's own authorRole clause rides under `AND` precisely so it can
      // sit alongside the explicit one above without colliding.
      visibility: "SHARED",
      AND: { authorRole: "MEMBER" },
    });
  });

  it("409s once entryDate !== today (edit window closed)", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(
      entryRow({ entryDate: new Date("2026-07-20T00:00:00.000Z") }),
    );
    const r = await updateMemberProgressLogEntry("e1", "member-1", "edited", NOW);
    expect(r.error).toBe("Today's entry has closed for editing");
    expect(r.status).toBe(409);
    expect(mockPrisma.progressLogEntry.updateMany).not.toHaveBeenCalled();
  });

  it("edits the body when the entry is today's and owned by the caller", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(
      entryRow({ entryDate: new Date("2026-07-22T00:00:00.000Z") }),
    );
    mockPrisma.progressLogEntry.updateMany.mockResolvedValue({ count: 1 });
    const r = await updateMemberProgressLogEntry("e1", "member-1", "edited body", NOW);
    expect(r.error).toBeNull();
    expect(mockPrisma.progressLogEntry.updateMany).toHaveBeenCalledWith({
      where: {
        id: "e1",
        authorUserId: "member-1",
        authorRole: "MEMBER",
        visibility: "SHARED",
        AND: { authorRole: "MEMBER" },
      },
      data: { body: "edited body" },
    });
  });
});

describe("deleteMemberProgressLogEntry", () => {
  it("404s when no row is found for (id, memberId, MEMBER)", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(null);
    const r = await deleteMemberProgressLogEntry("e1", "member-1", NOW);
    expect(r.error).not.toBeNull();
    expect(r.status).toBe(404);
    expect(mockPrisma.progressLogEntry.deleteMany).not.toHaveBeenCalled();
  });

  it("409s once entryDate !== today (same edit-window rule as PATCH)", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(
      entryRow({ entryDate: new Date("2026-07-20T00:00:00.000Z") }),
    );
    const r = await deleteMemberProgressLogEntry("e1", "member-1", NOW);
    expect(r.error).toBe("Today's entry has closed for editing");
    expect(r.status).toBe(409);
    expect(mockPrisma.progressLogEntry.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes a today-dated, self-owned entry", async () => {
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(
      entryRow({ entryDate: new Date("2026-07-22T00:00:00.000Z") }),
    );
    mockPrisma.progressLogEntry.deleteMany.mockResolvedValue({ count: 1 });
    const r = await deleteMemberProgressLogEntry("e1", "member-1", NOW);
    expect(r.error).toBeNull();
    expect(mockPrisma.progressLogEntry.deleteMany).toHaveBeenCalledWith({
      where: {
        id: "e1",
        authorUserId: "member-1",
        authorRole: "MEMBER",
        visibility: "SHARED",
        AND: { authorRole: "MEMBER" },
      },
    });
  });
});
