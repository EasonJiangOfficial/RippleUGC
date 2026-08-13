/**
 * Tests — POST /api/org/editor-applications/[id] (accept/decline).
 *
 * Uses the REAL requireTeamInviteManager (only requireOrgSession, prisma, and
 * decideOrgApplication are mocked) so the END-TO-END gate is exercised: the
 * session `teamRole` collapses VA/EDITOR seats to "MANAGER"
 * (lib/brand-auth.ts), so a route that trusted `teamRole` alone would
 * wrongly admit an applying editor who is not actually a manager. The
 * raw-role re-read (`canManageTeamInvites`) must still 403 anyone who is not
 * a TRUE OWNER/MANAGER — this is the exact seam the brief requires reusing,
 * so it is tested end-to-end rather than stubbed away.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  findFirst: vi.fn(),
  decideOrgApplication: vi.fn(),
}));

vi.mock("@/lib/brand-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/prisma", () => ({
  prisma: { brandTeamMember: { findFirst: mocks.findFirst } },
}));
vi.mock("@/lib/editor/org-applications", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, decideOrgApplication: mocks.decideOrgApplication };
});

import { POST } from "@/app/api/org/editor-applications/[id]/route";
import { NextRequest } from "next/server";

const ORG = "org-1";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/org/editor-applications/app-1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ id: "app-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
});

function orgAccount() {
  mocks.requireOrgSession.mockResolvedValue({
    userId: ORG,
    brandId: ORG,
    teamRole: "OWNER",
    error: null,
  });
}

describe("POST /api/org/editor-applications/[id]", () => {
  it("401s when the session is unauthenticated (requireOrgSession's own gate)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
      error: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(401);
    expect(mocks.decideOrgApplication).not.toHaveBeenCalled();
  });

  it("403s a raw non-owner/manager seat even though teamRole collapsed it to MANAGER (the seam under test)", async () => {
    // Simulates what requireOrgSession returns for an EDITOR seat that
    // somehow resolved an org session — teamRole says "MANAGER" (collapsed),
    // but the raw BrandTeamMember row is "EDITOR". canManageTeamInvites must
    // re-read the DB and refuse.
    mocks.requireOrgSession.mockResolvedValue({
      userId: "editor-1",
      brandId: ORG,
      teamRole: "MANAGER",
      error: null,
    });
    mocks.findFirst.mockResolvedValue({ role: "EDITOR" });

    const res = await POST(req({ decision: "accept" }), ctx);

    expect(res.status).toBe(403);
    expect(mocks.decideOrgApplication).not.toHaveBeenCalled();
  });

  it("a true OWNER can accept, and the org id + acting user id are passed through unchanged", async () => {
    orgAccount();
    mocks.decideOrgApplication.mockResolvedValue({ status: "ACCEPTED" });

    const res = await POST(req({ decision: "accept" }), ctx);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ status: "ACCEPTED" });
    expect(mocks.decideOrgApplication).toHaveBeenCalledWith(ORG, ORG, "app-1", "accept");
  });

  it("400s an invalid decision value", async () => {
    orgAccount();
    const res = await POST(req({ decision: "yolo" }), ctx);
    expect(res.status).toBe(400);
    expect(mocks.decideOrgApplication).not.toHaveBeenCalled();
  });

  it("maps a cross_org_staff_conflict from the lib layer to 409", async () => {
    orgAccount();
    const { OrgApplicationHttpError } = await import("@/lib/editor/org-applications");
    mocks.decideOrgApplication.mockRejectedValue(
      new OrgApplicationHttpError(409, "cross_org_staff_conflict"),
    );
    const res = await POST(req({ decision: "accept" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toEqual({ error: "cross_org_staff_conflict" });
  });
});
