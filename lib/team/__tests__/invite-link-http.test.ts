/**
 * Tests — lib/team/invite-link-http.ts.
 *
 * Two concerns:
 *  1. canManageTeamInvites / requireTeamInviteManager — the RAW-role gate that
 *     closes the "session teamRole collapses VA/EDITOR → MANAGER" hole. Only a
 *     true org-account owner OR a real OWNER/MANAGER membership on THIS org may
 *     manage invites; VA/EDITOR/non-member/cross-org are all denied.
 *  2. The shared create/list/revoke handlers + their zod schemas — most
 *     importantly the create enum, which must REJECT role:"OWNER" (an owner can
 *     never mint a link that grants ownership).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  createOrRotateTeamInvite: vi.fn(),
  listTeamInvites: vi.fn(),
  revokeTeamInvite: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { brandTeamMember: { findFirst: mocks.findFirst } },
}));
vi.mock("@/lib/team/invite-link", () => ({
  createOrRotateTeamInvite: mocks.createOrRotateTeamInvite,
  listTeamInvites: mocks.listTeamInvites,
  revokeTeamInvite: mocks.revokeTeamInvite,
}));

import {
  canManageTeamInvites,
  requireTeamInviteManager,
  handleCreateInviteLink,
  handleListInviteLinks,
  handleRevokeInviteLink,
} from "@/lib/team/invite-link-http";
import { NextRequest } from "next/server";

const ORG = "org-1";

function bodyReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/team/invite-link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createOrRotateTeamInvite.mockResolvedValue({
    id: "ti-1",
    role: "EDITOR",
    token: "tok",
    url: "https://www.rippleugc.com/team-invite/tok",
    useCount: 0,
    maxUses: null,
    expiresAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  mocks.listTeamInvites.mockResolvedValue([]);
  mocks.revokeTeamInvite.mockResolvedValue(true);
});

describe("canManageTeamInvites", () => {
  it("admits the org ACCOUNT itself without any membership lookup", async () => {
    expect(await canManageTeamInvites(ORG, ORG)).toBe(true);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it("admits a true OWNER membership", async () => {
    mocks.findFirst.mockResolvedValue({ role: "OWNER" });
    expect(await canManageTeamInvites(ORG, "u-1")).toBe(true);
  });

  it("admits a true MANAGER membership", async () => {
    mocks.findFirst.mockResolvedValue({ role: "MANAGER" });
    expect(await canManageTeamInvites(ORG, "u-1")).toBe(true);
  });

  it.each(["EDITOR", "VA"])("DENIES a %s (the collapse hole this closes)", async (role) => {
    mocks.findFirst.mockResolvedValue({ role });
    expect(await canManageTeamInvites(ORG, "u-1")).toBe(false);
  });

  it("DENIES a non-member (no row)", async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect(await canManageTeamInvites(ORG, "stranger")).toBe(false);
  });

  it("is scoped to THIS org — a MANAGER of org A is not a manager of org B", async () => {
    // The lookup is filtered by brandId===orgId, so a membership on a
    // different org never surfaces (mock returns null for the scoped query).
    mocks.findFirst.mockResolvedValue(null);
    expect(await canManageTeamInvites("org-B", "manager-of-A")).toBe(false);
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "org-B", userId: "manager-of-A" },
      }),
    );
  });
});

describe("requireTeamInviteManager", () => {
  it("returns null (pass-through) when allowed", async () => {
    expect(await requireTeamInviteManager(ORG, ORG)).toBeNull();
  });

  it("returns a 403 NextResponse when denied", async () => {
    mocks.findFirst.mockResolvedValue({ role: "EDITOR" });
    const res = await requireTeamInviteManager(ORG, "u-1");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(403);
    expect((await res!.json()).error).toMatch(/owner or manager/i);
  });
});

describe("handleCreateInviteLink — zod + wiring", () => {
  it("creates a link and forwards orgId/role/createdBy/expiresAt/maxUses", async () => {
    const res = await handleCreateInviteLink(
      bodyReq({ role: "MANAGER", expiresAt: "2027-01-01T00:00:00.000Z", maxUses: 5 }),
      ORG,
      "creator-1",
    );
    expect(res.status).toBe(200);
    expect(mocks.createOrRotateTeamInvite).toHaveBeenCalledWith({
      orgId: ORG,
      role: "MANAGER",
      createdBy: "creator-1",
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
      maxUses: 5,
    });
    expect((await res.json()).link).toMatchObject({ token: "tok" });
  });

  it("REJECTS role:'OWNER' (escalation guard) — never reaches the helper", async () => {
    const res = await handleCreateInviteLink(bodyReq({ role: "OWNER" }), ORG, "u");
    expect(res.status).toBe(400);
    expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "admin", "SUPERUSER", "", 123])(
    "REJECTS a garbage role %p",
    async (role) => {
      const res = await handleCreateInviteLink(bodyReq({ role }), ORG, "u");
      expect(res.status).toBe(400);
      expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
    },
  );

  it("passes null expiresAt/maxUses through for an unlimited, never-expiring link", async () => {
    await handleCreateInviteLink(bodyReq({ role: "EDITOR" }), ORG, "u");
    expect(mocks.createOrRotateTeamInvite).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: null, maxUses: null }),
    );
  });

  it("400s a non-positive or absurd maxUses (0, negative, > 100000)", async () => {
    for (const maxUses of [0, -1, 100001]) {
      const res = await handleCreateInviteLink(bodyReq({ role: "EDITOR", maxUses }), ORG, "u");
      expect(res.status).toBe(400);
    }
    expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
  });

  it("400s a non-ISO expiresAt", async () => {
    const res = await handleCreateInviteLink(
      bodyReq({ role: "EDITOR", expiresAt: "next tuesday" }),
      ORG,
      "u",
    );
    expect(res.status).toBe(400);
  });

  it("400s invalid JSON", async () => {
    const bad = new NextRequest("http://localhost/x", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{oops",
    });
    expect((await handleCreateInviteLink(bad, ORG, "u")).status).toBe(400);
  });
});

describe("handleRevokeInviteLink", () => {
  it("revokes a link by id (org-scoped) → success", async () => {
    const res = await handleRevokeInviteLink(bodyReq({ id: "ti-1" }), ORG);
    expect(res.status).toBe(200);
    expect(mocks.revokeTeamInvite).toHaveBeenCalledWith(ORG, "ti-1");
  });

  it("404s when the id is not the org's (helper returned false — IDOR no-op)", async () => {
    mocks.revokeTeamInvite.mockResolvedValue(false);
    const res = await handleRevokeInviteLink(bodyReq({ id: "foreign" }), ORG);
    expect(res.status).toBe(404);
  });

  it("400s a missing/empty id", async () => {
    expect((await handleRevokeInviteLink(bodyReq({ id: "" }), ORG)).status).toBe(400);
    expect((await handleRevokeInviteLink(bodyReq({}), ORG)).status).toBe(400);
    expect(mocks.revokeTeamInvite).not.toHaveBeenCalled();
  });
});

describe("handleListInviteLinks", () => {
  it("returns the org's links", async () => {
    mocks.listTeamInvites.mockResolvedValue([{ id: "ti-1", role: "EDITOR" }]);
    const res = await handleListInviteLinks(ORG);
    expect(mocks.listTeamInvites).toHaveBeenCalledWith(ORG);
    expect((await res.json()).links).toHaveLength(1);
  });
});
