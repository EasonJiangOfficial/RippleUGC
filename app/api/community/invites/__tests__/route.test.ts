/**
 * Tests for the community invite-code surface:
 *  - GET /api/community/invites returns the sent-invites list AND the
 *    community campaign's `inviteCode` (the code/link the leader shares).
 *  - POST /api/community/invites/regenerate-code rotates that code, scoped to
 *    the leader's own community.
 *  - Both propagate the leader-guard error (no DB work) when unauthorized.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandInvite: { findMany: vi.fn() },
  campaign: { update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockGetOrCreateBrandCampaign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: (...a: unknown[]) => mockGetOrCreateBrandCampaign(...a),
}));

// POST-only collaborators — stubbed so importing the route module is safe.
vi.mock("@/lib/brand-invite-email", () => ({ sendBrandInviteEmail: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));
vi.mock("@/lib/money", () => ({ toNumOrNull: (n: unknown) => n }));

import { GET } from "@/app/api/community/invites/route";
import { POST as REGEN } from "@/app/api/community/invites/regenerate-code/route";

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/community/invites", () => {
  it("returns the invites list AND the campaign inviteCode", async () => {
    mockRequireCommunityLeader.mockResolvedValue(leaderOk);
    mockGetOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      inviteCode: "ABCD1234",
    });
    mockPrisma.brandInvite.findMany.mockResolvedValue([
      {
        id: "inv1",
        email: "a@test.com",
        status: "PENDING",
        acceptedBy: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        acceptedAt: null,
        createdAt: new Date(),
      },
    ]);

    const res = await GET();
    const body = (await res.json()) as {
      inviteCode: string;
      invites: { email: string }[];
    };

    expect(res.status).toBe(200);
    expect(body.inviteCode).toBe("ABCD1234");
    expect(body.invites).toHaveLength(1);
    expect(body.invites[0].email).toBe("a@test.com");
    // Code is sourced from THIS leader's community campaign.
    expect(mockGetOrCreateBrandCampaign).toHaveBeenCalledWith("community-1");
  });

  it("propagates the leader-guard error without touching the DB", async () => {
    mockRequireCommunityLeader.mockResolvedValue({
      communityId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockGetOrCreateBrandCampaign).not.toHaveBeenCalled();
    expect(mockPrisma.brandInvite.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/community/invites/regenerate-code", () => {
  it("rotates the code on the leader's own community campaign", async () => {
    mockRequireCommunityLeader.mockResolvedValue(leaderOk);
    mockGetOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      inviteCode: "OLDCODE1",
    });
    mockPrisma.campaign.update.mockResolvedValue({
      id: "camp-1",
      inviteCode: "NEWCODE2",
    });

    const res = await REGEN(new Request("http://t") as never, {});
    const body = (await res.json()) as { inviteCode: string };

    expect(res.status).toBe(200);
    expect(body.inviteCode).toBe("NEWCODE2");
    expect(mockGetOrCreateBrandCampaign).toHaveBeenCalledWith("community-1");
    // Update targets the resolved campaign with a fresh 8-char upper code.
    const arg = mockPrisma.campaign.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: "camp-1" });
    expect(arg.data.inviteCode).toMatch(/^[A-Z0-9]{8}$/);
  });

  it("propagates the leader-guard error without rotating", async () => {
    mockRequireCommunityLeader.mockResolvedValue({
      communityId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await REGEN(new Request("http://t") as never, {});
    expect(res.status).toBe(401);
    expect(mockPrisma.campaign.update).not.toHaveBeenCalled();
  });
});
