/**
 * Tests for GET+POST /api/community/member/progress-log — the member SELF-
 * REPORT surface. Session-self-scoped (no ?orgKind= — a member isn't
 * disambiguating a dual seat, they're posting about themselves).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireSessionMock, svc } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  svc: {
    getProgressLogEntriesForMember: vi.fn(),
    getMemberCommunityOrgs: vi.fn(),
    resolveMemberOrgId: vi.fn(),
    createMemberProgressLogEntry: vi.fn(),
  },
}));
vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community/member-progress-log", () => svc);

import { GET, POST } from "@/app/api/community/member/progress-log/route";

const OK_SESSION = { userId: "member-1", error: undefined };

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/member/progress-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue(OK_SESSION);
  svc.getMemberCommunityOrgs.mockResolvedValue([]);
});

describe("GET /api/community/member/progress-log", () => {
  it("401s with no session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(svc.getProgressLogEntriesForMember).not.toHaveBeenCalled();
  });

  it("returns the session member's own aggregated entries + their community list", async () => {
    svc.getProgressLogEntriesForMember.mockResolvedValue([{ id: "e1" }]);
    svc.getMemberCommunityOrgs.mockResolvedValue([
      { orgId: "community-A", orgName: "Alpha" },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [{ id: "e1" }],
      communities: [{ orgId: "community-A", orgName: "Alpha" }],
    });
    expect(svc.getProgressLogEntriesForMember).toHaveBeenCalledWith("member-1");
    expect(svc.getMemberCommunityOrgs).toHaveBeenCalledWith("member-1");
  });

  it("returns an empty list when the member has zero memberships", async () => {
    svc.getProgressLogEntriesForMember.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entries: [], communities: [] });
  });
});

describe("POST /api/community/member/progress-log", () => {
  it("401s with no session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await POST(postReq({ body: "hi" }));
    expect(res.status).toBe(401);
    expect(svc.createMemberProgressLogEntry).not.toHaveBeenCalled();
  });

  it("400s an empty body", async () => {
    const res = await POST(postReq({ body: "   " }));
    expect(res.status).toBe(400);
    expect(svc.resolveMemberOrgId).not.toHaveBeenCalled();
  });

  it("400s a body over the max length", async () => {
    const res = await POST(postReq({ body: "x".repeat(2001) }));
    expect(res.status).toBe(400);
  });

  it("400s when the member has zero memberships", async () => {
    svc.resolveMemberOrgId.mockResolvedValue({
      orgId: null,
      error: "Join a community to log an update.",
      status: 400,
    });
    const res = await POST(postReq({ body: "hi" }));
    expect(res.status).toBe(400);
    expect(svc.createMemberProgressLogEntry).not.toHaveBeenCalled();
  });

  it("auto-resolves the org when omitted and the member has exactly one", async () => {
    svc.resolveMemberOrgId.mockResolvedValue({ orgId: "community-A", error: null });
    svc.createMemberProgressLogEntry.mockResolvedValue({
      id: "e1",
      orgId: "community-A",
      authorRole: "MEMBER",
    });
    const res = await POST(postReq({ body: "Posted a reel" }));
    expect(res.status).toBe(201);
    expect(svc.resolveMemberOrgId).toHaveBeenCalledWith("member-1", undefined);
    expect(svc.createMemberProgressLogEntry).toHaveBeenCalledWith(
      "member-1",
      "community-A",
      "Posted a reel",
    );
  });

  it("403s an orgId the caller does not belong to", async () => {
    svc.resolveMemberOrgId.mockResolvedValue({
      orgId: null,
      error: "You are not a member of that community",
      status: 403,
    });
    const res = await POST(postReq({ body: "hi", orgId: "community-foreign" }));
    expect(res.status).toBe(403);
    expect(svc.createMemberProgressLogEntry).not.toHaveBeenCalled();
  });

  it("always creates (authorRole MEMBER, no entryDate param accepted)", async () => {
    svc.resolveMemberOrgId.mockResolvedValue({ orgId: "community-A", error: null });
    svc.createMemberProgressLogEntry.mockResolvedValue({
      id: "e1",
      orgId: "community-A",
      authorRole: "MEMBER",
    });
    const res = await POST(
      postReq({ body: "hi", entryDate: "2020-01-01", orgId: "community-A" }),
    );
    expect(res.status).toBe(201);
    // entryDate is NOT a param this route accepts — createMemberProgressLogEntry
    // always stamps "today" internally; the route must not pass it through.
    expect(svc.createMemberProgressLogEntry).toHaveBeenCalledWith(
      "member-1",
      "community-A",
      "hi",
    );
  });
});
