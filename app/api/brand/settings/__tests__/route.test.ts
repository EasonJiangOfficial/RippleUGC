/**
 * Tests for GET/PATCH /api/brand/settings — team-aware brand auth.
 *
 * GET is readable by ANY team member (owner or manager) and always returns
 * the BRAND org row resolved by requireBrandSession — never the caller's own
 * user row (a coach's personal row is not the brand). PATCH is OWNER-ONLY:
 * the fields are the brand's identity (name, slug, colors, website), so a
 * MANAGER gets 403 via requireBrandOwner.
 *
 * Auth runs through the REAL lib/brand-auth (getServerSession + the
 * BrandTeamMember resolution are mocked underneath) so the owner/manager
 * semantics are genuinely exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { GET, PATCH } from "@/app/api/brand/settings/route";
import { MEMBER_BLOCKS } from "@/lib/org/member-blocks";

const BRAND_PROFILE = {
  id: "brand-1",
  name: "Axle Owner",
  email: "owner@axle.com",
  brandName: "Axle",
  brandLogo: null,
  brandWebsite: null,
  brandColors: { primary: "#111111", secondary: "#222222" },
  brandSlug: "axle",
  showDashboardAlerts: true,
  showNotificationBell: true,
  roadmapEnabled: true,
  alertsEnabled: true,
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  hiddenNavItems: [] as string[],
  showMemberCommunityAnalytics: true,
};

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/settings", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function seedOwner() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "brand-1", role: "BRAND" },
  });
}

/** A non-BRAND-role caller holding a MANAGER seat on brand-1's team. */
function seedManager() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "coach-1", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue(BRAND_PROFILE);
  mocks.prisma.user.findFirst.mockResolvedValue(null);
  mocks.prisma.user.update.mockResolvedValue(BRAND_PROFILE);
});

