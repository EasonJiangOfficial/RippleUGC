/**
 * Tests for GET /api/brand/alerts/digest/creators — the per-creator rows
 * behind the Alerts page's "Manage per creator" digest list.
 *
 * Auth runs through the REAL lib/brand-auth (requireBrandSession), same
 * pattern as app/api/brand/alerts/digest/__tests__/route.test.ts — only
 * getServerSession + prisma are mocked underneath.
 *
 * NOTE (sim-vs-live gap, see CONCERNS in the final report): prisma is fully
 * mocked, as is this repo's convention for route tests (no real Postgres in
 * the suite). resolveDigestDiscordStatusForCreators and resolveDisplayImage
 * are also mocked here — their OWN prisma/S3 behavior is covered by
 * lib/community/__tests__/discord-digest.test.ts and is NOT re-verified by
 * this route test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  resolveDigestDiscordStatusForCreators: vi.fn(),
  resolveDisplayImage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/community/discord-digest", () => ({
  resolveDigestDiscordStatusForCreators: mocks.resolveDigestDiscordStatusForCreators,
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: mocks.resolveDisplayImage,
}));

import { GET } from "@/app/api/brand/alerts/digest/creators/route";

function seedBrandOwner(brandId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
}

function seedCommunityOwner(brandId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", orgType: "COMMUNITY" },
  });
}

function seedUnauthenticated() {
  mocks.getServerSession.mockResolvedValue(null);
}

function seedNoOrgSession() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "rando-1", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
}

function membership(over: {
  creatorId: string;
  discordDigestEnabled: boolean;
  name?: string | null;
  email?: string;
  image?: string | null;
}) {
  return {
    creatorId: over.creatorId,
    discordDigestEnabled: over.discordDigestEnabled,
    creator: {
      id: over.creatorId,
      name: over.name ?? `Name ${over.creatorId}`,
      email: over.email ?? `${over.creatorId}@example.com`,
      image: over.image ?? null,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
  mocks.resolveDigestDiscordStatusForCreators.mockResolvedValue(new Map());
  mocks.resolveDisplayImage.mockImplementation(async (v: string | null) => v);
});

describe("GET /api/brand/alerts/digest/creators — auth", () => {
  it("returns 401 for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("returns 403 for an authenticated caller with no brand/community org", async () => {
    seedNoOrgSession();
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/alerts/digest/creators — cross-tenant scoping", () => {
  it("scopes the membership query to ONLY the caller's own brandId", async () => {
    seedBrandOwner("brand-1");
    await GET();
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "brand-1" } }),
    );
  });

  it("works identically for a COMMUNITY org caller (org-kind-agnostic)", async () => {
    seedCommunityOwner("community-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership({ creatorId: "m1", discordDigestEnabled: true }),
    ]);
    mocks.resolveDigestDiscordStatusForCreators.mockResolvedValue(
      new Map([["m1", { connected: true, channelMapped: true }]]),
    );

    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "community-1" } }),
    );
    const body = await res.json();
    expect(body.creators).toHaveLength(1);
  });
});

describe("GET /api/brand/alerts/digest/creators — payload shape", () => {
  it("returns an empty array (no queries beyond membership lookup) for an org with zero creators", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ creators: [] });
    expect(mocks.resolveDigestDiscordStatusForCreators).not.toHaveBeenCalled();
  });

  it("maps each membership row to its digest state + discord readiness, mixed org", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership({ creatorId: "c1", discordDigestEnabled: true, name: "Casey", image: "https://cdn/casey.png" }),
      membership({ creatorId: "c2", discordDigestEnabled: false, name: "Robin", image: null }),
    ]);
    mocks.resolveDigestDiscordStatusForCreators.mockResolvedValue(
      new Map([
        ["c1", { connected: true, channelMapped: true }],
        ["c2", { connected: true, channelMapped: false }],
      ]),
    );

    const res = await GET();
    const body = await res.json();
    expect(body.creators).toEqual([
      {
        id: "c1",
        name: "Casey",
        email: "c1@example.com",
        image: "https://cdn/casey.png",
        discordDigestEnabled: true,
        discord: { connected: true, channelMapped: true },
      },
      {
        id: "c2",
        name: "Robin",
        email: "c2@example.com",
        image: null,
        discordDigestEnabled: false,
        discord: { connected: true, channelMapped: false },
      },
    ]);
    // Batched — ONE call for every creator, not one per creator.
    expect(mocks.resolveDigestDiscordStatusForCreators).toHaveBeenCalledTimes(1);
    expect(mocks.resolveDigestDiscordStatusForCreators).toHaveBeenCalledWith(
      "brand-1",
      ["c1", "c2"],
    );
  });

  it("falls back to connected=false/channelMapped=false when a creator is missing from the status map", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership({ creatorId: "c1", discordDigestEnabled: true }),
    ]);
    mocks.resolveDigestDiscordStatusForCreators.mockResolvedValue(new Map());

    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].discord).toEqual({ connected: false, channelMapped: false });
  });
});
