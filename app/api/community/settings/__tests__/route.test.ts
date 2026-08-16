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
import { MEMBER_BLOCKS } from "@/lib/org/member-blocks";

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
  opportunitiesEnabled: true,
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  hiddenNavItems: [] as string[],
  showMemberCommunityAnalytics: true,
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

  it("a MANAGER (leader, non-owner) is BLOCKED from disabling alertsEnabled — 403, row untouched (fix round 1: toggles are owner-only, unlike this route's other fields)", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ alertsEnabled: false }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER is BLOCKED from enabling roadmapEnabled too (both toggles, not just alertsEnabled)", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ roadmapEnabled: true }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER is BLOCKED even when a toggle is mixed into an otherwise leader-accessible PATCH body", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(
      patchReq({ brandName: "New Name", alertsEnabled: false }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER can still PATCH non-toggle fields normally — the owner gate does NOT widen to the rest of the route (regression guard)", async () => {
    seedLeader("MANAGER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      brandName: "New Name",
    });
    const res = await PATCH(patchReq({ brandName: "New Name" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ brandName: "New Name" }),
      }),
    );
  });

  it("the OWNER can disable alertsEnabled — 200, persisted", async () => {
    seedLeader("OWNER");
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

describe("PATCH /api/community/settings — member-dashboard visibility toggles (2026-07-17)", () => {
  it("the OWNER can disable showMemberDashboardRoadmap — persisted and returned", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      showMemberDashboardRoadmap: false,
    });
    const res = await PATCH(patchReq({ showMemberDashboardRoadmap: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ showMemberDashboardRoadmap: false }),
      }),
    );
    expect((await res.json()).showMemberDashboardRoadmap).toBe(false);
  });

  it("the OWNER can disable showMemberDashboardTodos independently", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      showMemberDashboardTodos: false,
    });
    const res = await PATCH(patchReq({ showMemberDashboardTodos: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ showMemberDashboardTodos: false }),
      }),
    );
  });

  it("a MANAGER (leader, non-owner) is BLOCKED from disabling either toggle — 403, row untouched", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ showMemberDashboardRoadmap: false }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER is BLOCKED even when the toggle is mixed into an otherwise leader-accessible PATCH body", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(
      patchReq({ brandName: "New Name", showMemberDashboardTodos: false }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER can still PATCH non-toggle fields normally (regression guard, same as Features)", async () => {
    seedLeader("MANAGER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      brandName: "New Name",
    });
    const res = await PATCH(patchReq({ brandName: "New Name" }));
    expect(res.status).toBe(200);
  });

  it("rejects a non-boolean value for showMemberDashboardRoadmap (400, nothing written)", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ showMemberDashboardRoadmap: "off" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("persists both flags back to true (re-enable)", async () => {
    seedLeader();
    const res = await PATCH(
      patchReq({ showMemberDashboardRoadmap: true, showMemberDashboardTodos: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        }),
      }),
    );
  });

  it("GET selects both member-dashboard visibility fields", async () => {
    seedLeader();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        }),
      }),
    );
  });

  it("the OWNER can disable showMemberCommunityAnalytics — persisted and returned", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      showMemberCommunityAnalytics: false,
    });
    const res = await PATCH(patchReq({ showMemberCommunityAnalytics: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ showMemberCommunityAnalytics: false }),
      }),
    );
    expect((await res.json()).showMemberCommunityAnalytics).toBe(false);
  });

  it("a MANAGER (leader, non-owner) is BLOCKED from toggling showMemberCommunityAnalytics — 403, row untouched", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ showMemberCommunityAnalytics: false }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean showMemberCommunityAnalytics (400, nothing written)", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ showMemberCommunityAnalytics: "no" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("GET selects the showMemberCommunityAnalytics field", async () => {
    seedLeader();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          showMemberCommunityAnalytics: true,
        }),
      }),
    );
  });

  it("returns the guard's error for a non-leader; nothing is written", async () => {
    seedUnauthorized();
    const res = await PATCH(patchReq({ showMemberDashboardRoadmap: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a student (non-leader) cannot PATCH hiddenMemberBlocks — 403, row untouched", async () => {
    seedUnauthorized();
    const res = await PATCH(patchReq({ hiddenMemberBlocks: ["course"] }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("community settings — opportunitiesEnabled master toggle (COMMUNITY-only, codex #17)", () => {
  it("GET selects the opportunitiesEnabled field", async () => {
    seedLeader();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ opportunitiesEnabled: true }),
      }),
    );
  });

  it("the OWNER can disable opportunitiesEnabled — persisted and returned", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      opportunitiesEnabled: false,
    });
    const res = await PATCH(patchReq({ opportunitiesEnabled: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ opportunitiesEnabled: false }),
      }),
    );
    expect((await res.json()).opportunitiesEnabled).toBe(false);
  });

  it("a MANAGER (leader, non-owner) is BLOCKED from setting opportunitiesEnabled — 403, row untouched", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ opportunitiesEnabled: false }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER is BLOCKED even when opportunitiesEnabled is mixed into an otherwise leader-accessible PATCH", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(
      patchReq({ brandName: "New Name", opportunitiesEnabled: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean value for opportunitiesEnabled (400, nothing written)", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ opportunitiesEnabled: "off" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("community settings — hiddenNavItems (Settings → Sidebar Items, leader-UX item 3)", () => {
  it("GET selects the hiddenNavItems field", async () => {
    seedLeader();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ hiddenNavItems: true }),
      }),
    );
  });

  it("the OWNER can persist a hiddenNavItems array — persisted and returned", async () => {
    seedLeader("OWNER");
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      hiddenNavItems: ["leaderboard"],
    });
    const res = await PATCH(patchReq({ hiddenNavItems: ["leaderboard"] }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "community-1" },
        data: expect.objectContaining({ hiddenNavItems: ["leaderboard"] }),
      }),
    );
    expect((await res.json()).hiddenNavItems).toEqual(["leaderboard"]);
  });

  it("a MANAGER (leader, non-owner) is BLOCKED from setting hiddenNavItems — 403, row untouched (owner-only, like Features)", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ hiddenNavItems: ["team"] }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a MANAGER is BLOCKED even when hiddenNavItems is mixed into an otherwise leader-accessible PATCH", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(
      patchReq({ brandName: "New Name", hiddenNavItems: ["course"] }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-array value for hiddenNavItems", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ hiddenNavItems: "course" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a hiddenNavItems array containing a non-string element", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ hiddenNavItems: [true] }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

