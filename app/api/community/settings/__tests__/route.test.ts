/**
 * Tests for GET/PATCH /api/community/settings — community-leader auth.
 *
 * Both GET and PATCH are gated by requireCommunityLeader() (owner OR
 * manager of a COMMUNITY org — see lib/community/auth.ts), unlike the brand
 * route where PATCH is owner-only. The visibility toggles
 * (showDashboardAlerts / showNotificationBell) piggyback on the same
 * profile+branding PATCH as brandName/brandWebsite/brandColors.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET, PATCH } from "@/app/api/community/settings/route";

const COMMUNITY_PROFILE = {
  id: "community-1",
  name: "Leader Name",
  email: "leader@catalyst.com",
  brandName: "Creator Catalyst",
  brandLogo: null,
  brandWebsite: null,
  brandColors: { primary: "#111111", secondary: "#222222" },
  showDashboardAlerts: true,
  showNotificationBell: true,
  roadmapEnabled: true,
  alertsEnabled: true,
};

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/settings", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function seedLeader(teamRole: "OWNER" | "MANAGER" = "OWNER") {
  mockRequireCommunityLeader.mockResolvedValue({
    userId: teamRole === "OWNER" ? "community-1" : "coach-1",
    communityId: "community-1",
    communityName: "Creator Catalyst",
    teamRole,
    error: null,
  });
}

function seedUnauthorized() {
  mockRequireCommunityLeader.mockResolvedValue({
    userId: null,
    communityId: null,
    communityName: null,
    teamRole: null,
    error: new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.user.findUnique.mockResolvedValue(COMMUNITY_PROFILE);
  mocks.prisma.user.update.mockResolvedValue(COMMUNITY_PROFILE);
});

describe("GET /api/community/settings", () => {
  it("returns the community profile for the leader", async () => {
    seedLeader();
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).brandName).toBe("Creator Catalyst");
  });

  it("selects the visibility fields (showDashboardAlerts / showNotificationBell)", async () => {
    seedLeader();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          showDashboardAlerts: true,
          showNotificationBell: true,
        }),
      }),
    );
  });

  it("returns the guard's error for a non-leader", async () => {
    seedUnauthorized();
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("selects the Features master-toggle fields (roadmapEnabled / alertsEnabled)", async () => {
    seedLeader();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          roadmapEnabled: true,
          alertsEnabled: true,
        }),
      }),
    );
  });
});

describe("PATCH /api/community/settings — visibility toggles", () => {
  it("the OWNER can persist showDashboardAlerts=false", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      showDashboardAlerts: false,
    });
    const res = await PATCH(patchReq({ showDashboardAlerts: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ showDashboardAlerts: false }),
      }),
    );
    expect((await res.json()).showDashboardAlerts).toBe(false);
  });

  it("a MANAGER (leader, non-owner) can also persist showNotificationBell=false", async () => {
    seedLeader("MANAGER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      showNotificationBell: false,
    });
    const res = await PATCH(patchReq({ showNotificationBell: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ showNotificationBell: false }),
      }),
    );
  });

  it("persists both booleans back to true (re-enable)", async () => {
    seedLeader();
    const res = await PATCH(
      patchReq({ showDashboardAlerts: true, showNotificationBell: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          showDashboardAlerts: true,
          showNotificationBell: true,
        }),
      }),
    );
  });

  it("rejects a non-boolean string value for showDashboardAlerts", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ showDashboardAlerts: "false" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a null value for showNotificationBell", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ showNotificationBell: null }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("returns the guard's error for a non-leader; nothing is written (regression)", async () => {
    seedUnauthorized();
    const res = await PATCH(patchReq({ showDashboardAlerts: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/community/settings — Features master toggles (roadmapEnabled / alertsEnabled)", () => {
  it("the OWNER can disable roadmapEnabled — persisted and returned", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      roadmapEnabled: false,
    });
    const res = await PATCH(patchReq({ roadmapEnabled: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ roadmapEnabled: false }),
      }),
    );
    expect((await res.json()).roadmapEnabled).toBe(false);
  });

  it("a MANAGER (leader, non-owner) can also disable alertsEnabled — this route's PATCH guard admits managers (unlike brand's owner-only)", async () => {
    seedLeader("MANAGER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      alertsEnabled: false,
    });
    const res = await PATCH(patchReq({ alertsEnabled: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ alertsEnabled: false }),
      }),
    );
  });

  it("persists both feature flags back to true (re-enable)", async () => {
    seedLeader();
    const res = await PATCH(
      patchReq({ roadmapEnabled: true, alertsEnabled: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          roadmapEnabled: true,
          alertsEnabled: true,
        }),
      }),
    );
  });

  it("rejects a non-boolean value for roadmapEnabled", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ roadmapEnabled: "off" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("returns the guard's error for a non-leader; nothing is written", async () => {
    seedUnauthorized();
    const res = await PATCH(patchReq({ alertsEnabled: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});
