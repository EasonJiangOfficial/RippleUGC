/**
 * Tests for GET /api/community/alerts/digest/creators — the per-creator rows
 * behind the COMMUNITY Alerts page's "Manage per creator" digest list, the
 * community sibling of /api/brand/alerts/digest/creators.
 *
 * Auth runs through the REAL lib/community/auth (requireCommunityLeader). Only
 * getServerSession + prisma are mocked; resolveDigestDiscordStatusForCreators
 * and resolveDisplayImage (invoked inside the shared lib/alerts/digest-admin
 * helper) are mocked here — their own prisma/S3 behavior is covered by
 * lib/community/__tests__/discord-digest.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  resolveDigestDiscordStatusForCreators: vi.fn(),
  resolveDisplayImage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/community/discord-digest", () => ({
  resolveDigestDiscordStatusForCreators:
    mocks.resolveDigestDiscordStatusForCreators,
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: mocks.resolveDisplayImage,
}));

import { GET } from "@/app/api/community/alerts/digest/creators/route";

function seedCommunityOwner(communityId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: communityId, role: "BRAND", orgType: "COMMUNITY" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

function seedDualManager(userId: string, communityId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: communityId, role: "MANAGER", brand: { orgType: "COMMUNITY" } },
  ]);
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

function seedBrandOrgResolution(id: string) {
  mocks.getServerSession.mockResolvedValue({ user: { id, role: "BRAND" } });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "BRAND",
    brandName: "Acme Brand",
  });
}

/**
 * Resolves as an org OWNER (BRAND-role token) but the DB org row is
 * INCONSISTENT: orgType COMMUNITY yet role is NOT BRAND. requireCommunityLeader
 * must 403 on the role half of its fail-safe (lib/community/auth.ts:97).
 */
function seedInconsistentRoleOrg(orgId: string) {
  mocks.getServerSession.mockResolvedValue({ user: { id: orgId, role: "BRAND" } });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "CREATOR",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

function seedUnauthenticated() {
  mocks.getServerSession.mockResolvedValue(null);
}

function membership(over: {
  creatorId: string;
  discordDigestEnabled: boolean;
  name?: string | null;
  image?: string | null;
}) {
  return {
    creatorId: over.creatorId,
    discordDigestEnabled: over.discordDigestEnabled,
    creator: {
      id: over.creatorId,
      name: over.name ?? `Name ${over.creatorId}`,
      email: `${over.creatorId}@example.com`,
      image: over.image ?? null,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue(null);
  mocks.resolveDigestDiscordStatusForCreators.mockResolvedValue(new Map());
  mocks.resolveDisplayImage.mockImplementation(async (v: string | null) => v);
});

describe("GET /api/community/alerts/digest/creators — auth", () => {
  it("returns 401 for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("returns 403 when the resolved org is a BRAND, not a community", async () => {
    seedBrandOrgResolution("brand-1");
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("returns 403 when the DB org row's role is not BRAND (stale/inconsistent row) and reads nothing", async () => {
    seedInconsistentRoleOrg("comm-1");
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/alerts/digest/creators — community scoping", () => {
  it("lists the community owner's members scoped to their org id", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership({ creatorId: "m1", discordDigestEnabled: true }),
    ]);
    mocks.resolveDigestDiscordStatusForCreators.mockResolvedValue(
      new Map([["m1", { connected: true, channelMapped: true }]]),
    );

    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "comm-1" } }),
    );
    // Discord-status resolution runs against the SAME community id.
    expect(mocks.resolveDigestDiscordStatusForCreators).toHaveBeenCalledWith(
      "comm-1",
      ["m1"],
    );
    const body = await res.json();
    expect(body.creators).toHaveLength(1);
  });

  it("resolves + scopes to the COMMUNITY org for a dual brand+community manager", async () => {
    seedDualManager("dual-1", "comm-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership({ creatorId: "m1", discordDigestEnabled: false }),
    ]);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "dual-1",
          // C1: staff-only seats (EDITOR/HEAD_EDITOR/VA) never resolve an org
          // session — the allowlist is part of the query, not a post-filter.
          role: { in: ["OWNER", "MANAGER"] },
          brand: { orgType: "COMMUNITY" },
        },
      }),
    );
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "comm-1" } }),
    );
  });

  it("returns an empty list (no status resolution) for a community with zero members", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ creators: [] });
    expect(
      mocks.resolveDigestDiscordStatusForCreators,
    ).not.toHaveBeenCalled();
  });
});