// ─────────────── PER-BLOCK MEMBER VISIBILITY (hiddenMemberBlocks) ──────────
// Owner, 2026-08-08: "allow managers to turn off or on what blocks students
// see". The column is a privacy setting, so it is OWNER-only and every written
// value is normalized through the shared allowlist (lib/org/member-blocks.ts).
describe("PATCH /api/community/settings — hiddenMemberBlocks", () => {
  it("the OWNER can hide a block — normalized, sorted, and persisted", async () => {
    seedLeader();
    mocks.prisma.user.update.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      hiddenMemberBlocks: ["leaderboard"],
    });
    const res = await PATCH(patchReq({ hiddenMemberBlocks: ["leaderboard"] }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenMemberBlocks: ["leaderboard"] }),
      }),
    );
  });

  it("UNKNOWN keys are stripped before they are ever written", async () => {
    seedLeader();
    mocks.prisma.user.update.mockResolvedValue(COMMUNITY_PROFILE);
    await PATCH(
      patchReq({ hiddenMemberBlocks: ["leaderboard", "nope", "dashboard"] }),
    );
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenMemberBlocks: ["leaderboard"] }),
      }),
    );
  });

  it("EVERY key the shared list offers is accepted (settings UI and column agree)", async () => {
    seedLeader();
    mocks.prisma.user.update.mockResolvedValue(COMMUNITY_PROFILE);
    const all = MEMBER_BLOCKS.map((b) => b.key);
    await PATCH(patchReq({ hiddenMemberBlocks: all }));
    const written = mocks.prisma.user.update.mock.calls[0][0].data
      .hiddenMemberBlocks as string[];
    expect([...written].sort()).toEqual([...all].sort());
  });

  it("an empty array clears every hide (show everything again)", async () => {
    seedLeader();
    mocks.prisma.user.update.mockResolvedValue(COMMUNITY_PROFILE);
    await PATCH(patchReq({ hiddenMemberBlocks: [] }));
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenMemberBlocks: [] }),
      }),
    );
  });

  it("a MANAGER (leader, non-owner) is BLOCKED — 403, row untouched", async () => {
    seedLeader("MANAGER");
    const res = await PATCH(patchReq({ hiddenMemberBlocks: ["leaderboard"] }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-array hiddenMemberBlocks (400, nothing written)", async () => {
    seedLeader();
    const res = await PATCH(patchReq({ hiddenMemberBlocks: "leaderboard" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("GET selects the hiddenMemberBlocks field", async () => {
    seedLeader();
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...COMMUNITY_PROFILE,
      hiddenMemberBlocks: ["course"],
    });
    const res = await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ hiddenMemberBlocks: true }),
      }),
    );
    expect((await res.json()).hiddenMemberBlocks).toEqual(["course"]);
  });
});
