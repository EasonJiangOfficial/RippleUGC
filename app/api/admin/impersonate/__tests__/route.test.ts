/**
 * Integration tests for POST /api/admin/impersonate — start an admin
 * "Log in as" (full act-as) session.
 *
 * Control flow pinned against the documented contracts (the helpers are
 * mocked, mirroring the community start-route test style):
 *  1. Non-admin caller → requireAdmin's error (403/401) and nothing else runs.
 *  2. No NESTING: a live act-as session (guardAdminImpersonation → 403) or a
 *     live community View-as cookie → 403 before any body parsing.
 *  3. Bad body → 400.
 *  4. startAdminImpersonation outcomes (404 unknown / 400 self / 403 admin
 *     target) propagate verbatim.
 *  5. Happy path: signed cookie set on the response + redirect to the
 *     target's natural home.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireAdmin = vi.hoisted(() => vi.fn());
const mockGuard = vi.hoisted(() => vi.fn());
const mockStart = vi.hoisted(() => vi.fn());
const mockVerifyViewAs = vi.hoisted(() => vi.fn());
const mockValidateViewAs = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community/cookie", () => ({
  IMPERSONATION_COOKIE: "rc_impersonate",
  verifyImpersonationToken: (raw: string) => mockVerifyViewAs(raw),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    impersonationSession: {
      findUnique: (args: unknown) => mockValidateViewAs(args),
    },
  },
}));

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => mockRequireAdmin(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuard(),
  startAdminImpersonation: (
    adminId: string,
    userId: string,
    reason: string | null,
  ) => mockStart(adminId, userId, reason),
}));

import { POST } from "@/app/api/admin/impersonate/route";

const ADMIN = "admin-1";
const TARGET = "target-1";

function req(body?: unknown, cookie?: string): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (cookie) headers["cookie"] = cookie;
  return new NextRequest("http://localhost/api/admin/impersonate", {
    method: "POST",
    headers,
    body: body === undefined ? "{not json" : JSON.stringify(body),
  });
}

const signedCookie = {
  name: "admin_impersonation",
  value: "signed.jwt.token",
  httpOnly: true,
  secure: false,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 7200,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ userId: ADMIN, error: null });
  mockGuard.mockResolvedValue(null);
  // Default: any rc_impersonate cookie is STALE (no live audit row).
  mockVerifyViewAs.mockResolvedValue(null);
  mockValidateViewAs.mockResolvedValue(null);
});

describe("POST /api/admin/impersonate · auth", () => {
  it("returns the admin guard's error for non-admin callers", async () => {
    const forbidden = NextResponse.json({ error: "Forbidden" }, { status: 403 });
    mockRequireAdmin.mockResolvedValue({ userId: null, error: forbidden });

    const res = await POST(req({ userId: TARGET }));
    expect(res).toBe(forbidden);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("blocks NESTING: a live act-as session cannot start another one", async () => {
    const blocked = NextResponse.json({ error: "nested" }, { status: 403 });
    mockGuard.mockResolvedValue(blocked);

    const res = await POST(req({ userId: TARGET }));
    expect(res).toBe(blocked);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("blocks NESTING: a LIVE community View-as session cannot start an act-as session", async () => {
    // The claim verifies AND its audit row is LIVE — View-as is genuinely
    // in progress (whoever's org it binds to), so act-as must be refused.
    mockVerifyViewAs.mockResolvedValue({
      sessionId: "vs-1",
      leaderId: "org-1",
      creatorId: "c-1",
    });
    mockValidateViewAs.mockResolvedValue({ endedAt: null });
    const res = await POST(
      req({ userId: TARGET }, "rc_impersonate=some.signed.token"),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/view-as/i);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("a STALE rc_impersonate cookie does NOT block act-as (Bugbot: presence is not liveness)", async () => {
    // Cookie present but the View-as session ended / token expired — the
    // validator returns null, so the admin can start act-as without manually
    // clearing the leftover cookie.
    mockVerifyViewAs.mockResolvedValue({
      sessionId: "vs-9",
      leaderId: "org-1",
      creatorId: "c-1",
    });
    // Audit row ended — the session was exited; only the cookie lingers.
    mockValidateViewAs.mockResolvedValue({ endedAt: new Date() });
    mockStart.mockResolvedValue({
      claim: { sessionId: "s-1", adminId: ADMIN, targetUserId: TARGET },
      cookie: { name: "admin_impersonation", value: "t", maxAge: 7200 },
      redirect: "/dashboard",
      target: { id: TARGET, name: "T", email: "t@x.com" },
      error: null,
    });
    const res = await POST(
      req({ userId: TARGET }, "rc_impersonate=stale.signed.token"),
    );
    expect(res.status).toBe(200);
    expect(mockStart).toHaveBeenCalledWith(ADMIN, TARGET, null);
  });
});

describe("POST /api/admin/impersonate · validation", () => {
  it("400s on unparseable JSON", async () => {
    const res = await POST(req());
    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("400s when userId is missing/empty", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    const res2 = await POST(req({ userId: "" }));
    expect(res2.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/impersonate · start outcomes", () => {
  it("propagates startAdminImpersonation errors (404 unknown, 403 admin target)", async () => {
    const notFound = NextResponse.json({ error: "User not found" }, { status: 404 });
    mockStart.mockResolvedValue({
      claim: null,
      cookie: null,
      redirect: null,
      target: null,
      error: notFound,
    });

    const res = await POST(req({ userId: "ghost" }));
    expect(res).toBe(notFound);
    expect(mockStart).toHaveBeenCalledWith(ADMIN, "ghost", null);
  });

  it("sets the signed cookie and returns the target's natural home on success", async () => {
    mockStart.mockResolvedValue({
      claim: { sessionId: "row-1", adminId: ADMIN, targetUserId: TARGET },
      cookie: signedCookie,
      redirect: "/community/dashboard",
      target: { id: TARGET, name: "Catalyst", email: "c@x.com" },
      error: null,
    });

    const res = await POST(req({ userId: TARGET, reason: "debugging" }));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.redirect).toBe("/community/dashboard");
    expect(body.target).toEqual({ id: TARGET, name: "Catalyst", email: "c@x.com" });

    expect(mockStart).toHaveBeenCalledWith(ADMIN, TARGET, "debugging");

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("admin_impersonation=signed.jwt.token");
    expect(setCookie.toLowerCase()).toContain("httponly");
  });
});