describe("GET /api/brand/settings", () => {
  it("returns the brand profile for the owner", async () => {
    seedOwner();
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).brandName).toBe("Axle");
  });

  it("a team MANAGER can GET, with the profile read from the BRAND's row (not their own userId)", async () => {
    seedManager();
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brandName).toBe("Axle");
    // The profile row is the BRAND org, never the coach's personal row.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "brand-1" } }),
    );
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("selects the visibility fields (showDashboardAlerts / showNotificationBell)", async () => {
    seedOwner();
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

  it("selects the Features master-toggle fields (roadmapEnabled / alertsEnabled)", async () => {
    seedOwner();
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

describe("PATCH /api/brand/settings — visibility toggles", () => {
  it("persists showDashboardAlerts=false", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      showDashboardAlerts: false,
    });
    const res = await PATCH(patchReq({ showDashboardAlerts: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ showDashboardAlerts: false }),
      }),
    );
    expect((await res.json()).showDashboardAlerts).toBe(false);
  });

  it("persists showNotificationBell=false", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      showNotificationBell: false,
    });
    const res = await PATCH(patchReq({ showNotificationBell: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ showNotificationBell: false }),
      }),
    );
  });

  it("persists both booleans back to true (re-enable)", async () => {
    seedOwner();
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
    seedOwner();
    const res = await PATCH(patchReq({ showDashboardAlerts: "false" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a null value for showNotificationBell", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ showNotificationBell: null }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a team MANAGER cannot flip visibility toggles (owner-only)", async () => {
    seedManager();
    const res = await PATCH(patchReq({ showDashboardAlerts: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/settings — Features master toggles (roadmapEnabled / alertsEnabled)", () => {
  it("owner can disable roadmapEnabled — persisted and returned", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      roadmapEnabled: false,
    });
    const res = await PATCH(patchReq({ roadmapEnabled: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ roadmapEnabled: false }),
      }),
    );
    expect((await res.json()).roadmapEnabled).toBe(false);
  });

  it("owner can disable alertsEnabled — persisted and returned", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      alertsEnabled: false,
    });
    const res = await PATCH(patchReq({ alertsEnabled: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ alertsEnabled: false }),
      }),
    );
    expect((await res.json()).alertsEnabled).toBe(false);
  });

  it("owner can re-enable both flags back to true", async () => {
    seedOwner();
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
    seedOwner();
    const res = await PATCH(patchReq({ roadmapEnabled: "off" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a null value for alertsEnabled", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ alertsEnabled: null }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("a team MANAGER cannot flip Features toggles either — still 403, owner-only (same guard as Visibility)", async () => {
    seedManager();
    const res = await PATCH(patchReq({ roadmapEnabled: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/settings — member-dashboard visibility toggles (2026-07-17)", () => {
  it("owner can disable showMemberDashboardRoadmap — persisted and returned", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      showMemberDashboardRoadmap: false,
    });
    const res = await PATCH(patchReq({ showMemberDashboardRoadmap: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ showMemberDashboardRoadmap: false }),
      }),
    );
    expect((await res.json()).showMemberDashboardRoadmap).toBe(false);
  });

  it("owner can disable showMemberDashboardTodos independently of showMemberDashboardRoadmap", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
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

  it("a team MANAGER cannot flip either dashboard-visibility toggle — 403, owner-only (same guard as Features)", async () => {
    seedManager();
    const res = await PATCH(patchReq({ showMemberDashboardRoadmap: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean value for showMemberDashboardTodos (400, nothing written)", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ showMemberDashboardTodos: "off" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("GET selects both member-dashboard visibility fields", async () => {
    seedOwner();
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

  it("owner can disable showMemberCommunityAnalytics — persisted and returned", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      showMemberCommunityAnalytics: false,
    });
    const res = await PATCH(patchReq({ showMemberCommunityAnalytics: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ showMemberCommunityAnalytics: false }),
      }),
    );
    expect((await res.json()).showMemberCommunityAnalytics).toBe(false);
  });

  it("a team MANAGER cannot flip showMemberCommunityAnalytics — 403 (whole route is owner-only)", async () => {
    seedManager();
    const res = await PATCH(patchReq({ showMemberCommunityAnalytics: false }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("GET selects the showMemberCommunityAnalytics field", async () => {
    seedOwner();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          showMemberCommunityAnalytics: true,
        }),
      }),
    );
  });
});

describe("PATCH /api/brand/settings — OWNER-ONLY (brand identity)", () => {
  it("the owner can update brand identity fields", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ brandName: "Axle 2" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ brandName: "Axle 2" }),
      }),
    );
  });

  it("a team MANAGER gets 403 (owner-only) and nothing is written", async () => {
    seedManager();
    const res = await PATCH(patchReq({ brandName: "Hijacked" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/owner access required/i);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    const res = await PATCH(patchReq({ brandName: "X" }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/settings — opportunitiesEnabled is COMMUNITY-only and NEVER settable here (codex #17)", () => {
  it("silently STRIPS opportunitiesEnabled from a brand PATCH — the field is never persisted", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      brandName: "Renamed",
    });
    // A crafted brand PATCH that tries to sneak the community-only flag in
    // alongside a legitimate field. brandName persists; opportunitiesEnabled
    // must be zod-stripped and never reach prisma.user.update.
    const res = await PATCH(
      patchReq({ brandName: "Renamed", opportunitiesEnabled: false }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledTimes(1);
    const updateArg = mocks.prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.brandName).toBe("Renamed");
    // THE ISOLATION: the brand write must NOT carry opportunitiesEnabled.
    expect(updateArg.data).not.toHaveProperty("opportunitiesEnabled");
  });

  it("a brand PATCH carrying ONLY opportunitiesEnabled writes nothing → 400 (field stripped, empty update)", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ opportunitiesEnabled: false }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/no fields to update/i);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("GET /api/brand/settings never selects opportunitiesEnabled (not part of the brand shape)", async () => {
    seedOwner();
    await GET();
    const selectArg = mocks.prisma.user.findUnique.mock.calls[0][0] as {
      select: Record<string, unknown>;
    };
    expect(selectArg.select).not.toHaveProperty("opportunitiesEnabled");
  });
});

describe("PATCH /api/brand/settings — hiddenNavItems (Settings → Sidebar Items, leader-UX item 3)", () => {
  it("GET selects the hiddenNavItems field", async () => {
    seedOwner();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ hiddenNavItems: true }),
      }),
    );
  });

  it("the owner can persist a hiddenNavItems array — persisted and returned", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      hiddenNavItems: ["course", "vas"],
    });
    const res = await PATCH(patchReq({ hiddenNavItems: ["course", "vas"] }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ hiddenNavItems: ["course", "vas"] }),
      }),
    );
    expect((await res.json()).hiddenNavItems).toEqual(["course", "vas"]);
  });

  it("the owner can clear hiddenNavItems back to an empty array", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ hiddenNavItems: [] }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenNavItems: [] }),
      }),
    );
  });

  it("a team MANAGER cannot flip hiddenNavItems either — 403, owner-only (same guard as the rest of the route)", async () => {
    seedManager();
    const res = await PATCH(patchReq({ hiddenNavItems: ["team"] }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-array value for hiddenNavItems", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ hiddenNavItems: "course" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a hiddenNavItems array containing a non-string element", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ hiddenNavItems: ["course", 42] }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

// ─────────────── PER-BLOCK MEMBER VISIBILITY (hiddenMemberBlocks) ──────────
// Owner, 2026-08-08: "in the BRAND and community settings allow managers to
// turn off or on what blocks students see". Mirrored on the brand route so the
// ONE settings card works on both sides. The whole route is already owner-only
// (requireBrandOwner), so there is no per-field gate here — only the shared
// allowlist normalization, because this is a privacy setting.
describe("PATCH /api/brand/settings — hiddenMemberBlocks", () => {
  it("the owner can hide a block — normalized and persisted", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue({
      ...BRAND_PROFILE,
      hiddenMemberBlocks: ["course"],
    });
    const res = await PATCH(patchReq({ hiddenMemberBlocks: ["course"] }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: expect.objectContaining({ hiddenMemberBlocks: ["course"] }),
      }),
    );
  });

  it("UNKNOWN keys are stripped before they are ever written", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue(BRAND_PROFILE);
    await PATCH(patchReq({ hiddenMemberBlocks: ["course", "nope"] }));
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenMemberBlocks: ["course"] }),
      }),
    );
  });

  it("EVERY key the shared list offers is accepted on the brand route too", async () => {
    seedOwner();
    mocks.prisma.user.update.mockResolvedValue(BRAND_PROFILE);
    const all = MEMBER_BLOCKS.map((b) => b.key);
    await PATCH(patchReq({ hiddenMemberBlocks: all }));
    const written = mocks.prisma.user.update.mock.calls[0][0].data
      .hiddenMemberBlocks as string[];
    expect([...written].sort()).toEqual([...all].sort());
  });

  it("a team MANAGER cannot change it — 403 (whole route is owner-only)", async () => {
    seedManager();
    const res = await PATCH(patchReq({ hiddenMemberBlocks: ["course"] }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-array value (400, nothing written)", async () => {
    seedOwner();
    const res = await PATCH(patchReq({ hiddenMemberBlocks: "course" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("GET selects the hiddenMemberBlocks field", async () => {
    seedOwner();
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ hiddenMemberBlocks: true }),
      }),
    );
  });
});
