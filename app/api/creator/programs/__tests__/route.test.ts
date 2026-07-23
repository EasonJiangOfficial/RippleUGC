/**
 * Tests for GET /api/creator/programs.
 *
 * The session creator's BrandMembership rows joined to the org User, powering
 * the Sidebar's per-program collapsible nav group (creator program dropdown,
 * leader-UX item 5). Auth goes through the SAME impersonation-aware resolver
 * the creator-todos summary route uses (lib/community/acting-user), so admin
 * "Log in as" is transparently handled there — the one case THIS route must
 * itself refuse is a live read-only "View as" session (impersonating: true):
 * it returns an empty list rather than ever resolving/serving program data
 * through that surface.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/creator/programs/route";

function seedActing(overrides: Partial<{
  actingUserId: string;
  sessionUserId: string;
  impersonating: boolean;
}> = {}) {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: "creator-1",
    sessionUserId: "creator-1",
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: null,
    ...overrides,
  });
}

function seedUnauthorized() {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: null,
    sessionUserId: null,
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
});

describe("GET /api/creator/programs — auth", () => {
  it("returns the resolver's error for an unauthenticated caller; no DB read", async () => {
    seedUnauthorized();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("returns an EMPTY list while a read-only 'View as' impersonation is live — never queries the DB (do not leak data through that surface)", async () => {
    seedActing({ impersonating: true, actingUserId: "impersonated-creator" });
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).programs).toEqual([]);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/creator/programs — memberships", () => {
  it("returns an empty list for a creator with no BrandMembership rows (fail-silent empty)", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).programs).toEqual([]);
  });

  it("maps each membership's org to {id, name, orgType, roadmapEnabled, opportunitiesEnabled}", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "community-1",
          name: "Leader Name",
          brandName: "Creator Catalyst",
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: false,
        },
      },
      {
        brand: {
          id: "brand-1",
          name: "Owner Name",
          brandName: "Axle",
          orgType: "BRAND",
          roadmapEnabled: false,
          opportunitiesEnabled: true,
        },
      },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const { programs } = await res.json();
    expect(programs).toEqual([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: false,
      },
      {
        id: "brand-1",
        name: "Axle",
        orgType: "BRAND",
        roadmapEnabled: false,
        opportunitiesEnabled: true,
      },
    ]);
  });

  it("queries by the RESOLVED acting user id, not a raw session id (impersonation-aware)", async () => {
    seedActing({ actingUserId: "resolved-creator" });
    await GET();
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { creatorId: "resolved-creator" },
      }),
    );
  });

  it("falls back to the org's `name` then a generic label when brandName is null", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "org-1",
          name: null,
          brandName: null,
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: true,
        },
      },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(typeof programs[0].name).toBe("string");
    expect(programs[0].name.length).toBeGreaterThan(0);
  });
});
