/**
 * Integration tests for POST /api/community/impersonate/[creatorId] — start a
 * read-only "View as" session.
 *
 * Authorization layers:
 *   1. Caller must be a COMMUNITY leader (`requireCommunityLeader`) → else 403.
 *   2. Target must be a member of the community — enforced inside
 *      `startImpersonation`, which 404s when no BrandMembership exists.
 *   3. A leader may not view as themselves → 400.
 *
 * On success the route sets the signed httpOnly impersonation cookie and returns
 * the read-only surface redirect. The community barrel (`@/lib/community`) is
 * mocked so this exercises the route's control flow against the documented
 * contract of `requireCommunityLeader` + `startImpersonation`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
const mockStartImpersonation = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
  startImpersonation: (leaderId: string, creatorId: string) =>
    mockStartImpersonation(leaderId, creatorId),
}));

import { POST } from "@/app/api/community/impersonate/[creatorId]/route";

function ctx(creatorId: string) {
  return { params: Promise.resolve({ creatorId }) };
}

function req(): NextRequest {
  return new NextRequest("http://localhost/api/community/impersonate/creator-a", {
    method: "POST",
  });
}

// A team manager: session userId differs from the community id they manage.
// This is the case the communityId keying must handle — startImpersonation must
// be called with `communityId`, not `userId`.
const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

const signedCookie = {
  name: "rc_impersonate",
  value: "signed.jwt.token",
  httpOnly: true,
  secure: false,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 7200,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/community/impersonate/[creatorId] · auth", () => {
  it("returns 403 when the caller is not a community leader", async () => {
    const forbidden = new Response(JSON.stringify({ error: "x" }), {
      status: 403,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: forbidden,
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res).toBe(forbidden);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });
});

describe("POST /api/community/impersonate/[creatorId] · validation", () => {
  beforeEach(() => {
    mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  });

  it("returns 400 when creatorId is empty", async () => {
    const res = await POST(req(), ctx(""));
    expect(res.status).toBe(400);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });

  it("returns 400 when a leader tries to view as their session user id", async () => {
    const res = await POST(req(), ctx("leader-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });

  it("returns 400 when a leader tries to view as their community entity", async () => {
    const res = await POST(req(), ctx("community-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });
});

describe("POST /api/community/impersonate/[creatorId] · start delegation", () => {
  beforeEach(() => {
    mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  });

  it("returns 404 when the target is not a member (startImpersonation 404)", async () => {
    mockStartImpersonation.mockResolvedValue({
      session: null,
      cookie: null,
      error: new Response(JSON.stringify({ error: "Member not found" }), {
        status: 404,
      }),
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res.status).toBe(404);
    // Keyed on communityId (not the session userId) so team managers work.
    expect(mockStartImpersonation).toHaveBeenCalledWith(
      "community-1",
      "creator-a",
    );
  });

  it("returns 200 + cookie + student-community redirect when the target is a member", async () => {
    mockStartImpersonation.mockResolvedValue({
      session: {
        sessionId: "sess-1",
        leaderId: "leader-1",
        creatorId: "creator-a",
      },
      cookie: signedCookie,
      error: null,
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      redirect: "/community-view/community-1",
    });
    expect(body.redirect).not.toBe("/dashboard");

    // The signed impersonation cookie is set on the response.
    const setCookie = res.cookies.get("rc_impersonate");
    expect(setCookie?.value).toBe("signed.jwt.token");
    expect(setCookie?.httpOnly).toBe(true);

    // Keyed on communityId (not the session userId) so team managers work.
    expect(mockStartImpersonation).toHaveBeenCalledWith(
      "community-1",
      "creator-a",
    );
  });
});
