/**
 * Tests — POST /api/editor/orgs/join-by-code.
 *
 * Guarded by the real requireEditor() chokepoint (only its DB dependency,
 * prisma.brandTeamMember, is mocked) — proves a non-editor session is
 * refused before redeemTeamInviteCode ever runs, and that a tripped rate
 * limit refuses before the DB is touched at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  redeemTeamInviteCode: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: { findFirst: mocks.findFirst },
    editorAssignment: { findMany: mocks.findMany },
  },
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/editor/org-applications", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, redeemTeamInviteCode: mocks.redeemTeamInviteCode };
});

import { POST } from "@/app/api/editor/orgs/join-by-code/route";
import { NextRequest } from "next/server";

function req(body?: unknown) {
  return new NextRequest("http://localhost/api/editor/orgs/join-by-code", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
});

describe("POST /api/editor/orgs/join-by-code", () => {
  it("401s an unauthenticated caller", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await POST(req({ code: "abc123" }));
    expect(res.status).toBe(401);
    expect(mocks.redeemTeamInviteCode).not.toHaveBeenCalled();
  });

  it("403s a session with no EDITOR/HEAD_EDITOR seat at all", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "u-1" } });
    mocks.findFirst.mockResolvedValue(null);
    const res = await POST(req({ code: "abc123" }));
    expect(res.status).toBe(403);
    expect(mocks.redeemTeamInviteCode).not.toHaveBeenCalled();
  });

  it("429s a tripped rate limit BEFORE touching redeemTeamInviteCode — bounds code guessing", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "org-1", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 30 });

    const res = await POST(req({ code: "abc123" }));

    expect(res.status).toBe(429);
    expect(mocks.redeemTeamInviteCode).not.toHaveBeenCalled();
  });

  it("400s an empty/missing code without ever calling redeemTeamInviteCode", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "org-1", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);

    const res = await POST(req({ code: "" }));

    expect(res.status).toBe(400);
    expect(mocks.redeemTeamInviteCode).not.toHaveBeenCalled();
  });

  it("an approved editor redeems a valid code; the userId and raw code are passed through unchanged", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "platform-org", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    mocks.redeemTeamInviteCode.mockResolvedValue({ orgName: "Acme Creators", role: "EDITOR" });

    const res = await POST(req({ code: "team-code-123" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ org: { orgName: "Acme Creators", role: "EDITOR" } });
    expect(mocks.redeemTeamInviteCode).toHaveBeenCalledWith("editor-1", "team-code-123");
  });

  it("maps invalid_code from the lib layer to 404", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "platform-org", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    const { OrgApplicationHttpError } = await import("@/lib/editor/org-applications");
    mocks.redeemTeamInviteCode.mockRejectedValue(new OrgApplicationHttpError(404, "invalid_code"));

    const res = await POST(req({ code: "bogus" }));
    const body = await res.json();
    expect(res.status).toBe(404);
    expect(body).toEqual({ error: "invalid_code" });
  });

  it("maps cross_org_staff_conflict from the lib layer to 409", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "platform-org", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    const { OrgApplicationHttpError } = await import("@/lib/editor/org-applications");
    mocks.redeemTeamInviteCode.mockRejectedValue(
      new OrgApplicationHttpError(409, "cross_org_staff_conflict"),
    );

    const res = await POST(req({ code: "some-code" }));
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toEqual({ error: "cross_org_staff_conflict" });
  });
});
