/**
 * Tests for /api/brand/team/[id] — PATCH (role change + creator-alert email
 * toggle) and DELETE.
 *
 * Permission rules pinned here (per field):
 *  - `role`: OWNER only (org account or delegated membership OWNER) — a
 *    MANAGER gets 403 before any helper runs.
 *  - `emailOnCreatorAlerts`: any team member may CALL the route; the shared
 *    helper allows OWNER/MANAGER-flips-anyone and staff-flips-own (its `forbidden`
 *    maps to 403 here). The acting identity is passed through verbatim.
 *  - DELETE stays owner-only (unchanged).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    // Used by requireBrandSession to resolve a non-BRAND user's membership.
    brandTeamMember: { findMany: vi.fn() },
  },
  changeTeamRole: vi.fn(),
  removeTeamMember: vi.fn(),
  setTeamMemberAlertEmailPref: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/team/manage", () => ({
  changeTeamRole: mocks.changeTeamRole,
  removeTeamMember: mocks.removeTeamMember,
  setTeamMemberAlertEmailPref: mocks.setTeamMemberAlertEmailPref,
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => mocks.refuseHiddenNavFeature(...a),
}));

import { PATCH, DELETE } from "@/app/api/brand/team/[id]/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/team/m-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = (id = "m-1") => ({ params: Promise.resolve({ id }) });

function authedOrgAccount() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

function authedManager(userId = "mgr-user") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: BRAND_ID, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

function memberSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: "m-1",
    userId: "mgr-user",
    name: "Coach",
    email: "coach@example.com",
    image: null,
    role: "MANAGER",
    emailOnCreatorAlerts: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  authedOrgAccount();
  mocks.changeTeamRole.mockResolvedValue({
    status: "updated",
    member: memberSummary({ role: "OWNER", emailOnCreatorAlerts: true }),
  });
  mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
    status: "updated",
    member: memberSummary(),
  });
  mocks.refuseHiddenNavFeature.mockResolvedValue(null);
});

describe("PATCH /api/brand/team/[id] — auth + validation", () => {
  it("401s unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await PATCH(patchReq({ role: "OWNER" }), params());
    expect(res.status).toBe(401);
  });

  it("403s a user with no brand and no membership", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "rando", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: false }),
      params(),
    );
    expect(res.status).toBe(403);
    expect(mocks.setTeamMemberAlertEmailPref).not.toHaveBeenCalled();
  });

  it("400s an empty body (no fields to update)", async () => {
    const res = await PATCH(patchReq({}), params());
    expect(res.status).toBe(400);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
    expect(mocks.setTeamMemberAlertEmailPref).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/team/[id] — role changes stay OWNER-only", () => {
  it("403s a MANAGER changing a role, without touching any helper", async () => {
    authedManager();
    const res = await PATCH(patchReq({ role: "OWNER" }), params());
    expect(res.status).toBe(403);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
  });

  it("403s a MANAGER bundling a role change with their own pref flip", async () => {
    authedManager();
    const res = await PATCH(
      patchReq({ role: "OWNER", emailOnCreatorAlerts: false }),
      params(),
    );
    expect(res.status).toBe(403);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
    expect(mocks.setTeamMemberAlertEmailPref).not.toHaveBeenCalled();
  });

  it("lets the org account change a role", async () => {
    const res = await PATCH(patchReq({ role: "OWNER" }), params());
    expect(res.status).toBe(200);
    expect(mocks.changeTeamRole).toHaveBeenCalledWith(BRAND_ID, "m-1", "OWNER");
  });

  it("404s a role change on a missing/foreign membership", async () => {
    mocks.changeTeamRole.mockResolvedValue({ status: "not-found" });
    const res = await PATCH(patchReq({ role: "MANAGER" }), params());
    expect(res.status).toBe(404);
  });

  it.each(["EDITOR", "VA"] as const)(
    "the PATCH role enum now ACCEPTS %s and forwards it to the helper",
    async (role) => {
      mocks.changeTeamRole.mockResolvedValue({
        status: "updated",
        member: memberSummary({ role }),
      });
      const res = await PATCH(patchReq({ role }), params());
      expect(res.status).toBe(200);
      expect(mocks.changeTeamRole).toHaveBeenCalledWith(BRAND_ID, "m-1", role);
    },
  );

  it("400s a role outside the enum (e.g. ADMIN) before the helper runs", async () => {
    const res = await PATCH(patchReq({ role: "ADMIN" }), params());
    expect(res.status).toBe(400);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/team/[id] — creator-alert email toggle", () => {
  it("OWNER (org account) flips any member's toggle, passing its OWNER identity through", async () => {
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: false }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.setTeamMemberAlertEmailPref).toHaveBeenCalledWith(
      BRAND_ID,
      "m-1",
      BRAND_ID,
      false,
    );
    const body = await res.json();
    expect(body.emailOnCreatorAlerts).toBe(false);
  });

  it("a MANAGER may flip their OWN row (acting identity passed verbatim)", async () => {
    authedManager("mgr-user");
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: true }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.setTeamMemberAlertEmailPref).toHaveBeenCalledWith(
      BRAND_ID,
      "m-1",
      "mgr-user",
      true,
    );
  });

  it("maps the helper's `forbidden` (editor flipping someone else) to 403", async () => {
    authedManager("mgr-user");
    mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
      status: "forbidden",
    });
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: false }),
      params("m-other"),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/your own email preference/i);
  });

  it("maps the helper's `not-found` (cross-org IDOR guard) to 404", async () => {
    mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
      status: "not-found",
    });
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: false }),
      params("m-foreign"),
    );
    expect(res.status).toBe(404);
  });

  it("an OWNER may bundle role + pref; the response carries the pref result", async () => {
    const res = await PATCH(
      patchReq({ role: "MANAGER", emailOnCreatorAlerts: false }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.changeTeamRole).toHaveBeenCalledTimes(1);
    expect(mocks.setTeamMemberAlertEmailPref).toHaveBeenCalledTimes(1);
    const body = await res.json();
    expect(body.emailOnCreatorAlerts).toBe(false);
  });
});

describe("DELETE /api/brand/team/[id] — unchanged owner-only removal", () => {
  it("403s a MANAGER", async () => {
    authedManager();
    const res = await DELETE(
      new NextRequest("http://localhost/api/brand/team/m-1", {
        method: "DELETE",
      }),
      params(),
    );
    expect(res.status).toBe(403);
    expect(mocks.removeTeamMember).not.toHaveBeenCalled();
  });

  it("removes for the org account", async () => {
    mocks.removeTeamMember.mockResolvedValue({ status: "removed" });
    const res = await DELETE(
      new NextRequest("http://localhost/api/brand/team/m-1", {
        method: "DELETE",
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.removeTeamMember).toHaveBeenCalledWith(
      BRAND_ID,
      "m-1",
      BRAND_ID,
    );
  });
});
