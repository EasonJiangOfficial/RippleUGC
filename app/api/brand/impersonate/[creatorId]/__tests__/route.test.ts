/**
 * Integration tests for POST /api/brand/impersonate/[creatorId] — start a
 * read-only "View as" session from the BRAND side.
 *
 * Authorization layers (org-type agnostic — NO COMMUNITY requirement):
 *   1. Caller must be an authorized brand-session user — `requireBrandManager`
 *      resolves the OWNER (role=BRAND) OR a team MANAGER and returns the brandId
 *      they control → else propagate its 401/403.
 *   2. Target must be a CURRENT member of THAT brand — enforced inside
 *      `startImpersonation`, which 404s when no BrandMembership exists. Because
 *      the brandId is taken from the session's authorization (never the request),
 *      an actor can only ever target members of their OWN org.
 *   3. A leader may not view as themselves / their org entity → 400.
 *
 * SECURITY focus: a brand OWNER can; a brand MANAGER can; a brand CANNOT target a
 * non-member or another brand's creator (404 via startImpersonation, and the
 * brandId is never sourced from the request so cross-org targeting is impossible
 * by construction).
 *
 * `requireBrandManager` and `startImpersonation` are mocked so this exercises the
 * route's control flow against their documented contracts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockStartImpersonation = vi.hoisted(() => vi.fn());
const mockUserFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/community", () => ({
  startImpersonation: (orgId: string, creatorId: string) =>
    mockStartImpersonation(orgId, creatorId),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (args: unknown) => mockUserFindUnique(args) } },
}));

import { POST } from "@/app/api/brand/impersonate/[creatorId]/route";

function ctx(creatorId: string) {
  return { params: Promise.resolve({ creatorId }) };
}

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/impersonate/creator-a", {
    method: "POST",
  });
}

// A brand OWNER: role=BRAND login where userId === brandId.
const ownerOk = {
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  error: null,
};

// A team MANAGER: session userId differs from the brand id they manage. This is
// the case the brandId keying must handle — startImpersonation must be called
// with `brandId`, not `userId`.
const managerOk = {
  userId: "manager-9",
  brandId: "brand-1",
  teamRole: "MANAGER" as const,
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
  // Default: the resolved org is a real BRAND (non-community), so the brand-only
  // gate passes through to startImpersonation.
  mockUserFindUnique.mockResolvedValue({ orgType: "BRAND" });
});

describe("POST /api/brand/impersonate/[creatorId] · auth", () => {
  it("propagates the 401 when the caller is unauthenticated", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res).toBe(unauthorized);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });

  it("propagates the 403 when the caller controls no brand org", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: forbidden,
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res).toBe(forbidden);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });
});

describe("POST /api/brand/impersonate/[creatorId] · validation", () => {
  beforeEach(() => {
    mockRequireBrandSession.mockResolvedValue(ownerOk);
  });

  it("returns 400 when creatorId is empty", async () => {
    const res = await POST(req(), ctx(""));
    expect(res.status).toBe(400);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });

  it("returns 400 when a brand tries to view as their session user id", async () => {
    const res = await POST(req(), ctx("brand-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });

  it("returns 400 when a manager tries to view as the org entity", async () => {
    mockRequireBrandSession.mockResolvedValue(managerOk);
    const res = await POST(req(), ctx("brand-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });
});

describe("POST /api/brand/impersonate/[creatorId] · OWNER can impersonate a member", () => {
  beforeEach(() => {
    mockRequireBrandSession.mockResolvedValue(ownerOk);
  });

  it("returns 200 + cookie + redirect when the target is a member", async () => {
    mockStartImpersonation.mockResolvedValue({
      session: {
        sessionId: "sess-1",
        leaderId: "brand-1",
        creatorId: "creator-a",
      },
      cookie: signedCookie,
      error: null,
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({ ok: true, redirect: "/dashboard" });

    // The signed impersonation cookie is set on the response.
    const setCookie = res.cookies.get("rc_impersonate");
    expect(setCookie?.value).toBe("signed.jwt.token");
    expect(setCookie?.httpOnly).toBe(true);

    // Keyed on the session-resolved brandId (the org), never a request value.
    expect(mockStartImpersonation).toHaveBeenCalledWith("brand-1", "creator-a");
  });
});

describe("POST /api/brand/impersonate/[creatorId] · MANAGER can impersonate a member", () => {
  beforeEach(() => {
    mockRequireBrandSession.mockResolvedValue(managerOk);
  });

  it("starts the session keyed on the managed brandId (not the manager userId)", async () => {
    mockStartImpersonation.mockResolvedValue({
      session: {
        sessionId: "sess-2",
        leaderId: "brand-1",
        creatorId: "creator-a",
      },
      cookie: signedCookie,
      error: null,
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res.status).toBe(200);

    // brandId, not the manager's userId — this is what makes "View as" work for
    // managers and prevents a manager from acting against the wrong org.
    expect(mockStartImpersonation).toHaveBeenCalledWith("brand-1", "creator-a");
  });
});

describe("POST /api/brand/impersonate/[creatorId] · cannot target a non-member / other org's creator", () => {
  beforeEach(() => {
    mockRequireBrandSession.mockResolvedValue(ownerOk);
  });

  it("returns 404 when the target is not a member of THIS brand", async () => {
    // startImpersonation 404s when there is no BrandMembership(brandId=brand-1,
    // creatorId). A non-member OR another brand's creator both hit this path
    // because the brandId is the session-resolved org, never a request value —
    // so cross-org targeting is impossible by construction.
    mockStartImpersonation.mockResolvedValue({
      session: null,
      cookie: null,
      error: new Response(JSON.stringify({ error: "Member not found" }), {
        status: 404,
      }),
    });

    const res = await POST(req(), ctx("creator-a"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/member not found/i);
    // Authority comes from the session-resolved brandId — never a request value,
    // so cross-org targeting is impossible: a non-member or another brand's
    // creator both fall through startImpersonation's membership 404 here.
    expect(mockStartImpersonation).toHaveBeenCalledWith("brand-1", "creator-a");
  });
});

describe("POST /api/brand/impersonate/[creatorId] · brand-only (rejects COMMUNITY org)", () => {
  it("returns 403 when the resolved org is a COMMUNITY — must use the community route (Codex)", async () => {
    // requireBrandManager admits any role=BRAND user, and a COMMUNITY org is also
    // role=BRAND. The brand route must reject it so a community can't impersonate
    // via the brand path (it has its own requireCommunityLeader-gated route).
    mockRequireBrandSession.mockResolvedValue(ownerOk);
    mockUserFindUnique.mockResolvedValue({ orgType: "COMMUNITY" });

    const res = await POST(req(), ctx("creator-a"));
    expect(res.status).toBe(403);
    expect(mockStartImpersonation).not.toHaveBeenCalled();
  });
});
